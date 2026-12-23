// Live camera view: FFmpeg remuxes RTSP into low-latency fragmented MP4 which the renderer
// plays through Media Source Extensions. Audio (Opus) is transcoded to AAC when requested.
//
// Fast switching: one FFmpeg process per camera/quality/audio combination is shared by all
// viewers, kept warm briefly after the last viewer leaves, and new viewers start immediately
// from the cached init segment plus the most recent keyframe group (GOP).
import { randomUUID } from 'node:crypto'
import type { Stream } from '../core/provider'
import { FfmpegProcess, hostOf, isFormatError, markDirect, markLongProbe, onCameraRefused, rtspInput, usesRelay, videoEncoderArgs } from './ffmpeg'

export interface LiveOptions {
  audio: boolean
  transcode: boolean
  lowLatency: boolean
  deepProbe?: boolean
  /** Decode in FFmpeg and send raw pictures (TV-style fallback). */
  decode?: boolean
  /** Max pixel width when `decode` is enabled (defaults to 1920; dashboard tiles use 960). */
  maxWidth?: number
  /** Optional FPS cap when `decode` is enabled (0 or omitted = passthrough; dashboard tiles use 15). */
  maxFps?: number
  hardware: boolean
}

/** O(1) push / O(n) single-copy chunk queue — avoids O(n²) Buffer.concat churn on multi-MB frames. */
export class ChunkQueue {
  private chunks: Buffer[] = []
  length = 0

  push(chunk: Buffer): void {
    if (!chunk.length) return
    this.chunks.push(chunk)
    this.length += chunk.length
  }

  peekByte(): number {
    return this.length > 0 ? this.chunks[0][0] : -1
  }

  peekUInt16BE(offset: number): number {
    if (this.length < offset + 2) return 0
    if (this.chunks[0].length >= offset + 2) return this.chunks[0].readUInt16BE(offset)
    const tmp = Buffer.allocUnsafe(2)
    let skip = offset, filled = 0
    for (const c of this.chunks) {
      if (skip >= c.length) { skip -= c.length; continue }
      const n = Math.min(c.length - skip, 2 - filled)
      c.copy(tmp, filled, skip, skip + n)
      skip = 0
      filled += n
      if (filled === 2) break
    }
    return tmp.readUInt16BE(0)
  }

  indexOfCrlfCrlf(maxScan = 65536): number {
    let seen = 0
    let match = 0
    const seq = [0x0d, 0x0a, 0x0d, 0x0a]
    for (const c of this.chunks) {
      const limit = Math.min(c.length, maxScan - seen)
      for (let i = 0; i < limit; i++) {
        const b = c[i]
        if (b === seq[match]) {
          match++
          if (match === 4) return seen + i - 3
        } else {
          match = b === seq[0] ? 1 : 0
        }
      }
      seen += limit
      if (seen >= maxScan) break
    }
    return -1
  }

  clear(): void {
    this.chunks = []
    this.length = 0
  }

  peekUInt32BE(): number {
    if (this.length < 4) return 0
    if (this.chunks[0].length >= 4) return this.chunks[0].readUInt32BE(0)
    const tmp = Buffer.allocUnsafe(4)
    let filled = 0
    for (const c of this.chunks) {
      const n = Math.min(c.length, 4 - filled)
      c.copy(tmp, filled, 0, n)
      filled += n
      if (filled === 4) break
    }
    return tmp.readUInt32BE(0)
  }

  indexOfNewline(maxScan = 256): number {
    let seen = 0
    for (const c of this.chunks) {
      const limit = Math.min(c.length, maxScan - seen)
      const idx = c.subarray(0, limit).indexOf(0x0a)
      if (idx >= 0) return seen + idx
      seen += limit
      if (seen >= maxScan) break
    }
    return -1
  }

  take(n: number): Buffer {
    if (n <= 0) return Buffer.alloc(0)
    if (this.chunks.length && this.chunks[0].length >= n) {
      const first = this.chunks[0]
      this.length -= n
      if (first.length === n) {
        this.chunks.shift()
        return first
      }
      const out = Buffer.from(first.subarray(0, n))
      this.chunks[0] = first.subarray(n)
      return out
    }
    const out = Buffer.allocUnsafe(n)
    let filled = 0
    while (filled < n) {
      const first = this.chunks[0]
      const need = n - filled
      if (first.length <= need) {
        first.copy(out, filled)
        filled += first.length
        this.chunks.shift()
      } else {
        first.copy(out, filled, 0, need)
        filled += need
        this.chunks[0] = first.subarray(need)
      }
    }
    this.length -= n
    return out
  }
}

const LINGER_MS = 10000
// Some IP cameras (doorbells especially) allow only a few simultaneous RTSP
// sessions. Idle warm connections are released before they could make a new one wait.
// The starting budget fits a 4-camera dashboard plus one HD camera page; it is lowered
// automatically when a camera refuses a session (RTSP 453/503) through the relay.
const DEFAULT_PER_HOST = 5
const MIN_PER_HOST = 1
// The "keep connected" camera is refreshed by the main window every few seconds while it is
// visible and unlocked; without refreshes it closes after this long.
const KEEP_MS = 20000
const MAX_GOP_BYTES = 12 * 1024 * 1024
const MAX_CONSUMER_BACKLOG = 8 * 1024 * 1024

interface Consumer {
  id: string
  owner: number
  source: Source
  controller: ReadableStreamDefaultController<Uint8Array> | null
  body: ReadableStream<Uint8Array>
  claimed: boolean
  closed: boolean
  idleTimer: NodeJS.Timeout
  joinedAt: number
}

interface Source {
  key: string
  process: FfmpegProcess
  queue: ChunkQueue
  init: Buffer[]
  initDone: boolean
  videoTrackId: number | null
  moof: Buffer | null
  gop: Buffer[]
  gopBytes: number
  gopValid: boolean
  consumers: Set<Consumer>
  prewarmOwner: number | null
  linger: NodeJS.Timeout | null
  exited: boolean
  host: string
  camera: string
  idleSince: number
  keepUntil: number
  startedAt: number
  initAt: number
  videoAt: number
  /** Set when the app closes the connection itself (not a camera or relay failure). */
  stopping: boolean
  /** TV-style decoded pictures (YUV4MPEG) instead of fragmented MP4. */
  raw: boolean
  frameBytes: number
}

function mp4Boxes(buf: Buffer, start: number, end: number): { type: string; start: number; end: number }[] {
  const out: { type: string; start: number; end: number }[] = []
  let o = start
  while (o + 8 <= end) {
    const size = buf.readUInt32BE(o)
    if (size < 8 || o + size > end) break
    out.push({ type: buf.toString('latin1', o + 4, o + 8), start: o, end: o + size })
    o += size
  }
  return out
}

/** Extracts the video track_ID from a moov init box (trak -> mdia/hdlr === 'vide' -> tkhd). */
export function parseVideoTrackId(moov: Buffer): number | null {
  if (moov.length < 8) return null
  for (const trak of mp4Boxes(moov, 8, moov.length)) {
    if (trak.type !== 'trak') continue
    const children = mp4Boxes(moov, trak.start + 8, trak.end)
    const mdia = children.find(b => b.type === 'mdia')
    if (!mdia) continue
    const hdlr = mp4Boxes(moov, mdia.start + 8, mdia.end).find(b => b.type === 'hdlr')
    // FullBox: 8 (header) + 4 (version/flags) + 4 (pre_defined) + 4 (handler_type)
    if (!hdlr || hdlr.start + 20 > hdlr.end) continue
    if (moov.toString('latin1', hdlr.start + 16, hdlr.start + 20) !== 'vide') continue
    const tkhd = children.find(b => b.type === 'tkhd')
    if (!tkhd || tkhd.start + 24 > tkhd.end) continue
    const version = moov[tkhd.start + 8]
    const idOffset = tkhd.start + (version === 1 ? 28 : 20)
    if (idOffset + 4 <= tkhd.end) return moov.readUInt32BE(idOffset)
  }
  return null
}

/** True when the fragment's video track (or first track when videoTrackId is unspecified) starts with a sync (key) frame. */
export function fragmentStartsWithKeyframe(moof: Buffer, videoTrackId?: number | null): boolean {
  const trafs = mp4Boxes(moof, 8, moof.length).filter(b => b.type === 'traf')
  for (const traf of trafs) {
    const children = mp4Boxes(moof, traf.start + 8, traf.end)
    let defaultFlags: number | null = null
    const tfhd = children.find(b => b.type === 'tfhd')
    if (tfhd && tfhd.start + 16 <= tfhd.end) {
      const trackId = moof.readUInt32BE(tfhd.start + 12)
      if (videoTrackId !== undefined && videoTrackId !== null && trackId !== videoTrackId) continue
      const flags = moof.readUInt32BE(tfhd.start + 8) & 0xffffff
      let o = tfhd.start + 16
      if (flags & 0x1) o += 8
      if (flags & 0x2) o += 4
      if (flags & 0x8) o += 4
      if (flags & 0x10) o += 4
      if ((flags & 0x20) && o + 4 <= tfhd.end) defaultFlags = moof.readUInt32BE(o)
    } else if (videoTrackId !== undefined && videoTrackId !== null) {
      continue
    }
    const trun = children.find(b => b.type === 'trun')
    if (!trun || trun.start + 16 > trun.end) return false
    const flags = moof.readUInt32BE(trun.start + 8) & 0xffffff
    const sampleCount = moof.readUInt32BE(trun.start + 12)
    if (sampleCount === 0) return false
    let o = trun.start + 16
    if (flags & 0x1) o += 4
    let sampleFlags: number | null = null
    if (flags & 0x4) {
      if (o + 4 > trun.end) return false
      sampleFlags = moof.readUInt32BE(o)
    } else if (flags & 0x400) {
      let p = o
      if (flags & 0x100) p += 4
      if (flags & 0x200) p += 4
      if (p + 4 > trun.end) return false
      sampleFlags = moof.readUInt32BE(p)
    } else sampleFlags = defaultFlags
    if (sampleFlags === null) return false
    return (sampleFlags & 0x10000) === 0
  }
  return false
}

export class LiveStreamHub {
  private sources = new Map<string, Source>()
  private consumers = new Map<string, Consumer>()

  private sourceKey(stream: Stream, options: LiveOptions): string {
    const rawPart = options.decode ? `|w${options.maxWidth || 1920}|f${options.maxFps || 0}` : ''
    return [stream.address, stream.username, options.audio, options.transcode, !!options.decode].join('|') + rawPart
  }

  private static readonly LIMIT_TTL_MS = 15 * 60 * 1000
  private limits = new Map<string, { limit: number; until: number }>()
  private limitFor(host: string): number {
    const entry = this.limits.get(host)
    if (!entry) return DEFAULT_PER_HOST
    if (entry.until < Date.now()) { this.limits.delete(host); return DEFAULT_PER_HOST }
    return entry.limit
  }

  constructor() {
    onCameraRefused((host, status) => this.refused(host, status))
  }

  /** A camera refused a session: remember the lower limit (with TTL recovery) and release idle connections. */
  private refused(host: string, status: string): void {
    const open = [...this.sources.values()].filter(s => s.host === host && !s.exited).length
    const cur = this.limitFor(host)
    const limit = Math.max(MIN_PER_HOST, Math.min(cur, open - 1))
    if (limit < cur) {
      this.limits.set(host, { limit, until: Date.now() + LiveStreamHub.LIMIT_TTL_MS })
      this.note(`camera refused a session (RTSP ${status}); limit now ${limit}`)
    } else if (this.limits.has(host)) {
      this.limits.set(host, { limit: cur, until: Date.now() + LiveStreamHub.LIMIT_TTL_MS })
    }
    this.trim(host, '', limit)
  }

  /** Stops the oldest idle connections on a host until fewer than `limit` remain (keep-connected last). */
  private trim(host: string, keep: string, limit: number): void {
    const sameHost = (): Source[] => [...this.sources.values()].filter(s => s.host === host && s.key !== keep)
    while (sameHost().length >= limit) {
      const now = Date.now()
      const idle = sameHost().filter(s => !s.consumers.size)
        .sort((a, b) => Number(a.keepUntil > now) - Number(b.keepUntil > now) || a.idleSince - b.idleSince)[0]
      if (!idle) break
      this.stopSource(idle)
    }
  }

  /** Stops idle warm connections that could make a new connection to this camera wait. */
  private makeRoom(stream: Stream, keep: string, camera: string): void {
    // Some cameras refuse or stall a second quality while one is open (HD next to SD
    // fails with "Error opening output files"), so other qualities of this camera close first.
    if (camera) for (const s of [...this.sources.values()]) if (s.key !== keep && s.camera === camera && !s.consumers.size) this.stopSource(s)
    this.trim(hostOf(stream), keep, this.limitFor(hostOf(stream)))
  }

  private events: string[] = []
  private note(line: string): void {
    this.events.push(`${new Date().toISOString().slice(11, 19)} ${line}`)
    if (this.events.length > 12) this.events.shift()
  }
  /** Connection summary for safe reports (counts only, no addresses). */
  summary(): string {
    const now = Date.now()
    for (const [h, e] of this.limits) if (e.until < now) this.limits.delete(h)
    const sources = [...this.sources.values()].filter(s => !s.exited)
    const watched = sources.filter(s => s.consumers.size).length
    const learned = [...this.limits.values()].map(v => v.limit)
    return `Open: ${sources.length} (${watched} watched, ${sources.length - watched} warm) · sessions per system: ${learned.length ? `${Math.min(...learned)} (learned)` : `${DEFAULT_PER_HOST} (default)`}`
      + (this.events.length ? '\n' + this.events.join('\n') : '')
  }

  /** Whether a connection for this stream is already open (used to start on a warm stream). */
  isOpen(stream: Stream, options: LiveOptions): boolean {
    const source = this.sources.get(this.sourceKey(stream, options))
    return !!source && !source.exited && source.initDone
  }

  /** Main-process timing of a viewer's connection, for diagnostics. */
  timing(id: string): string {
    const consumer = this.consumers.get(id)
    if (!consumer) return ''
    const s = consumer.source, joined = consumer.joinedAt - s.startedAt
    if (joined > 500) return `warm connection (open for ${Math.round(joined / 1000)} s)`
    return `new connection: stream ready ${s.initAt ? s.initAt - s.startedAt : '?'} ms, first video ${s.videoAt ? s.videoAt - s.startedAt : '?'} ms`
  }

  /** Set by the IPC layer: true while a DVR recorder or a background HD check holds this camera. */
  cameraBusy: (camera: string) => boolean = () => false
  /** Called whenever a viewer opens a camera (the background HD check steps aside). */
  onCameraWanted: (camera: string) => void = () => {}

  /** True when someone is watching any stream of this camera. */
  watched(camera: string): boolean {
    return [...this.sources.values()].some(s => s.camera === camera && !s.exited && s.consumers.size > 0)
  }

  /**
   * Closes every connection to a camera that is idle or watched only by `owner` (the page
   * switching to DVR) and resolves once those FFmpeg processes have exited (at most 2 s).
   */
  releaseCamera(camera: string, owner: number): Promise<void> {
    const exits: Promise<void>[] = []
    for (const source of [...this.sources.values()]) {
      if (source.camera !== camera || [...source.consumers].some(c => c.owner !== owner)) continue
      for (const consumer of [...source.consumers]) this.end(consumer)
      exits.push(new Promise(resolve => source.process.onExit(() => resolve())))
      this.stopSource(source)
    }
    if (!exits.length) return Promise.resolve()
    return Promise.race([Promise.all(exits).then(() => {}), new Promise<void>(resolve => setTimeout(resolve, 2000))])
  }

  /** Releases idle warm connections to a camera's host, e.g. before the DVR recorder connects. */
  freeFor(stream: Stream): void {
    const host = hostOf(stream)
    for (const s of [...this.sources.values()]) if (s.host === host && !s.consumers.size) this.stopSource(s)
  }

  private spawn(stream: Stream, options: LiveOptions, key: string, camera: string): Source {
    this.makeRoom(stream, key, camera)
    let args: string[]
    if (options.decode) {
      // TV-style playback (what VLC does): FFmpeg decodes the camera video itself, which works
      // for streams Chromium's player cannot start (no keyframes, unusual formats). Pictures go
      // to the window as raw YUV frames (YUV4MPEG). Grid tiles scale down & cap FPS to save CPU/RAM.
      const maxW = options.maxWidth && options.maxWidth > 0 ? Math.round(options.maxWidth) : 1920
      // Cap raw YUV compatibility fallback at 24 fps by default to avoid 90+ MB/s IPC churn on 4K/60 cameras.
      const maxFps = options.maxFps && options.maxFps > 0 ? Math.round(options.maxFps) : 24
      // Clamp both width and height (e.g. portrait doorbells) so raw frames stay well under MAX_CONSUMER_BACKLOG.
      const scaleFilter = `scale='min(${maxW},iw)':'min(${maxW},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear`
      const vf = `fps=${maxFps},${scaleFilter}`
      args = [...rtspInput(stream, { lowLatency: options.lowLatency, deepProbe: options.deepProbe, hardware: options.hardware, realtime: true }), '-map', '0:v:0', '-an',
        '-vf', vf, '-pix_fmt', 'yuv420p', '-fps_mode', 'cfr', '-f', 'yuv4mpegpipe', 'pipe:1']
    } else {
      args = [...rtspInput(stream, { lowLatency: options.lowLatency, deepProbe: options.deepProbe, hardware: options.transcode && options.hardware, realtime: true }), '-map', '0:v:0']
      if (options.transcode) args.push(...videoEncoderArgs('live'))
      else args.push('-c:v', 'copy')
      if (options.audio) args.push('-map', '0:a:0?', '-c:a', 'aac', '-b:a', '96k')
      else args.push('-an')
      args.push('-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '100000', '-flush_packets', '1', 'pipe:1')
    }
    const source: Source = {
      key, process: new FfmpegProcess(args, { stdout: true }), queue: new ChunkQueue(), init: [], initDone: false, videoTrackId: null, moof: null,
      gop: [], gopBytes: 0, gopValid: false, consumers: new Set(), prewarmOwner: null, linger: null, exited: false,
      host: hostOf(stream), camera, idleSince: Date.now(), keepUntil: 0, startedAt: Date.now(), initAt: 0, videoAt: 0, stopping: false,
      raw: !!options.decode, frameBytes: 0
    }
    source.process.child.stdout!.on('data', (chunk: Buffer) => (source.raw ? this.ingestRaw(source, chunk) : this.ingest(source, chunk)))
    const relayed = usesRelay(stream)
    source.process.onExit(() => {
      source.exited = true
      const error = source.process.lastError() || 'camera connection ended'
      // A relayed connection that failed by itself before producing video falls back to a
      // direct connection. Connections the app closed on purpose say nothing about the relay.
      // Stream-format errors (FFmpeg could not identify the video) are not relay problems; the
      // next connection to this stream probes longer instead.
      const formatError = !source.initDone && !source.stopping && isFormatError(error)
      if (formatError) markLongProbe(stream)
      if (relayed && !source.initDone && !source.stopping && !formatError) markDirect(hostOf(stream), `no video through relay (${error})`)
      for (const consumer of source.consumers) this.remember(consumer.id, error)
      if (this.sources.get(key) === source) this.sources.delete(key)
      if (source.linger) clearTimeout(source.linger)
      for (const consumer of [...source.consumers]) this.end(consumer)
    })
    this.sources.set(key, source)
    return source
  }

  /** Splits FFmpeg output into top-level boxes; caches init and the current GOP; fans out. */
  private ingest(source: Source, chunk: Buffer): void {
    const q = source.queue
    q.push(chunk)
    while (q.length >= 8) {
      const size = q.peekUInt32BE()
      if (size < 8) { source.process.kill(); return }
      if (q.length < size) break
      const box = q.take(size)
      const type = box.toString('latin1', 4, 8)
      if (!source.initDone && (type === 'ftyp' || type === 'moov')) {
        source.init.push(box)
        if (type === 'moov') {
          source.videoTrackId = parseVideoTrackId(box)
          source.initDone = true
          source.initAt = Date.now()
        }
        this.broadcast(source, box)
      } else if (type === 'moof') {
        source.moof = box
      } else if (type === 'mdat' && source.moof) {
        const fragment = Buffer.concat([source.moof, box])
        if (!source.videoAt) source.videoAt = Date.now()
        const isKey = fragmentStartsWithKeyframe(source.moof, source.videoTrackId)
        if (isKey) { source.gop = []; source.gopBytes = 0; source.gopValid = true }
        source.moof = null
        if (source.gopValid) {
          if (source.gopBytes + fragment.length <= MAX_GOP_BYTES) { source.gop.push(fragment); source.gopBytes += fragment.length }
          else { source.gop = []; source.gopBytes = 0; source.gopValid = false }
        }
        this.broadcast(source, fragment)
      } else this.broadcast(source, box)
    }
  }

  /**
   * YUV4MPEG: a header line ("YUV4MPEG2 W.. H.. ..."), then "FRAME\n" + width*height*1.5 bytes
   * per picture. The header and the latest picture are cached so new viewers see it at once.
   */
  private ingestRaw(source: Source, chunk: Buffer): void {
    const q = source.queue
    q.push(chunk)
    if (!source.initDone) {
      const end = q.indexOfNewline(256)
      if (end < 0) { if (q.length > 256) source.process.kill(); return }
      const headerBuf = q.take(end + 1)
      const header = headerBuf.toString('latin1', 0, end)
      const w = Number(/ W(\d+)/.exec(header)?.[1]), h = Number(/ H(\d+)/.exec(header)?.[1])
      if (!w || !h) { source.process.kill(); return }
      source.frameBytes = w * h + 2 * (Math.ceil(w / 2) * Math.ceil(h / 2))
      source.init = [headerBuf]
      source.initDone = true; source.initAt = Date.now()
      this.broadcast(source, headerBuf)
    }
    while (true) {
      const lineEnd = q.indexOfNewline(256)
      if (lineEnd < 0) { if (q.length > 256) source.process.kill(); break }
      const frameLen = lineEnd + 1 + source.frameBytes
      if (q.length < frameLen) break
      const frame = q.take(frameLen)
      if (!source.videoAt) source.videoAt = Date.now()
      source.gop = [frame]; source.gopBytes = frame.length
      this.broadcast(source, frame)
    }
  }

  private broadcast(source: Source, data: Buffer): void {
    for (const consumer of source.consumers) {
      if (consumer.claimed) this.push(consumer, data)
    }
  }

  private push(consumer: Consumer, data: Buffer, initial = false): void {
    const controller = consumer.controller
    if (!controller || consumer.closed) return
    // Raw pictures: a viewer that falls behind skips pictures instead (always shows the latest).
    // Cap the skip threshold below MAX_CONSUMER_BACKLOG so large portrait frames skip instead of disconnecting.
    const rawSkipLimit = Math.min(2 * consumer.source.frameBytes, Math.floor(MAX_CONSUMER_BACKLOG / 2))
    if (!initial && consumer.source.raw && consumer.source.initDone && data !== consumer.source.init[0] && (controller.desiredSize ?? 0) < -rawSkipLimit) return
    // A viewer that cannot keep up is disconnected rather than slowing the shared camera feed.
    if (!initial && (controller.desiredSize ?? 0) < -MAX_CONSUMER_BACKLOG) { this.close(consumer.id); return }
    try { controller.enqueue(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)) } catch { this.close(consumer.id) }
  }

  open(stream: Stream, options: LiveOptions, owner: number, camera = ''): string {
    if (camera) this.onCameraWanted(camera)
    const key = this.sourceKey(stream, options)
    let source = this.sources.get(key)
    if (!source || source.exited) source = this.spawn(stream, options, key, camera)
    source.prewarmOwner = null
    if (source.linger) { clearTimeout(source.linger); source.linger = null }
    const id = randomUUID()
    const consumer: Consumer = {
      id, owner, source, controller: null, claimed: false, closed: false, joinedAt: Date.now(),
      body: null as unknown as ReadableStream<Uint8Array>,
      // A stream nobody consumes is released so cameras are never held open needlessly.
      idleTimer: setTimeout(() => { if (!this.consumers.get(id)?.claimed) this.close(id) }, 20000)
    }
    consumer.body = new ReadableStream<Uint8Array>({
      start: controller => {
        consumer.controller = controller
      },
      cancel: () => { this.close(id) }
    }, new ByteLengthQueuingStrategy({ highWaterMark: 4 * 1024 * 1024 }))
    source.consumers.add(consumer)
    this.consumers.set(id, consumer)
    return id
  }

  /**
   * Starts (or keeps) a warm connection without a viewer, e.g. when hovering "Next camera".
   * keep: the "keep connected" camera; it is released last when room is needed.
   */
  prewarm(stream: Stream, options: LiveOptions, owner: number, camera = '', keep = false): void {
    const key = this.sourceKey(stream, options)
    const existing = this.sources.get(key)
    const host = hostOf(stream)
    if (existing && !existing.exited) {
      if (!existing.consumers.size) existing.prewarmOwner = owner
      if (keep) existing.keepUntil = Date.now() + KEEP_MS
      if (!existing.consumers.size && existing.linger) {
        clearTimeout(existing.linger)
        const delay = Math.max(keep ? KEEP_MS : LINGER_MS, existing.keepUntil - Date.now())
        existing.linger = setTimeout(() => { existing.linger = null; if (!existing.consumers.size) this.stopSource(existing) }, delay)
      }
      return
    }
    // Speculative prewarming only uses a free session; it never closes another connection
    // (the keep-connected camera may replace an idle one), and never opens a second quality
    // of a camera that is already connected.
    if (camera && (this.cameraBusy(camera) || [...this.sources.values()].some(s => s.camera === camera && !s.exited))) return
    const open = [...this.sources.values()].filter(s => s.host === host && !s.exited)
    if (open.length >= this.limitFor(host) && (!keep || !open.some(s => !s.consumers.size))) return
    const id = this.open(stream, options, owner, camera)
    const src = this.consumers.get(id)!.source
    src.prewarmOwner = owner
    if (keep) src.keepUntil = Date.now() + KEEP_MS
    this.close(id)
  }

  /** Returns the stream body once; later requests for the same id are refused. */
  claim(id: string): ReadableStream<Uint8Array> | null {
    const consumer = this.consumers.get(id)
    if (!consumer || consumer.claimed) return null
    consumer.claimed = true
    clearTimeout(consumer.idleTimer)
    // Flush cached init + latest keyframe group on claim so large GOPs never trigger backlog disconnect before fetch().
    const source = consumer.source
    if (source.initDone) {
      for (const box of source.init) this.push(consumer, box, true)
      for (const fragment of source.gop) this.push(consumer, fragment, true)
    } else {
      for (const box of source.init) this.push(consumer, box, true)
    }
    return consumer.body
  }

  private errors = new Map<string, string>()
  private remember(id: string, error: string): void {
    this.errors.set(id, error)
    if (this.errors.size > 64) this.errors.delete(this.errors.keys().next().value!)
  }
  lastError(id: string): string { return this.consumers.get(id)?.source.process.lastError() || this.errors.get(id) || '' }

  private end(consumer: Consumer): void {
    if (consumer.closed) return
    consumer.closed = true
    clearTimeout(consumer.idleTimer)
    this.consumers.delete(consumer.id)
    consumer.source.consumers.delete(consumer)
    try { consumer.controller?.close() } catch { /* already closed */ }
  }

  /** Detaches one viewer; the camera connection lingers briefly for fast switching. */
  close(id: string, linger = true): void {
    const consumer = this.consumers.get(id)
    if (!consumer) return
    this.end(consumer)
    const source = consumer.source
    if (source.consumers.size || source.exited) return
    if (!linger) { this.stopSource(source); return }
    source.idleSince = Date.now()
    const wait = Math.max(LINGER_MS, source.keepUntil - Date.now())
    if (!source.linger) source.linger = setTimeout(() => { source.linger = null; if (!source.consumers.size) this.stopSource(source) }, wait)
  }

  private stopSource(source: Source): void {
    if (source.linger) { clearTimeout(source.linger); source.linger = null }
    if (this.sources.get(source.key) === source) this.sources.delete(source.key)
    source.stopping = true
    source.process.kill()
  }

  /** Security release (lock, sign-out, window gone): no lingering connections. */
  closeOwner(owner: number): void {
    for (const consumer of [...this.consumers.values()]) if (consumer.owner === owner) this.close(consumer.id, false)
    for (const source of [...this.sources.values()]) if (!source.consumers.size && source.prewarmOwner === owner) this.stopSource(source)
  }

  closeAll(): void {
    for (const consumer of [...this.consumers.values()]) this.end(consumer)
    for (const source of [...this.sources.values()]) this.stopSource(source)
  }

  /** Stops idle warm connections (e.g. when the view is suspended). */
  dropIdle(): void {
    for (const source of [...this.sources.values()]) if (!source.consumers.size) this.stopSource(source)
  }

  count(): number { return this.sources.size }
}
