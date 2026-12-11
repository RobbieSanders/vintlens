// Development harness: runs the background HD check against synthetic cameras.
//   normal: standard H.264 with keyframes      -> expected "ok"
//   intra:  intra refresh, no keyframes        -> expected "decode" (TV-style playback)
//   dead:   camera path with no publisher      -> expected "unavailable"
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const root = join(import.meta.dirname, '..', '..')
const require = createRequire(import.meta.url)
spawnSync(process.execPath, [join(root, 'node_modules/esbuild/bin/esbuild'), 'src/main/media/hdCheck.ts', '--bundle', '--platform=node', '--format=cjs',
  '--external:electron', '--external:ffmpeg-static', '--outfile=out/hd-check.cjs'], { cwd: root, stdio: 'inherit' })
const { checkHdStream } = require(join(root, 'out/hd-check.cjs'))
const ffmpeg = require('ffmpeg-static')
const tools = join(root, 'out', 'tools')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const server = spawn(join(tools, 'mediamtx.exe'), [join(tools, 'mediamtx.yml')], { cwd: tools, stdio: 'ignore' })
await sleep(1500)
const publish = (path, extra, rate = 15) => spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', `testsrc=size=1280x720:rate=${rate}`,
  '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '30', ...extra, '-f', 'rtsp', '-rtsp_transport', 'tcp', `rtsp://127.0.0.1:8554/${path}`], { stdio: 'ignore' })
const pubs = [publish('normal', []), publish('intra', ['-x264-params', 'intra-refresh=1:keyint=30']), publish('choppy', ['-x264-params', 'intra-refresh=1:keyint=30'], 2), publish('jerky', ['-x264-params', 'intra-refresh=1:keyint=30'], 5)]
await sleep(3000)
for (const path of ['normal', 'intra', 'jerky', 'choppy', 'dead']) {
  const started = Date.now()
  const status = await checkHdStream({ label: 'HD', address: `rtsp://127.0.0.1:8554/${path}`, username: '', password: '' }).result
  console.log(`${path}: ${status} after ${Date.now() - started} ms`)
}
const cancel = checkHdStream({ label: 'HD', address: 'rtsp://127.0.0.1:8554/intra', username: '', password: '' })
setTimeout(() => cancel.cancel(), 1000)
console.log(`cancelled check: ${await cancel.result}`)
for (const p of pubs) p.kill()
server.kill()
process.exit(0)
