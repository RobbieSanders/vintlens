// Development harness: MediaMTX (digest) <- FFmpeg publisher; FFmpeg reader -> RtspRelay.
// "--close-after-401" puts a proxy in front of MediaMTX that hangs up after each 401, like
// many embedded camera RTSP servers.
import { spawn, spawnSync } from 'node:child_process'
import { createServer, connect } from 'node:net'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const root = join(import.meta.dirname, '..', '..')
const require = createRequire(import.meta.url)
spawnSync(process.execPath, [join(root, 'node_modules/esbuild/bin/esbuild'), 'src/main/media/rtspRelay.ts', '--bundle', '--platform=node', '--format=cjs', '--outfile=out/relay-debug.cjs'], { cwd: root, stdio: 'inherit' })
const { RtspRelay } = require(join(root, 'out/relay-debug.cjs'))
const ffmpeg = require('ffmpeg-static')
const auth = process.argv[2] ?? 'digest'
const closeAfter401 = process.argv.includes('--close-after-401')
// "--other-base" rewrites Content-Base/control URLs to another IP, as Vivint cameras do.
const otherBase = process.argv.includes('--other-base')
const tools = join(root, 'out', 'tools')
const server = spawn(join(tools, 'mediamtx.exe'), [join(tools, `smoke-${auth}.yml`)], { cwd: tools, stdio: 'ignore' })
const sleep = ms => new Promise(r => setTimeout(r, ms))
setTimeout(() => { console.log('harness timeout'); server.kill(); process.exit(2) }, 40000).unref()
await sleep(1500)
const pub = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-f', 'rtsp', '-rtsp_transport', 'tcp', 'rtsp://127.0.0.1:8554/live'], { stdio: ['ignore', 'ignore', 'inherit'] })
await sleep(2000)

let cameraPort = 8554
if (closeAfter401 || otherBase) {
  const proxy = createServer(client => {
    const upstream = connect(8554, '127.0.0.1')
    client.pipe(upstream)
    upstream.on('data', chunk => {
      let text = chunk.toString('latin1')
      if (otherBase && text.startsWith('RTSP/1.0') && /content-base/i.test(text)) {
        // Rewrite the advertised base to a different host; keep Content-Length correct.
        const [head, ...rest] = text.split('\r\n\r\n')
        const body = rest.join('\r\n\r\n').replace(/rtsp:\/\/127\.0\.0\.1:18600/g, 'rtsp://10.20.30.40:554')
        text = head.replace(/rtsp:\/\/127\.0\.0\.1:18600/g, 'rtsp://10.20.30.40:554').replace(/(content-length:\s*)\d+/i, `$1${Buffer.byteLength(body, 'latin1')}`) + '\r\n\r\n' + body
        console.log('proxy: advertised a different camera address')
        chunk = Buffer.from(text, 'latin1')
      }
      client.write(chunk)
      if (closeAfter401 && text.startsWith('RTSP/1.0 401')) { console.log('proxy: closing after 401'); client.end(); upstream.destroy() }
    })
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
  })
  await new Promise(r => proxy.listen(18600, '127.0.0.1', r))
  cameraPort = 18600
}

const relay = new RtspRelay()
relay.debug = line => console.log('relay', line)
relay.onFailure = (host, reason) => console.log('relay FAILURE', host, reason)
await relay.start()
const url = relay.register({ label: 'SD', address: `rtsp://127.0.0.1:${cameraPort}/live`, username: 'viewer', password: 'p@ss;w0rd&x' })
// Async spawn: the relay runs in this process and must keep serving while FFmpeg reads.
const reader = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-rtsp_transport', 'tcp', '-timeout', '5000000', '-i', url, '-t', '2', '-f', 'null', '-'])
let errors = ''
reader.stderr.on('data', d => { errors += d })
const code = await new Promise(r => reader.on('exit', r))
console.log('via relay exit', code, errors.trim())
relay.stop(); pub.kill(); server.kill()
process.exit(0)
