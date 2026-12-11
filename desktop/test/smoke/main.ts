// End-to-end media smoke test (development only). FFmpeg publishes a synthetic camera to a
// local password-protected RTSP server; the real RtspRelay, LiveStreamHub, MediaRegistry and
// TimeShiftRecorder feed the real renderer players.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow, app, protocol } from 'electron'
import { detectHardwareEncoder, ffmpegPath, relayStatus, setRelay, usesRelay } from '../../src/main/media/ffmpeg'
import { LiveStreamHub } from '../../src/main/media/liveStreams'
import { MediaRegistry, SCHEME } from '../../src/main/media/registry'
import { RtspRelay } from '../../src/main/media/rtspRelay'
import { TimeShiftRecorder } from '../../src/main/media/timeShift'

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }])
app.commandLine.appendSwitch('disable-background-media-suspend')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,BackgroundVideoPauseOptimization')
const out = process.env.SMOKE_OUT ?? tmpdir()
const page = process.env.SMOKE_PAGE!
const PASSWORD = 'p@ss;w0rd&x'
const log = (line: string): void => { process.stdout.write(`[smoke] ${line}\n`) }
const servers: ChildProcess[] = []

// Publishes a synthetic camera to the local MediaMTX server started by scripts/media-smoke.mjs.
function camera(path: string, audio: boolean): string {
  const url = `rtsp://127.0.0.1:8554/${path}`
  const args = ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15']
  if (audio) args.push('-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000')
  // A 2-second keyframe interval, typical of IP cameras, makes cold starts measurable.
  // SMOKE_HEVC=1 publishes H.265, as some newer cameras do for HD.
  args.push('-c:v', process.env.SMOKE_HEVC ? 'libx265' : 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '30', '-pix_fmt', 'yuv420p')
  // SMOKE_INTRA=1: periodic intra refresh, no keyframes after the first (like some HD cameras).
  if (process.env.SMOKE_INTRA) args.push('-x264-params', 'intra-refresh=1:keyint=30')
  if (audio) args.push('-c:a', 'aac')
  args.push('-f', 'rtsp', '-rtsp_transport', 'tcp', url)
  servers.push(spawn(ffmpegPath(), args, { stdio: 'ignore', windowsHide: true }))
  return url
}
const stream = (address: string) => ({ label: process.env.SMOKE_LABEL ?? 'SD', address, username: 'viewer', password: PASSWORD })
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

function ffmpegCommandLines(): string {
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='ffmpeg.exe'\" | ForEach-Object { $_.CommandLine }"], { encoding: 'utf8' })
  } catch { return '' }
}

app.whenReady().then(async () => {
  const relay = new RtspRelay()
  await relay.start()
  if (process.env.SMOKE_TRANSCODE) log(`conversion encoder: ${(await detectHardwareEncoder()) ?? 'software'}`)
  setRelay(relay)
  const hub = new LiveStreamHub()
  const media = new MediaRegistry(hub)
  protocol.handle(SCHEME, request => media.handle(request))
  const win = new BrowserWindow({ width: 1100, height: 700, show: true, webPreferences: { sandbox: true, contextIsolation: true, autoplayPolicy: 'no-user-gesture-required' } })
  win.webContents.on('console-message', e => { if (!e.message.startsWith('dvr t=') && !e.message.startsWith('dvr event')) log(`renderer: ${e.message}`) })
  await win.loadFile(page)

  // 1. Live view through the auth relay: RTSP -> FFmpeg fMP4 (AAC audio) -> vlmedia://live -> MSE.
  const liveUrl = camera('live', true)
  await sleep(2500)
  if (process.env.SMOKE_BREAK_RELAY) {
    // Reproduces a relay that drops every connection; the first attempt must fail and switch
    // the camera to a direct connection, as the renderer's reconnect then does.
    (relay as unknown as { accept: (s: { destroy(): void }) => void }).accept = socket => socket.destroy()
    const broken = hub.open(stream(liveUrl), { audio: true, transcode: !!process.env.SMOKE_TRANSCODE, lowLatency: true, hardware: false }, win.webContents.id)
    await sleep(3000)
    log(`after relay failure: camera uses relay = ${usesRelay(stream(liveUrl))}; status: ${relayStatus()}`)
    hub.close(broken, false)
  }
  // Closing a connection on purpose before it produces video must not disable the relay.
  hub.close(hub.open(stream(liveUrl), { audio: false, transcode: !!process.env.SMOKE_TRANSCODE, lowLatency: true, hardware: false }, win.webContents.id), false)
  await sleep(800)
  log(`relay still used after an intentional early close: ${usesRelay(stream(liveUrl)) || !!process.env.SMOKE_BREAK_RELAY} (expected true)`)
  const opened = Date.now()
  const id = hub.open(stream(liveUrl), { audio: true, transcode: !!process.env.SMOKE_TRANSCODE, lowLatency: true, hardware: false }, win.webContents.id)
  await win.webContents.executeJavaScript(`window.startLive('live', ${JSON.stringify(media.liveUrl(id))}, ${opened})`)
  await sleep(3000)
  const lines = ffmpegCommandLines()
  log(`password visible in an FFmpeg command line: ${lines.includes('p@ss') || lines.includes('p%40ss') ? 'YES (FAIL)' : 'no'}; relay URL used: ${/rtsp:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}/.test(lines) ? 'yes' : 'no'}`)

  // 2. Second viewer of the same camera (camera switch) joins the shared, warm connection.
  const joined = Date.now()
  const second = hub.open(stream(liveUrl), { audio: true, transcode: !!process.env.SMOKE_TRANSCODE, lowLatency: true, hardware: false }, win.webContents.id)
  await win.webContents.executeJavaScript(`window.startLive('join', ${JSON.stringify(media.liveUrl(second))}, ${joined})`)
  log(`camera connections after second viewer: ${hub.count()} (expected 1)`)

  // 2b. TV-style fallback: FFmpeg decodes, raw pictures are drawn on a canvas.
  const decodedAt = Date.now()
  const decodedId = hub.open(stream(liveUrl), { audio: false, transcode: false, decode: true, lowLatency: true, hardware: true }, win.webContents.id)
  await win.webContents.executeJavaScript(`window.startRaw('raw', ${JSON.stringify(media.liveUrl(decodedId))}, ${decodedAt})`)

  // 3. DVR + live detection frames on one connection: RTSP -> HLS (fMP4) + raw RGB frames.
  const cache = mkdtempSync(join(tmpdir(), 'vl-smoke-'))
  const dvrUrl = camera('dvr', false)
  await sleep(2500)
  const recorder = new TimeShiftRecorder(stream(dvrUrl), { minutes: 5, motion: false, live: true, record: true, sampleInterval: 500, transcode: !!process.env.SMOKE_TRANSCODE, cacheRoot: cache })
  let started = false, startedAt = 0
  for (let i = 0; i < 45; i++) {
    await sleep(1000)
    const healthy = recorder.healthy()
    const frames = recorder.liveFrames()!
    if (i % 5 === 0) log(`recorder healthy=${healthy} ready=${recorder.ready()} available=${recorder.availableMs()}ms liveFrames=${frames.received}`)
    if (!healthy) { log(`recorder failure: ${recorder.failureReason()}`); break }
    if (recorder.ready() && !started) {
      started = true; startedAt = i
      const token = media.registerDir(recorder.dir, TimeShiftRecorder.servable, win.webContents.id)
      await win.webContents.executeJavaScript(`window.startDvr(${JSON.stringify(media.dirUrl(token, 'playback.m3u8'))})`)
    }
    if (started && i > startedAt + 12) break
  }
  // "Save DVR clip": newest 10 seconds remuxed to MP4.
  try {
    const clip = join(out, 'dvr-clip.mp4')
    await recorder.exportClip(10000, clip)
    const { readFileSync } = await import('node:fs')
    const bytes = readFileSync(clip)
    log(`dvr clip export: ${bytes.length} bytes, ftyp=${bytes.toString('latin1', 4, 8) === 'ftyp'}`)
  } catch (e) { log(`dvr clip export failed: ${(e as Error).message}`) }
  const frame = recorder.liveFrames()!.take()
  log(`live frame sample: ${frame ? `${frame.pixels.length} bytes (expected ${320 * 180 * 3})` : 'none'}`)
  const result = await win.webContents.executeJavaScript('window.report()')
  log(`renderer report: ${JSON.stringify(result)}`)
  try { writeFileSync(join(out, 'media-smoke.png'), (await win.webContents.capturePage()).toPNG()) } catch { log('screenshot unavailable') }
  hub.close(id); hub.close(second)
  log(`connections right after closing viewers (warm linger): ${hub.count()} (expected 1)`)
  recorder.close(); hub.closeAll(); relay.stop(); servers.forEach(s => s.kill())
  setTimeout(() => app.exit(0), 800)
}).catch(e => { log(`error: ${e?.stack ?? e}`); servers.forEach(s => s.kill()); app.exit(1) })
