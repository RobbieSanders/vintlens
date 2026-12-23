// Port of TimeShiftRecorder + LiveFrameSource. One FFmpeg process per camera connection:
// an optional rolling HLS (fMP4) buffer for local DVR / event clips, and an optional
// newest-frame-only 320x180 RGB output for live local detection.
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { TimeShiftPlaylist } from '../core/timeShiftPlaylist'
import type { Stream } from '../core/provider'
import { FfmpegProcess, hostOf, isFormatError, markDirect, markLongProbe, rtspInput, usesRelay, videoEncoderArgs } from './ffmpeg'

export const MIN_FREE = 256 * 1024 * 1024
export const FRAME_WIDTH = 640
export const FRAME_HEIGHT = 360
const FRAME_BYTES = FRAME_WIDTH * FRAME_HEIGHT * 3

export interface LiveFrame { pixels: Uint8Array; receivedAt: number; wallTime: number; sequence: number }

export function freeBytes(dir: string): number {
  try { const s = statfsSync(dir); return Number(s.bavail) * Number(s.bsize) } catch { return Number.MAX_SAFE_INTEGER }
}

export function deleteTree(dir: string): void {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

/** Newest-frame-only consumer (LiveFrameSource equivalent). */
export class LiveFrames {
  private latest: LiveFrame | null = null
  private readonly frameBuf = new Uint8Array(FRAME_BYTES)
  private offset = 0
  private sampledAt = 0
  private interval: number
  lastFrameAt = 0
  received = 0
  sampled = 0
  replaced = 0
  throttled = 0
  failed = false
  failure = ''

  constructor(intervalMs: number) { this.interval = Math.max(250, intervalMs) }

  push(chunk: Buffer): void {
    let pos = 0
    while (pos < chunk.length) {
      const need = FRAME_BYTES - this.offset
      const take = Math.min(need, chunk.length - pos)
      this.frameBuf.set(chunk.subarray(pos, pos + take), this.offset)
      this.offset += take
      pos += take
      if (this.offset === FRAME_BYTES) {
        this.offset = 0
        this.onFrame(this.frameBuf)
      }
    }
  }

  private onFrame(frame: Uint8Array): void {
    const now = performance.now()
    this.received++
    this.lastFrameAt = now
    if (this.sampledAt !== 0 && now - this.sampledAt < this.interval) { this.throttled++; return }
    this.sampledAt = now
    const sequence = ++this.sampled
    if (this.latest) this.replaced++
    this.latest = { pixels: new Uint8Array(frame), receivedAt: now, wallTime: Date.now(), sequence }
  }

  take(): LiveFrame | null { const f = this.latest; this.latest = null; return f }
  intervalMs(value?: number): number {
    if (value !== undefined) this.interval = Math.max(250, Math.min(2000, value))
    return this.interval
  }
}

export interface RecorderOptions {
  minutes: number
  motion: boolean
  live: boolean
  record: boolean
  sampleInterval: number
  transcode: boolean
  cacheRoot: string
  motionClipSeconds?: number
}

export class TimeShiftRecorder {
  readonly id = randomUUID()
  readonly dir: string
  private readonly index: string
  private readonly playbackIndex: string
  private readonly maxSegments: number
  private readonly retentionMs: number
  private readonly maxBytes: number
  private readonly liveMode: boolean
  private readonly recordEnabled: boolean
  private readonly process: FfmpegProcess
  private readonly frames: LiveFrames | null
  private failed = false
  private closed = false
  private readonly createdAt = performance.now()
  private lastProgress = this.createdAt
  private lastSequence = -1
  private available = 0
  private bytes = 0
  private windowStartTime = 0
  private manifestSegments = 0
  private fileSegments = 0
  private completed = 0
  private status = 'Waiting for first completed segment'
  private healthNote = 'Waiting for first segment'
  private readonly segmentTimes = new Map<number, number>()
  private readonly evictedAt = new Map<number, number>()
  private published = ''
  private latest: string | null = null
  private activeExports = 0
  private processExited = false
  private dirCleanupScheduled = false

  constructor(stream: Stream, options: RecorderOptions) {
    this.liveMode = options.live
    this.recordEnabled = options.record
    const retention = [10, 15, 30, 60].includes(options.minutes) ? options.minutes : 5
    const clipSec = options.motionClipSeconds && [10, 20, 30].includes(options.motionClipSeconds) ? options.motionClipSeconds : 10
    // Budget enough segments for 1 s GOP cameras as well as 2 s GOP cameras.
    const motionSegs = clipSec + 16
    const motionRetentionMs = (clipSec + 14) * 1000
    const motionMaxMb = clipSec === 30 ? 64 : clipSec === 20 ? 48 : 32
    this.maxSegments = options.motion ? motionSegs : retention * 30
    this.retentionMs = options.motion ? motionRetentionMs : retention * 60000
    this.maxBytes = (options.motion ? motionMaxMb : Math.max(128, retention * 25)) * 1024 * 1024
    const parent = join(options.cacheRoot, options.motion ? 'motion-buffer' : 'timeshift')
    mkdirSync(parent, { recursive: true })
    if (this.recordEnabled && freeBytes(parent) < MIN_FREE + 32 * 1024 * 1024) throw new Error('Not enough free storage')
    this.dir = join(parent, this.id)
    mkdirSync(this.dir)
    this.index = join(this.dir, 'buffer.m3u8')
    this.playbackIndex = join(this.dir, 'playback.m3u8')
    let relayed = false
    try {
      relayed = usesRelay(stream)
      const args = rtspInput(stream, { lowLatency: this.liveMode, hardware: this.liveMode || (this.recordEnabled && options.transcode), realtime: true })
      if (this.recordEnabled) {
        args.push('-map', '0:v:0')
        if (options.transcode) args.push(...videoEncoderArgs('record'))
        else args.push('-c:v', 'copy')
        // Relative names with cwd = private buffer dir: FFmpeg writes init.mp4 relative to cwd.
        // 2 s segments start DVR quickly; delete_threshold 8 keeps rotated tail segments readable by hls.js.
        args.push('-an', '-f', 'hls', '-hls_time', '2', '-hls_list_size', String(this.maxSegments),
          '-hls_flags', 'delete_segments+independent_segments+temp_file', '-hls_delete_threshold', '8',
          '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4',
          '-hls_segment_filename', 'segment-%08d.m4s', 'buffer.m3u8')
      }
      if (this.liveMode) {
        // Adaptive AI feed FPS (2-3 fps matching sampleInterval instead of hardcoded 5 fps) saves ~50% raw RGB pipe bandwidth.
        const liveFps = Math.max(2, Math.min(3, Math.ceil(1000 / Math.max(333, options.sampleInterval))))
        // Preserve aspect ratio with black letterbox/pillarbox so portrait doorbells & 4:3 cameras aren't stretched;
        // detectContentBounds() in AI preprocessing crops the bars automatically.
        args.push('-map', '0:v:0', '-an', '-vf', `fps=${liveFps},scale=${FRAME_WIDTH}:${FRAME_HEIGHT}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${FRAME_WIDTH}:${FRAME_HEIGHT}:(ow-iw)/2:(oh-ih)/2`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1')
      }
      if (!this.recordEnabled && !this.liveMode) throw new Error('Recorder has no output')
      this.process = new FfmpegProcess(args, { stdout: this.liveMode, cwd: this.dir })
    } catch (e) {
      deleteTree(this.dir)
      throw e
    }
    this.frames = this.liveMode ? new LiveFrames(options.sampleInterval) : null
    if (this.frames) this.process.child.stdout?.on('data', (chunk: Buffer) => { if (!this.closed) this.frames!.push(chunk) })
    this.process.onExit(() => {
      this.failed = true
      this.processExited = true
      this.maybeCleanupDir()
      // A relayed connection that never delivered footage or frames falls back to direct.
      const error = this.process.lastError() || 'connection ended'
      const nothing = !this.closed && this.completed === 0 && !(this.frames?.received)
      if (nothing && isFormatError(error)) markLongProbe(stream)
      else if (relayed && nothing) markDirect(hostOf(stream), `no footage through relay (${error})`)
    })
  }

  liveFrames(): LiveFrames | null { return this.frames }
  recordingEnabled(): boolean { return this.recordEnabled }
  playlist(): string { return this.playbackIndex }
  manifestText(): string { return this.published }
  latestSegment(): string | null { return this.latest }
  ready(): boolean { return !this.closed && this.available >= 6000 }
  windowStart(): number { return this.windowStartTime }
  availableMs(): number { return this.available }
  completedSegments(): number { return this.completed }
  segmentFileCount(): number { return this.fileSegments }
  bufferBytes(): number { return this.bytes }
  recordingStatus(): string { return this.status }
  megabytes(): number { return Math.ceil(this.bytes / 1048576) }
  failureReason(): string {
    if (this.failed && !this.closed) {
      const detail = this.process.lastError()
      return detail ? `Camera connection ended (${detail})` : this.healthNote
    }
    return this.healthNote
  }
  report(): string {
    return `Recorder: ${Math.floor(this.available / 1000)}s · Segments: ${this.manifestSegments}/${this.maxSegments} · Files: ${this.fileSegments} · Storage: ${this.megabytes()} MB / ${this.maxBytes / 1048576} MB · Elapsed: ${Math.floor((performance.now() - this.createdAt) / 1000)}s · ${this.healthNote}`
  }

  liveHealthy(): boolean {
    if (this.closed || this.failed || !this.frames) { this.healthNote = 'Live stream stopped'; return false }
    if (this.frames.failed) { this.healthNote = this.frames.failure; return false }
    const last = this.frames.lastFrameAt
    if (performance.now() - (last === 0 ? this.createdAt : last) > 12000) { this.healthNote = 'No fresh live frames for 12 seconds'; return false }
    return true
  }

  healthy(): boolean {
    if (this.closed || this.failed || !this.recordEnabled) { this.healthNote = 'Recorder stopped'; return false }
    let names: string[]
    try { names = readdirSync(this.dir) } catch { this.healthNote = 'Buffer directory unavailable'; return false }
    let total = 0, count = 0
    const sizes = new Map<string, number>()
    for (const name of names) {
      try { const size = statSync(join(this.dir, name)).size; sizes.set(name, size); total += size } catch { /* raced with deletion */ }
      if (name.endsWith('.m4s')) count++
    }
    this.bytes = total; this.fileSegments = count
    if (this.bytes > this.maxBytes + 64 * 1024 * 1024) { this.healthNote = 'Local DVR storage safety limit reached'; return false }
    if (freeBytes(this.dir) < MIN_FREE) { this.healthNote = 'Low free storage'; return false }
    this.status = this.completed > 0 ? 'Completed footage available' : count > 0 ? 'Segment files present; waiting for completed manifest' : 'Waiting for first recorded segment'
    const indexSize = sizes.get('buffer.m3u8') ?? 0
    const maxIndexBytes = Math.max(65536, this.maxSegments * 96 + 4096)
    if (indexSize > 0 && indexSize <= maxIndexBytes) {
      try {
        let view = TimeShiftPlaylist.parse(readFileSync(this.index, 'utf8'), this.maxSegments)
        view = view.retainSuffix(this.retentionMs, this.maxBytes - 16 * 1024 * 1024, name => sizes.get(name) ?? 0)
        this.manifestSegments = view.segments.length
        if (!view.segments.length) this.status = 'No usable completed entries in recorder manifest'
        if (view.segments.length && view.lastSequence >= this.lastSequence) {
          const complete = view.segments.every(s => (sizes.get(s.name) ?? 0) > 0) && (!view.initSegment || (sizes.get(view.initSegment) ?? 0) > 0)
          let first = this.segmentTimes.get(view.firstSequence) ?? 0
          if (first <= 0) {
            const lastName = view.segments[view.segments.length - 1].name
            let end = 0
            try { end = statSync(join(this.dir, lastName)).mtimeMs } catch { end = 0 }
            first = Math.max(1, (end > 0 ? end : Date.now()) - view.durationMs)
            for (let i = 0; i < view.segments.length; i++) {
              const known = this.segmentTimes.get(view.segments[i].sequence)
              if (known !== undefined) { first = known; for (let j = 0; j < i; j++) first -= view.segments[j].durationMs; break }
            }
          }
          const manifest = view.manifest(Math.round(first))
          if (!complete) this.status = 'Manifest references incomplete or missing footage'
          if (complete && manifest !== this.published) {
            this.published = manifest
            // Best-effort disk copy for tools/fallback; live hls.js reads manifestText() from memory
            // so Windows file locks during rename never stall DVR playback.
            try {
              const temp = join(this.dir, 'playback.tmp')
              writeFileSync(temp, manifest)
              renameSync(temp, this.playbackIndex)
            } catch { /* served from memory */ }
            this.available = view.durationMs
            this.completed = view.segments.length
            this.status = 'Completed footage available'
            this.windowStartTime = Math.round(first)
            this.latest = join(this.dir, view.segments[view.segments.length - 1].name)
            let timestamp = first
            for (const s of view.segments) { this.segmentTimes.set(s.sequence, timestamp); timestamp += s.durationMs }
            for (const seq of [...this.segmentTimes.keys()]) if (seq < view.firstSequence) this.segmentTimes.delete(seq)
            // Keep rotated tail segments for 15 s AFTER eviction (matching -hls_delete_threshold 8)
            // so hls.js never gets 404s near the rewind edge on long buffers.
            const nowMs = Date.now()
            for (const name of names) {
              const seq = TimeShiftPlaylist.sequenceOf(name)
              if (seq >= 0 && seq < view.firstSequence) {
                const since = this.evictedAt.get(seq)
                if (since === undefined) {
                  this.evictedAt.set(seq, nowMs)
                } else if (nowMs - since > 15000 && seq < view.firstSequence - 8) {
                  this.evictedAt.delete(seq)
                  try { rmSync(join(this.dir, name), { force: true }) } catch { /* ignore */ }
                }
              }
            }
            for (const seq of [...this.evictedAt.keys()]) if (seq >= view.firstSequence) this.evictedAt.delete(seq)
            if (view.lastSequence > this.lastSequence) { this.lastSequence = view.lastSequence; this.lastProgress = performance.now(); this.healthNote = 'Recording' }
          }
        }
      } catch {
        this.status = 'Recorder manifest read/publish failed'
      }
    }
    if (performance.now() - this.lastProgress >= 45000) { this.healthNote = 'No completed segment for 45 seconds'; return false }
    return true
  }

  /** Saves the newest `maxMs` of buffered footage as an MP4 (stream copy, no re-encode). */
  async exportClip(maxMs: number, destination: string): Promise<void> {
    if (this.closed) throw new Error('Recorder stopped')
    this.activeExports++
    try {
      const raw = this.published || readFileSync(this.playbackIndex, 'utf8')
      const view = TimeShiftPlaylist.parse(raw, this.maxSegments)
      let total = 0, first = view.segments.length
      for (let i = view.segments.length - 1; i >= 0; i--) {
        if (total > 0 && total + view.segments[i].durationMs > maxMs) break
        total += view.segments[i].durationMs; first = i
      }
      const segments = view.segments.slice(first)
      if (!segments.length) throw new Error('No recorded footage yet')
      const stageDir = join(this.dir, `export-${randomUUID()}`)
      mkdirSync(stageDir, { recursive: true })
      const tmpDest = `${destination}.tmp.mp4`
      try {
        // Pin init + segments via hard-links so rolling deletion cannot delete them mid-export.
        let cwd = stageDir
        try {
          if (view.initSegment) linkSync(join(this.dir, view.initSegment), join(stageDir, view.initSegment))
          for (const s of segments) linkSync(join(this.dir, s.name), join(stageDir, s.name))
        } catch {
          cwd = this.dir
        }
        const name = cwd === stageDir ? 'export.m3u8' : `export-${randomUUID()}.m3u8`
        const playlistPath = join(cwd, name)
        const target = Math.max(1, ...segments.map(s => Math.ceil(s.durationMs / 1000)))
        writeFileSync(playlistPath, `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:${target}\n#EXT-X-MEDIA-SEQUENCE:${segments[0].sequence}\n#EXT-X-PLAYLIST-TYPE:VOD\n`
          + (view.initSegment ? `#EXT-X-MAP:URI="${view.initSegment}"\n` : '') + segments.map(s => `#EXTINF:${(s.durationMs / 1000).toFixed(3)},\n${s.name}\n`).join('') + '#EXT-X-ENDLIST\n')
        try {
          const proc = new FfmpegProcess(['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', name, '-c', 'copy', '-movflags', '+faststart', '-y', tmpDest], { cwd })
          const code = await new Promise<number | null>(resolve => {
            const timer = setTimeout(() => proc.kill(), 120000)
            proc.onExit(c => { clearTimeout(timer); resolve(c) })
          })
          if (code !== 0 || !existsSync(tmpDest)) throw new Error('Clip export failed')
          renameSync(tmpDest, destination)
        } finally {
          if (cwd === this.dir) { try { rmSync(playlistPath, { force: true }) } catch { /* ignore */ } }
        }
      } catch (e) {
        try { rmSync(tmpDest, { force: true }) } catch { /* ignore */ }
        throw e
      } finally {
        deleteTree(stageDir)
      }
    } finally {
      this.activeExports--
      this.maybeCleanupDir()
    }
  }

  /** Files the renderer may request from this recorder's private directory. */
  static servable(name: string): boolean {
    return name === 'playback.m3u8' || name === 'init.mp4' || /^segment-[0-9]{1,12}\.m4s$/.test(name)
  }

  private maybeCleanupDir(): void {
    if (!this.closed || !this.processExited || this.activeExports > 0 || this.dirCleanupScheduled) return
    this.dirCleanupScheduled = true
    void rm(this.dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }).catch(() => {})
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.process.kill()
    this.maybeCleanupDir()
  }

  static clearStale(cacheRoot: string): void {
    deleteTree(join(cacheRoot, 'timeshift'))
    deleteTree(join(cacheRoot, 'motion-buffer'))
    deleteTree(join(cacheRoot, 'popup-clips'))
    deleteTree(join(cacheRoot, 'event-clips'))
    if (!existsSync(cacheRoot)) mkdirSync(cacheRoot, { recursive: true })
  }
}
