// Stream URL validation, credential extraction, and FFmpeg connection probing for BYO cameras
// (RTSP, RTSPS, and HTTP/HLS bridges such as go2rtc, Home Assistant, MediaMTX, and ring-mqtt).
import { SafeError } from './errors'
import type { Stream, StreamTransport } from './provider'
import { FfmpegProcess, rtspInput } from '../media/ffmpeg'
import type { StreamProbeResult } from '../../shared/types'

const ALLOWED_PROTOCOLS = new Set(['rtsp:', 'rtsps:', 'http:', 'https:', 'webrtc:', 'webrtcs:'])

export interface ValidatedStreamUrl {
  /** Sanitized URL with any embedded user:pass stripped out. */
  address: string
  transport: StreamTransport
  embeddedUser: string
  embeddedPass: string
}

export function validateStreamUrl(raw: string): ValidatedStreamUrl {
  const trimmed = raw.trim()
  if (!trimmed) throw new SafeError('Enter a stream URL.')
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) throw new SafeError('Stream URL contains invalid whitespace or control characters.')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new SafeError('Enter a valid stream URL (for example, rtsp://192.168.1.50:554/stream1).')
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new SafeError('Stream URL must start with rtsp://, rtsps://, http://, https://, or webrtc://.')
  }
  if (!parsed.hostname) throw new SafeError('Stream URL must include a camera IP address or hostname.')

  let embeddedUser = ''
  let embeddedPass = ''
  try { embeddedUser = parsed.username ? decodeURIComponent(parsed.username) : '' } catch { embeddedUser = parsed.username }
  try { embeddedPass = parsed.password ? decodeURIComponent(parsed.password) : '' } catch { embeddedPass = parsed.password }

  parsed.username = ''
  parsed.password = ''
  parsed.hash = ''
  // Some NVRs append `?enableSrtp` to RTSPS URLs, which causes FFmpeg's RTSP demuxer to fail with 461.
  if (parsed.protocol === 'rtsps:' && parsed.searchParams.has('enableSrtp')) {
    parsed.searchParams.delete('enableSrtp')
  }

  const lowerPath = parsed.pathname.toLowerCase()
  const transport: StreamTransport = parsed.protocol === 'webrtc:' || parsed.protocol === 'webrtcs:'
    || lowerPath.endsWith('/whep') || lowerPath.includes('/api/webrtc')
    ? 'webrtc'
    : parsed.protocol === 'rtsp:' || parsed.protocol === 'rtsps:'
      ? 'rtsp'
      : lowerPath.endsWith('.m3u8')
        ? 'hls'
        : lowerPath.includes('mjpg') || lowerPath.includes('mjpeg') || lowerPath.includes('snapshot')
          ? 'mjpeg'
          : 'hls'

  return {
    address: parsed.toString(),
    transport,
    embeddedUser,
    embeddedPass
  }
}

export interface ParsedProbeInfo {
  codec?: string
  resolution?: string
  hasAudio: boolean
}

/** Parses FFmpeg `-loglevel info` stderr output for video codec, resolution, and audio track. */
export function parseProbeOutput(stderr: string): ParsedProbeInfo {
  let codec: string | undefined
  let resolution: string | undefined
  let hasAudio = false
  for (const line of stderr.split(/\r?\n/)) {
    const videoMatch = /Stream\s+#\d+:\d+[^:]*:\s*Video:\s*([a-zA-Z0-9_.-]+)(.*)/i.exec(line)
    if (videoMatch && !codec) {
      codec = videoMatch[1].toUpperCase()
      const resMatch = /\b(\d{3,4}x\d{3,4})\b/.exec(videoMatch[2])
      if (resMatch) resolution = resMatch[1]
    }
    if (/Stream\s+#\d+:\d+[^:]*:\s*Audio:/i.test(line)) hasAudio = true
  }
  return { codec, resolution, hasAudio }
}

/** Converts raw FFmpeg stderr into a clear, safe user-facing failure message. */
export function classifyProbeError(stderr: string, fallback: string): string {
  const lower = stderr.toLowerCase()
  if (lower.includes('401 unauthorized') || lower.includes('403 forbidden') || lower.includes('authentication failed')) {
    return 'Authentication failed. Check the camera username and password.'
  }
  if (lower.includes('404 not found') || lower.includes('stream not found')) {
    return 'Stream path not found (404). Check the RTSP path on the camera.'
  }
  if (lower.includes('connection refused')) {
    return 'Connection refused. Verify the IP address, RTSP port (usually 554), and that RTSP is enabled on the camera.'
  }
  if (lower.includes('no route to host') || lower.includes('network is unreachable') || lower.includes('host is unreachable') || lower.includes('name or service not known') || lower.includes('could not resolve')) {
    return 'Camera could not be reached on the network. Check the IP address or hostname.'
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'Connection timed out. Make sure the camera is powered on and reachable from this PC.'
  }
  return fallback || 'Could not connect to the camera stream.'
}

/**
 * Verifies a camera stream using FFmpeg (through RtspRelay when applicable so credentials never
 * appear on the command line) by decoding a single video frame.
 */
export function probeStream(stream: Stream, timeoutMs = 10000): Promise<StreamProbeResult> {
  const started = performance.now()
  const baseInput = rtspInput(stream, { lowLatency: false, deepProbe: false })
  const logIdx = baseInput.indexOf('-loglevel')
  if (logIdx >= 0 && logIdx + 1 < baseInput.length) baseInput[logIdx + 1] = 'info'

  const args = [...baseInput, '-map', '0:v:0', '-frames:v', '1', '-an', '-f', 'null', '-']
  const proc = new FfmpegProcess(args)
  let headStderr = ''
  let tailStderr = ''
  proc.child.stderr?.on('data', (chunk: string) => {
    if (headStderr.length < 8192) headStderr = (headStderr + chunk).slice(0, 8192)
    tailStderr = (tailStderr + chunk).slice(-8192)
  })

  return new Promise<StreamProbeResult>(resolve => {
    let settled = false
    const finish = (result: StreamProbeResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      proc.kill()
      resolve(result)
    }
    const timer = setTimeout(() => {
      finish({
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        detail: `Connection timed out after ${Math.round(timeoutMs / 1000)} seconds.`
      })
    }, timeoutMs)

    proc.onExit(code => {
      const latencyMs = Math.round(performance.now() - started)
      const rawStderr = headStderr + '\n' + tailStderr
      const info = parseProbeOutput(rawStderr)
      if (code === 0 && info.codec) {
        const parts = [info.codec, info.resolution, info.hasAudio ? 'Audio' : 'No audio'].filter(Boolean)
        finish({
          ok: true,
          codec: info.codec,
          resolution: info.resolution,
          hasAudio: info.hasAudio,
          latencyMs,
          detail: `Connected (${parts.join(' · ')}) in ${latencyMs} ms.`
        })
      } else {
        finish({
          ok: false,
          latencyMs,
          detail: classifyProbeError(rawStderr, proc.lastError())
        })
      }
    })
  })
}
