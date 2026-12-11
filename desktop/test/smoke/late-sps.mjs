// Development harness: a camera whose SDP has no SPS/PPS and whose keyframes are 4 s apart
// (like some Vivint HD streams). Compares the old 0.5 s probe with the HD probe limits.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const root = join(import.meta.dirname, '..', '..')
const ffmpeg = createRequire(import.meta.url)('ffmpeg-static')
const tools = join(root, 'out', 'tools')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const server = spawn(join(tools, 'mediamtx.exe'), [join(tools, 'mediamtx.yml')], { cwd: tools, stdio: 'ignore' })
await sleep(1500)
const pub = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=15',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-flags', '-global_header',
  '-f', 'rtsp', '-rtsp_transport', 'tcp', 'rtsp://127.0.0.1:8554/late'], { stdio: ['ignore', 'ignore', 'inherit'] })
await sleep(3000)
const read = (duration, size, extra = []) => new Promise(resolve => {
  const started = Date.now()
  const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-rtsp_transport', 'tcp', '-fflags', '+nobuffer+genpts', '-flags', 'low_delay',
    '-analyzeduration', duration, '-probesize', size, ...extra, '-i', 'rtsp://127.0.0.1:8554/late', '-map', '0:v:0', '-c:v', 'copy', '-an',
    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '100000', 'pipe:1'])
  let error = '', bytes = 0
  p.stderr.on('data', d => { error += d })
  p.stdout.on('data', d => { bytes += d.length; if (bytes > 50000) { resolve(`video after ${Date.now() - started} ms`); p.kill() } })
  p.on('exit', () => resolve(`failed after ${Date.now() - started} ms: ${error.trim().split('\n').pop()}`))
})
for (let i = 0; i < 3; i++) {
  console.log('old 0.5 s probe:', await read('500000', '500000'))
  console.log('HD probe (10 s):', await read('10000000', '20000000'))
  console.log('HD probe, no fps probe:', await read('10000000', '20000000', ['-fpsprobesize', '0']))
}
pub.kill(); server.kill()
process.exit(0)
