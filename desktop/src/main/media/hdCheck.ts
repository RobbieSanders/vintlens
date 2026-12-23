// Background HD check: finds out, without anyone pressing HD, whether a camera's HD stream
// plays in the normal player, needs TV-style playback, or does not work at all. Single-session
// cameras allow one stream at a time, so a check runs only for a camera with no open connection,
// one camera at a time, and stops immediately when that camera is wanted.
import type { Stream } from '../core/provider'
import { FfmpegProcess, isFormatError, markLongProbe, rtspInput, type HdStatus } from './ffmpeg'
import { fragmentStartsWithKeyframe } from './liveStreams'

// Cameras send a complete picture every 1-4 s normally; 12 s leaves room for slow ones.
const COPY_MS = 12000
// TV-style check: first picture within 10 s, then smooth pictures for 3 s.
const DECODE_MS = 10000
const WINDOW_MS = 3000
// Smooth, not just playing: at least 8 pictures per second and no pause longer than 0.75 s (matching LiveVideo).
export const MIN_FPS = 8
export const MAX_GAP_MS = 750
const MAX_PENDING_BYTES = 16 * 1024 * 1024

export interface HdCheck { result: Promise<HdStatus | null>; cancel(): void }

/** True when an mdat (length-prefixed NAL units) holds an IDR picture: H.264 type 5, HEVC IRAP 16-21. */
export function containsIdr(mdat: Buffer, hevc: boolean): boolean {
  let o = 8
  while (o + 5 <= mdat.length) {
    const size = mdat.readUInt32BE(o)
    if (size <= 0 || o + 4 + size > mdat.length) return false
    const header = mdat[o + 4]
    const type = hevc ? (header >> 1) & 0x3f : header & 0x1f
    if (hevc ? type >= 16 && type <= 21 : type === 5) return true
    o += 4 + size
  }
  return false
}

/** Step 1: copy to fragmented MP4; a real IDR keyframe followed by 3 s of steady fragments means the normal player can run smoothly. */
function copyCheck(stream: Stream, cancelled: () => boolean): { result: Promise<'ok' | 'nokey' | 'none' | 'format' | null>; stop(): void } {
  const args = [...rtspInput(stream, { lowLatency: false }), '-map', '0:v:0', '-c:v', 'copy', '-an',
    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '100000', 'pipe:1']
  const process = new FfmpegProcess(args, { stdout: true })
  let pending = Buffer.alloc(0), moof: Buffer | null = null, fragments = 0, settled = false, hevc = false
  let idrAt = 0, lastMdatAt = 0, postIdrFragments = 0, maxGap = 0
  let windowTimer: NodeJS.Timeout | undefined
  let resolve!: (v: 'ok' | 'nokey' | 'none' | 'format' | null) => void
  const result = new Promise<'ok' | 'nokey' | 'none' | 'format' | null>(r => { resolve = r })
  const finish = (v: 'ok' | 'nokey' | 'none' | 'format' | null): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    clearTimeout(windowTimer)
    process.kill()
    resolve(cancelled() ? null : v)
  }
  const timer = setTimeout(() => finish(fragments > 0 ? 'nokey' : 'none'), COPY_MS)
  process.child.stdout!.on('data', (chunk: Buffer) => {
    let buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk
    let offset = 0
    while (buffer.length - offset >= 8) {
      const size = buffer.readUInt32BE(offset)
      if (size < 8) { finish(fragments > 0 ? 'nokey' : 'none'); return }
      if (buffer.length - offset < size) break
      const box = buffer.subarray(offset, offset + size)
      offset += size
      const type = box.toString('latin1', 4, 8)
      if (type === 'moov') hevc = box.includes('hvcC') || box.includes('hvc1') || box.includes('hev1')
      else if (type === 'moof') moof = Buffer.from(box)
      // FFmpeg also flags intra-refresh recovery points as keyframes; Chromium needs a real IDR,
      // and some indoor cameras send 1 IDR then stall — verify steady flow for WINDOW_MS.
      else if (type === 'mdat' && moof) {
        const now = Date.now()
        fragments++
        if (idrAt) {
          postIdrFragments++
          maxGap = Math.max(maxGap, now - lastMdatAt)
          lastMdatAt = now
        } else if (fragmentStartsWithKeyframe(moof) && containsIdr(box, hevc)) {
          idrAt = lastMdatAt = now
          clearTimeout(timer)
          windowTimer = setTimeout(() => {
            const tailGap = Date.now() - lastMdatAt
            const steady = postIdrFragments >= 6 && Math.max(maxGap, tailGap) <= 1500
            finish(steady ? 'ok' : 'nokey')
          }, WINDOW_MS)
        }
        moof = null
      }
    }
    const remainder = buffer.length - offset
    if (remainder > MAX_PENDING_BYTES) { finish(fragments > 0 ? 'nokey' : 'none'); return }
    pending = Buffer.from(buffer.subarray(offset))
  })
  process.onExit(() => finish(isFormatError(process.lastError()) ? 'format' : fragments > 0 ? 'nokey' : 'none'))
  return { result, stop: () => finish(null) }
}

/** Step 2: decode like the TV does; steady pictures mean TV-style playback works. */
function decodeCheck(stream: Stream, cancelled: () => boolean): { result: Promise<boolean | null>; stop(): void } {
  const args = [...rtspInput(stream, { lowLatency: false, hardware: true }), '-map', '0:v:0', '-an',
    '-vf', "scale='min(640,iw)':-2", '-pix_fmt', 'yuv420p', '-f', 'yuv4mpegpipe', 'pipe:1']
  const process = new FfmpegProcess(args, { stdout: true })
  // Smooth enough to watch: MIN_FPS pictures per second and no gap over MAX_GAP_MS, for WINDOW_MS.
  let frames = 0, firstAt = 0, lastAt = 0, maxGap = 0, settled = false
  let resolve!: (v: boolean | null) => void
  const result = new Promise<boolean | null>(r => { resolve = r })
  const finish = (v: boolean | null): void => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(window); process.kill(); resolve(cancelled() ? null : v) }
  let window: NodeJS.Timeout | undefined
  const enough = (): boolean => frames >= MIN_FPS * (WINDOW_MS / 1000) && Math.max(maxGap, Date.now() - lastAt) <= MAX_GAP_MS
  const timer = setTimeout(() => finish(false), DECODE_MS)
  let tail = Buffer.alloc(0)
  process.child.stdout!.on('data', (chunk: Buffer) => {
    const buf = tail.length ? Buffer.concat([tail, chunk]) : chunk
    // Each picture starts with "FRAME\n"; carry trailing 5 bytes across chunks so markers are never split.
    for (let i = buf.indexOf('FRAME\n'); i >= 0; i = buf.indexOf('FRAME\n', i + 6)) {
      const now = Date.now()
      if (!firstAt) { firstAt = lastAt = now; clearTimeout(timer); window = setTimeout(() => finish(enough()), WINDOW_MS); continue }
      maxGap = Math.max(maxGap, now - lastAt); lastAt = now
      frames++
      if (maxGap > 1000) { finish(false); return }
    }
    tail = buf.length > 5 ? Buffer.from(buf.subarray(buf.length - 5)) : Buffer.from(buf)
  })
  process.onExit(() => finish(firstAt > 0 && enough()))
  return { result, stop: () => finish(null) }
}

/** Checks one HD stream. Resolves null when cancelled (the result is then not stored). */
export function checkHdStream(stream: Stream): HdCheck {
  let cancelled = false
  let stopCurrent: () => void = () => {}
  const result = (async (): Promise<HdStatus | null> => {
    for (let round = 0; round < 3; round++) {
      if (cancelled) return null
      const copy = copyCheck(stream, () => cancelled); stopCurrent = copy.stop
      const outcome = await copy.result
      if (cancelled || outcome === null) return null
      if (outcome === 'ok') return 'ok'
      if (outcome === 'format') { markLongProbe(stream); continue }
      if (outcome === 'none') return 'unavailable'
      if (cancelled) return null
      const decode = decodeCheck(stream, () => cancelled); stopCurrent = decode.stop
      const decoded = await decode.result
      if (cancelled || decoded === null) return null
      return decoded ? 'decode' : 'unavailable'
    }
    return 'unavailable'
  })()
  return { result, cancel: () => { cancelled = true; stopCurrent() } }
}
