// FFmpeg process helpers. FFmpeg replaces LibVLC: it pulls the authorized local RTSP stream
// and produces fragmented MP4 (live view), HLS (DVR / motion buffer) or raw frames (detection).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, sep } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import type { Stream } from '../core/provider'
import type { HttpRelay } from './httpRelay'
import type { RtspRelay } from './rtspRelay'
import { createHash } from 'node:crypto'

let cachedPath: string | null = null
let relay: RtspRelay | null = null
let httpRelay: HttpRelay | null = null
let encoders: Set<string> | null = null

/** Optional trimmed LGPL build shipped in resources/ffmpeg, else the ffmpeg-static binary. */
export function ffmpegPath(): string {
  if (cachedPath) return cachedPath
  const resources = process.resourcesPath && existsSync(join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe'))
    ? join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe') : null
  const bundled = existsSync(join(__dirname, '..', '..', 'resources', 'ffmpeg', 'ffmpeg.exe')) ? join(__dirname, '..', '..', 'resources', 'ffmpeg', 'ffmpeg.exe') : null
  const path = resources ?? bundled ?? (ffmpegStatic as unknown as string | null) ?? 'ffmpeg'
  cachedPath = path.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`)
  return cachedPath
}

// Recent relay exchanges for diagnostics: request methods and camera status lines only
// (URIs, headers and credentials are never recorded).
const trace: string[] = []
function note(line: string): void {
  trace.push(`${new Date().toISOString().slice(11, 19)} ${line}`)
  if (trace.length > 24) trace.shift()
}
export function relayTrace(): string { return trace.length ? trace.join('\n') : 'No relay activity yet' }

export function setHttpRelay(value: HttpRelay | null): void {
  httpRelay = value
}

export function needsHttpRelay(stream: Stream): boolean {
  if (!/^https?:\/\//i.test(stream.address)) return false
  const hasHeaders = !!stream.headers && Object.keys(stream.headers).length > 0
  if (hasHeaders || Boolean(stream.username || stream.password)) return true
  try {
    const u = new URL(stream.address)
    return Boolean(u.username || u.password)
  } catch { return false }
}

let relayRestarting = false
let httpRelayRestarting = false
export function setRelay(value: RtspRelay | null): void {
  relay = value
  if (!value) return
  value.onFailure = (host, reason) => { note(`failure: ${reason}`); markDirect(host, reason) }
  value.debug = line => {
    const request = /^> ([A-Z_]+) \S+ RTSP\/1\.0( \[auth\])?/.exec(line)
    if (request) { note(`> ${request[1]}${request[2] ?? ''}`); return }
    const reply = /^< (RTSP\/1\.0 \d{3}[^\r\n]{0,40})/.exec(line)
    if (reply) note(`< ${reply[1]}`)
  }
  value.onEvent = line => note(line)
  value.onRefused = (host, status) => { note(`camera refused a session: RTSP ${status}`); for (const listener of refusedListeners) listener(host, status) }
}

// A camera answering 453 (Not Enough Bandwidth) or 503 (Service Unavailable) has run out of sessions.
const refusedListeners: ((host: string, status: string) => void)[] = []
export function onCameraRefused(listener: (host: string, status: string) => void): void { refusedListeners.push(listener) }

// Cameras that could not be set up through the relay use the direct (0.55) connection temporarily (15m TTL).
const DIRECT_TTL_MS = 15 * 60 * 1000
const directHosts = new Map<string, { reason: string; until: number }>()
export function markDirect(host: string, reason: string): void {
  if (!host) return
  // Never fall back to plaintext command-line credentials on auth rejection, session limits, or transient network errors.
  if (/rejected the credentials|connection error|did not respond|401|403|453|503|unauthorized|forbidden|not enough bandwidth|service unavailable|connection refused|timed out|no route|reset by peer|broken pipe|host is unreachable|network is unreachable/i.test(reason)) return
  const existing = directHosts.get(host)
  if (!existing || existing.until < Date.now()) {
    directHosts.set(host, { reason, until: Date.now() + DIRECT_TTL_MS })
    note(`camera switched to direct connection: ${reason}`)
  }
}
export function clearDirectHost(host: string): void {
  if (host) directHosts.delete(host)
}
export function usesRelay(stream: Stream): boolean {
  try {
    const u = new URL(stream.address)
    if (u.protocol !== 'rtsp:' && u.protocol !== 'rtsps:') return false
    const entry = directHosts.get(u.hostname)
    if (entry && entry.until < Date.now()) directHosts.delete(u.hostname)
    return !!relay?.ready && !directHosts.has(u.hostname)
  } catch { return false }
}
export function hostOf(stream: Stream): string {
  try { return new URL(stream.address).hostname } catch { return '' }
}
/** Relay summary for diagnostics (no addresses: cameras are counted, reasons listed). */
export function relayStatus(): string {
  if (!relay?.ready) return 'Not running (direct camera connections)'
  const now = Date.now()
  for (const [k, v] of directHosts) if (v.until < now) directHosts.delete(k)
  if (!directHosts.size) return 'Active for all cameras'
  return `Active · direct fallback for ${directHosts.size} camera(s): ${[...new Set([...directHosts.values()].map(v => v.reason))].join('; ')}`
}

function availableEncoders(): Set<string> {
  if (encoders) return encoders
  try {
    const text = execFileSync(ffmpegPath(), ['-hide_banner', '-encoders'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
    encoders = new Set(text.split(/\r?\n/).map(l => l.trim().split(/\s+/)[1]).filter(Boolean))
  } catch {
    encoders = new Set()
  }
  return encoders
}

// Hardware H.264 encoder that actually works on this PC (driver present), found once in the
// background at startup: NVIDIA NVENC, then AMD AMF, then Intel Quick Sync.
let hardwareEncoder: string | null = null
const HARDWARE_ARGS: Record<string, string[]> = {
  h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'll', '-zerolatency', '1', '-rc', 'cbr', '-b:v', '8M'],
  h264_amf: ['-c:v', 'h264_amf', '-usage', 'lowlatency', '-b:v', '8M'],
  // Avoid hardcoded -low_power 1 so Intel QSV works even on systems without HuC firmware.
  h264_qsv: ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-b:v', '8M']
}
const HARDWARE_RECORD_ARGS: Record<string, string[]> = {
  h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-b:v', '2M', '-maxrate', '3M', '-bufsize', '6M'],
  h264_amf: ['-c:v', 'h264_amf', '-rc', 'vbr_peak', '-b:v', '2M', '-maxrate', '3M', '-bufsize', '6M'],
  h264_qsv: ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-b:v', '2M', '-maxrate', '3M', '-bufsize', '6M']
}
const PROBE_WIDTH = 1280
const PROBE_HEIGHT = 720
const PROBE_FRAMES = 15
const PROBE_NV12_BYTES = (PROBE_WIDTH * PROBE_HEIGHT * 3) / 2

/** Builds FFmpeg probe args using rawvideo/pipe:0 (works in trimmed LGPL builds without lavfi/testsrc2). */
export function hardwareProbeArgs(name: string): string[] {
  const enc = HARDWARE_ARGS[name]
  if (!enc) throw new Error(`Unknown hardware encoder: ${name}`)
  return [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'nv12', '-s', `${PROBE_WIDTH}x${PROBE_HEIGHT}`, '-r', '30', '-i', 'pipe:0',
    '-frames:v', String(PROBE_FRAMES), '-pix_fmt', 'nv12', ...enc, '-f', 'null', '-'
  ]
}

export async function detectHardwareEncoder(): Promise<string | null> {
  const blankFrame = Buffer.alloc(PROBE_NV12_BYTES)
  for (const name of Object.keys(HARDWARE_ARGS)) {
    if (!availableEncoders().has(name)) continue
    const ok = await new Promise<boolean>(resolve => {
      const proc = new FfmpegProcess(hardwareProbeArgs(name), { stdin: true })
      let settled = false
      const finish = (v: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(v)
      }
      const timer = setTimeout(() => { proc.kill(); finish(false) }, 8000)
      proc.onExit(code => finish(code === 0))
      const stdin = proc.child.stdin
      if (!stdin) { proc.kill(); finish(false); return }
      stdin.on('error', () => { /* expected EPIPE when an unavailable hardware encoder exits early */ })
      let written = 0
      const pump = (): void => {
        while (!settled && !stdin.destroyed && written < PROBE_FRAMES) {
          written++
          if (!stdin.write(blankFrame)) { stdin.once('drain', pump); return }
        }
        if (!settled && !stdin.destroyed) stdin.end()
      }
      pump()
    })
    if (ok) { hardwareEncoder = name; return name }
  }
  return null
}
export function encoderStatus(): string { return hardwareEncoder ? `${hardwareEncoder} (hardware)` : availableEncoders().has('libx264') ? 'libx264 (software)' : 'h264_mf' }

/**
 * H.264 encoder for compatibility conversion (only streams that need it). Order: a hardware
 * encoder verified on this PC (NVENC, AMF, Quick Sync), then x264 (local GPL build), then Windows
 * Media Foundation, which itself uses the GPU's encoder when Windows has one. Every path caps the
 * picture at 1920 pixels wide and uses no B-frames, so weaker PCs keep up.
 */
export function videoEncoderArgs(purpose: 'live' | 'record'): string[] {
  const common = ['-vf', "scale='min(1920,iw)':-2", '-g', '30', '-bf', '0']
  if (hardwareEncoder) {
    // DVR recordings share a 128 MB buffer: dedicated VBR + maxrate/bufsize (without low-latency flags) gives better quality per MB.
    const args = purpose === 'record'
      ? (HARDWARE_RECORD_ARGS[hardwareEncoder] ?? HARDWARE_ARGS[hardwareEncoder])
      : HARDWARE_ARGS[hardwareEncoder]
    return [...args, '-pix_fmt', 'nv12', ...common]
  }
  if (availableEncoders().has('libx264')) {
    return purpose === 'live'
      ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', ...common]
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-maxrate', '3M', '-bufsize', '6M', '-pix_fmt', 'yuv420p', ...common]
  }
  return ['-c:v', 'h264_mf', '-scenario', purpose === 'live' ? 'live_streaming' : 'camera_record', '-pix_fmt', 'nv12', '-b:v', purpose === 'record' ? '2M' : '4M', ...common]
}

/**
 * Input URL for FFmpeg. Through the local relay the command line contains only a one-time
 * 127.0.0.1 token; camera credentials are applied by the relay. Without the relay the
 * credentials are embedded in the URL (VLC :rtsp-user / :rtsp-pwd equivalent).
 */
function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
}

export function isLocalLanHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]
  if (!h) return false
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan')) return true
  if (h.includes(':')) {
    // IPv6 loopback (::1 or 0:0:0:0:0:0:0:1)
    if (h === '::1' || /^(?:0+:){7}0*1$/.test(h)) return true
    // IPv6 ULA (fc00::/7) and link-local (fe80::/10)
    if (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)) return true
    // IPv4-mapped IPv6 in dotted form (::ffff:a.b.c.d) or URL-normalized hex form (::ffff:xxxx:xxxx)
    const dotted = /^(?:::ffff:|(?:0+:){5}ffff:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
    if (dotted) return isPrivateIpv4Octets(Number(dotted[1]), Number(dotted[2]), Number(dotted[3]), Number(dotted[4]))
    const hex = /^(?:::ffff:|(?:0+:){5}ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h)
    if (hex) {
      const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16)
      return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff)
    }
    return false
  }
  // Single-label DNS hostname (e.g. "nvr", "front-cam") without dots or colons.
  if (!h.includes('.')) return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return false
  return isPrivateIpv4Octets(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]))
}

export function rtspUrl(stream: Stream): string {
  // A stopped relay is restarted in the background; this connection goes direct meanwhile.
  if (relay && !relay.ready && !relayRestarting) {
    relayRestarting = true
    note('relay was stopped; restarting')
    relay.start().catch(() => note('relay restart failed')).finally(() => { relayRestarting = false })
  }
  if (httpRelay && !httpRelay.ready && !httpRelayRestarting && needsHttpRelay(stream)) {
    httpRelayRestarting = true
    note('HTTP relay was stopped; restarting')
    httpRelay.start().catch(() => note('HTTP relay restart failed')).finally(() => { httpRelayRestarting = false })
  }
  if (relay && usesRelay(stream)) return relay.register(stream)
  if (httpRelay?.ready && needsHttpRelay(stream)) return httpRelay.register(stream)
  const url = new URL(stream.address)
  if (url.protocol === 'rtsps:' && url.searchParams.has('enableSrtp')) url.searchParams.delete('enableSrtp')
  if (stream.username) url.username = stream.username
  if (stream.password) url.password = stream.password
  return url.toString()
}

// Per-stream workarounds learned from real failures, remembered across restarts:
//  - long: the stream describes itself (SPS) only every second or two, so a short probe fails.
//  - convert: the stream arrives but Chromium cannot show it (e.g. intra-refresh H.264 without
//    keyframes), so it is converted to standard H.264.
// Streams are keyed by a hash of address and user name; no address is stored.
export type HdStatus = 'ok' | 'decode' | 'unavailable'
export interface StreamFix { long?: boolean; probe?: number; convert?: boolean; hd?: HdStatus; hdv?: number; at: number }
// Raised when the HD rules change, so older results are checked again (4: strict smoothness matching LiveVideo).
const HD_RULES = 4
let fixes: Record<string, StreamFix> = {}
let saveFixes: (value: Record<string, StreamFix>) => void = () => {}
const FIX_DAYS = 30
export function setStreamFixStore(initial: Record<string, StreamFix>, save: (value: Record<string, StreamFix>) => void): void {
  const now = Date.now()
  // Re-checked monthly in case a camera firmware update fixed the stream.
  fixes = Object.fromEntries(Object.entries(initial ?? {}).filter(([, f]) => f && now - f.at < FIX_DAYS * 86400000))
  saveFixes = save
}
const fixKey = (stream: Stream): string => createHash('sha256').update(`argusview-stream|${stream.address}|${stream.username}`).digest('hex').slice(0, 24)
function updateFix(stream: Stream, change: Partial<StreamFix>, message: string): void {
  const key = fixKey(stream), current = fixes[key]
  if (current && Object.entries(change).every(([k, v]) => current[k as keyof StreamFix] === v)) return
  fixes = { ...fixes, [key]: { ...current, ...change, at: Date.now() } }
  saveFixes(fixes)
  note(`${stream.label.startsWith('HD') ? 'HD' : 'SD'} stream ${message}; remembered`)
}
/** Probe length in seconds for streams that needed a longer one, else 0. */
export function longProbeSeconds(stream: Stream): number { const f = fixes[fixKey(stream)]; return f?.long ? f.probe ?? 2.5 : 0 }
export function needsLongProbe(stream: Stream): boolean { return longProbeSeconds(stream) > 0 }
/** Each failure with the stream unidentified lengthens its probe: 2.5 s, 6 s, then 10 s. */
export function markLongProbe(stream: Stream): void {
  const current = longProbeSeconds(stream)
  const probe = current === 0 ? 2.5 : current < 6 ? 6 : 10
  updateFix(stream, { long: true, probe }, `needs a ${probe} s probe (picture size arrives late)`)
}
export function needsConversion(stream: Stream): boolean { return !!fixes[fixKey(stream)]?.convert }
/** True when a stream should be decoded by FFmpeg to raw frames (compatibility fix or MJPEG transport). */
export function shouldDecode(stream: Stream): boolean { return stream.transport === 'mjpeg' || needsConversion(stream) }
export function markConversion(stream: Stream): void { updateFix(stream, { convert: true }, 'cannot be shown directly; converted') }
export function clearStreamFixes(): void { fixes = {}; saveFixes(fixes) }
/** Result of the background HD check (or of HD failing every way when someone tried it). */
export function hdStatus(stream: Stream): HdStatus | undefined { const f = fixes[fixKey(stream)]; return f?.hdv === HD_RULES ? f.hd : undefined }
export function setHdStatus(stream: Stream, status: HdStatus): void {
  updateFix(stream, status === 'decode' ? { hd: status, hdv: HD_RULES, convert: true } : { hd: status, hdv: HD_RULES, convert: status === 'unavailable' ? undefined : false },
    status === 'ok' ? 'plays normally' : status === 'decode' ? 'uses compatibility playback' : 'does not work; HD hidden for this camera')
}
export function streamFixSummary(): string {
  const all = Object.values(fixes)
  if (!all.length) return 'None'
  const hd = (s: HdStatus): number => all.filter(f => f.hd === s).length
  return `${all.filter(f => f.convert).length} stream(s) compatibility/converted, ${all.filter(f => f.long).length} with longer probe (${all.filter(f => f.long).map(f => `${f.probe ?? 2.5} s`).join(', ')})`
    + ` · HD checked: ${hd('ok')} normal, ${hd('decode')} compatibility, ${hd('unavailable')} hidden`
}
/** True when FFmpeg failed because it could not identify the stream, not because of the network. */
export function isFormatError(error: string): boolean {
  return /codec parameters|write header|dimensions not set|matches no streams/i.test(error)
}

export interface InputOptions {
  lowLatency?: boolean
  /** Last-resort probing for streams FFmpeg could not identify with the normal limits. */
  deepProbe?: boolean
  hardware?: boolean
  /** Pace non-RTSP (HTTP/HLS) inputs at native 1× frame rate so VOD/buffered playlists do not flood CPU. */
  realtime?: boolean
}

export function rtspInput(stream: Stream, options: InputOptions = {}): string[] {
  const isRtsp = /^rtsps?:\/\//i.test(stream.address)
  const isRtsps = /^rtsps:\/\//i.test(stream.address)
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error']
  if (isRtsp) {
    args.push('-rtsp_transport', 'tcp', '-timeout', '10000000')
    // Local LAN NVRs commonly serve RTSPS with self-signed certificates; never disable verification on public hosts.
    // When relayed through RtspRelay, FFmpeg talks plain loopback RTSP while RtspRelay terminates TLS upstream.
    if (isRtsps && !usesRelay(stream) && isLocalLanHost(hostOf(stream))) args.push('-tls_verify', '0')
  } else {
    // Use -readrate with burst instead of -re so live HTTP/HLS streams can catch up after network jitter without permanent drift.
    if (options.realtime && stream.transport !== 'mjpeg') args.push('-readrate', '1.0', '-readrate_initial_burst', '2')
    args.push('-rw_timeout', '10000000')
  }
  if (options.hardware) args.push('-hwaccel', process.platform === 'win32' ? 'd3d11va' : 'auto')
  // Probing stops as soon as every stream is understood; the limits only matter when a large
  // HD keyframe arrives late. Retries escalate so a big HD stream is not cut off mid-probe.
  // Some HD streams only describe themselves (SPS: picture size) with keyframes several seconds
  // apart; a short probe then fails with "Could not write header (incorrect codec parameters)".
  // A long probe always costs several seconds, so it is used only for streams that needed it.
  // Such streams have described themselves within 1–3 s in practice; 2.5 s keeps HD quick.
  const probe = longProbeSeconds(stream)
  const [duration, size] = probe ? [String(Math.round(probe * 1000000)), String(Math.round(probe * 2000000))] : options.deepProbe ? ['3000000', '5000000'] : options.lowLatency ? ['500000', '500000'] : ['1000000', '2000000']
  args.push('-fflags', '+nobuffer+genpts', '-flags', 'low_delay', '-analyzeduration', duration, '-probesize', size)
  args.push('-i', rtspUrl(stream))
  return args
}

const activeFfmpegProcesses = new Set<FfmpegProcess>()

/** Kills every tracked FFmpeg child process on app shutdown so no orphan ffmpeg.exe survives on Windows. */
export function killAllFfmpeg(): void {
  for (const proc of [...activeFfmpegProcesses]) proc.kill()
  activeFfmpegProcesses.clear()
}

export class FfmpegProcess {
  readonly child: ChildProcess
  private stderrTail = ''
  private exitCode: number | null = null
  private exitListeners: ((code: number | null) => void)[] = []
  private done = false

  constructor(args: string[], options: { stdin?: boolean; stdout?: boolean; cwd?: string } = {}) {
    this.child = spawn(ffmpegPath(), args, { stdio: [options.stdin ? 'pipe' : 'ignore', options.stdout ? 'pipe' : 'ignore', 'pipe'], windowsHide: true, cwd: options.cwd })
    activeFfmpegProcesses.add(this)
    this.child.stderr?.setEncoding('utf8')
    this.child.stderr?.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2000)
    })
    const finish = (code: number | null): void => {
      if (this.done) return
      this.done = true
      activeFfmpegProcesses.delete(this)
      this.exitCode = code
      for (const listener of this.exitListeners) listener(code)
      this.exitListeners = []
    }
    this.child.on('error', () => finish(-1))
    // Use 'close' (not 'exit') so stdout/stderr pipes always finish draining before exit listeners run on Windows.
    this.child.on('close', code => finish(code))
  }

  get exited(): boolean { return this.done }
  get code(): number | null { return this.exitCode }

  onExit(listener: (code: number | null) => void): void {
    if (this.done) listener(this.exitCode)
    else this.exitListeners.push(listener)
  }

  /** Last FFmpeg error lines (up to three, newest last) with any credentials or addresses removed. */
  lastError(): string {
    const lines = [...new Set(this.stderrTail.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean))].slice(-3)
    return lines.join(' / ').replace(/\b(?:rtsps?|https?):\/\/\S+/gi, '[url]').replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '…')
      .replace(/ @ 0x?[0-9a-f]+\]/gi, ']').slice(0, 320)
  }

  kill(): void {
    if (this.done) return
    try { this.child.kill('SIGKILL') } catch { /* already gone */ }
  }
}
