// Plays FFmpeg's fragmented MP4 stream through Media Source Extensions with live-edge
// latency control. Codecs are read from the init segment (avcC / hvcC / mp4a).

interface BoxView { type: string; start: number; end: number; header: number }

function readBoxes(data: Uint8Array, start: number, end: number): BoxView[] {
  const boxes: BoxView[] = []
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let offset = start
  while (offset + 8 <= end) {
    let size = view.getUint32(offset)
    const type = String.fromCharCode(data[offset + 4], data[offset + 5], data[offset + 6], data[offset + 7])
    let header = 8
    if (size === 1) {
      if (offset + 16 > end) break
      size = Number(view.getBigUint64(offset + 8))
      header = 16
    } else if (size === 0) size = end - offset
    if (size < header || offset + size > end) break
    boxes.push({ type, start: offset, end: offset + size, header })
    offset += size
  }
  return boxes
}

const child = (data: Uint8Array, box: BoxView, type: string, skip = 0): BoxView | undefined =>
  readBoxes(data, box.start + box.header + skip, box.end).find(b => b.type === type)

const hex = (n: number): string => n.toString(16).padStart(2, '0')

function hevcCodec(type: string, c: Uint8Array): string {
  const space = (c[1] >> 6) & 3, tier = (c[1] >> 5) & 1, profile = c[1] & 31
  let compat = ((c[2] << 24) | (c[3] << 16) | (c[4] << 8) | c[5]) >>> 0
  let reversed = 0
  for (let i = 0; i < 32; i++) { reversed = (reversed << 1) | (compat & 1); compat >>>= 1 }
  const constraints = Array.from(c.subarray(6, 12))
  while (constraints.length && constraints[constraints.length - 1] === 0) constraints.pop()
  const parts = [type, `${['', 'A', 'B', 'C'][space]}${profile}`, (reversed >>> 0).toString(16), `${tier ? 'H' : 'L'}${c[12]}`, ...constraints.map(b => b.toString(16))]
  return parts.join('.')
}

/** Returns MSE codec strings for each track in the init segment, or null when unrecognized. */
export function codecsFromInit(data: Uint8Array): string[] | null {
  const moov = readBoxes(data, 0, data.length).find(b => b.type === 'moov')
  if (!moov) return null
  const codecs: string[] = []
  for (const trak of readBoxes(data, moov.start + moov.header, moov.end).filter(b => b.type === 'trak')) {
    const mdia = child(data, trak, 'mdia'), minf = mdia && child(data, mdia, 'minf'), stbl = minf && child(data, minf, 'stbl')
    const stsd = stbl && child(data, stbl, 'stsd')
    if (!stsd) continue
    const entry = readBoxes(data, stsd.start + stsd.header + 8, stsd.end)[0]
    if (!entry) continue
    if (entry.type === 'avc1' || entry.type === 'avc3') {
      const avcC = readBoxes(data, entry.start + 8 + 78, entry.end).find(b => b.type === 'avcC')
      if (!avcC || avcC.end - (avcC.start + avcC.header) < 4) return null
      const c = data.subarray(avcC.start + avcC.header, avcC.end)
      codecs.push(`${entry.type}.${hex(c[1])}${hex(c[2])}${hex(c[3])}`)
    } else if (entry.type === 'hvc1' || entry.type === 'hev1') {
      const hvcC = readBoxes(data, entry.start + 8 + 78, entry.end).find(b => b.type === 'hvcC')
      if (!hvcC || hvcC.end - (hvcC.start + hvcC.header) < 13) return null
      codecs.push(hevcCodec(entry.type, data.subarray(hvcC.start + hvcC.header, hvcC.end)))
    } else if (entry.type === 'mp4a') codecs.push('mp4a.40.2')
    else if (entry.type === 'Opus') codecs.push('opus')
    else return null
  }
  return codecs.length ? codecs : null
}

export interface MsePlayerEvents {
  unsupported(mime: string): void
  failed(reason: string): void
  ended(): void
  ready(codecs: string[]): void
}

export class MsePlayer {
  private abort = new AbortController()
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private source: MediaSource | null = null
  private buffer: SourceBuffer | null = null
  private queue: Uint8Array[] = []
  private timer: number | null = null
  private stopped = false
  private started = false
  private appended = 0
  private objectUrl = ''
  codecs: string[] = []

  constructor(private readonly video: HTMLVideoElement, private readonly url: string, private readonly events: MsePlayerEvents, private readonly maxLatency = 1.5) {}

  start(): void { void this.run() }

  frames(): number {
    try { return this.video.getVideoPlaybackQuality().totalVideoFrames } catch { return -1 }
  }

  hasAudio(): boolean { return this.codecs.some(c => c.startsWith('mp4a') || c === 'opus') }

  receivedBytes(): number { return this.appended }

  /** One-line player state for diagnostics (no video content). */
  info(): string {
    const v = this.video, ranges: string[] = []
    try { for (let i = 0; i < v.buffered.length; i++) ranges.push(`${v.buffered.start(i).toFixed(1)}-${v.buffered.end(i).toFixed(1)}s`) } catch { /* detached */ }
    const size = v.videoWidth ? `${v.videoWidth}x${v.videoHeight}` : 'no picture size'
    return `codecs ${this.codecs.join(',') || 'not received'} · ${Math.round(this.appended / 1024)} KB received · buffered ${ranges.join(' ') || 'none'} · at ${v.currentTime.toFixed(1)}s · ready state ${v.readyState} · ${size}${v.error ? ` · decoder error ${v.error.code}${v.error.message ? ` (${v.error.message.slice(0, 80)})` : ''}` : ''}`
  }

  private async run(): Promise<void> {
    let response: Response
    try {
      response = await fetch(this.url, { signal: this.abort.signal, cache: 'no-store' })
      if (!response.ok || !response.body) throw new Error('Stream unavailable')
    } catch {
      if (!this.stopped) this.events.failed('Stream unavailable')
      return
    }
    const reader = response.body.getReader()
    this.reader = reader
    let pending = new Uint8Array(0)
    let initialized = false
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (this.stopped) return
        if (done) break
        if (!initialized) {
          const merged = new Uint8Array(pending.length + value.length)
          merged.set(pending); merged.set(value, pending.length)
          pending = merged
          const boxes = readBoxes(pending, 0, pending.length)
          const moov = boxes.find(b => b.type === 'moov')
          if (!moov) { if (pending.length > 4 * 1024 * 1024) throw new Error('Invalid stream'); continue }
          const codecs = codecsFromInit(pending.subarray(0, moov.end))
          if (!codecs) throw new Error('Unrecognized video format')
          // Prefer exact codec string, then try canonical HEVC hardware-passthrough profiles on Windows Chromium
          // before falling back to expensive raw YUV compatibility decode for 4K H.265 cameras.
          let mime = `video/mp4; codecs="${codecs.join(',')}"`
          if (!MediaSource.isTypeSupported(mime) && codecs.some(c => c.startsWith('hvc1.') || c.startsWith('hev1.'))) {
            const audioCodecs = codecs.filter(c => !c.startsWith('hvc1.') && !c.startsWith('hev1.'))
            for (const hevcAlt of ['hvc1.1.6.L120.90', 'hev1.1.6.L120.90', 'hvc1.1.6.L93.B0']) {
              const candidateMime = `video/mp4; codecs="${[hevcAlt, ...audioCodecs].join(',')}"`
              if (MediaSource.isTypeSupported(candidateMime)) { mime = candidateMime; break }
            }
          }
          if (!MediaSource.isTypeSupported(mime)) { this.stop(); this.events.unsupported(mime); return }
          this.codecs = codecs
          await this.open(mime)
          if (this.stopped) return
          initialized = true
          const initialData = pending
          pending = new Uint8Array(0)
          this.enqueue(initialData)
          this.events.ready(codecs)
          continue
        }
        this.enqueue(value)
      }
      if (!this.stopped) this.events.ended()
    } catch (e) {
      if (!this.stopped) this.events.failed(e instanceof Error ? e.message : 'Stream failed')
    } finally {
      if (this.reader === reader) this.reader = null
    }
  }

  private cancelOpen: (() => void) | null = null

  private open(mime: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.stopped) { resolve(); return }
      const source = new MediaSource()
      this.source = source
      this.objectUrl = URL.createObjectURL(source)
      let settled = false
      const done = (err?: unknown): void => {
        if (settled) return
        settled = true
        this.cancelOpen = null
        if (err) reject(err)
        else resolve()
      }
      this.cancelOpen = () => done()
      source.addEventListener('sourceopen', () => {
        if (this.stopped || this.source !== source) { done(); return }
        try {
          const buffer = source.addSourceBuffer(mime)
          buffer.mode = 'segments'
          buffer.addEventListener('updateend', () => { this.catchUp(); this.flush() })
          buffer.addEventListener('error', () => { if (!this.stopped) this.events.failed('Decoder error') })
          this.buffer = buffer
          this.timer = window.setInterval(() => this.maintain(), 500)
          done()
        } catch (e) { done(e) }
      }, { once: true })
      this.video.src = this.objectUrl
      this.video.play().catch(() => {})
    })
  }

  private enqueue(chunk: Uint8Array): void {
    this.queue.push(chunk)
    const queuedBytes = this.queue.reduce((n, c) => n + c.length, 0)
    if (queuedBytes > 32 * 1024 * 1024) {
      if (!this.stopped) this.events.failed('Playback buffer overflow')
      this.stop()
      return
    }
    this.flush()
  }

  private flush(): void {
    const buffer = this.buffer
    if (!buffer || buffer.updating || !this.queue.length || this.stopped || this.source?.readyState !== 'open') return
    const total = this.queue.reduce((n, c) => n + c.length, 0)
    const data = new Uint8Array(total)
    let offset = 0
    for (const c of this.queue) { data.set(c, offset); offset += c.length }
    this.queue = []
    try {
      buffer.appendBuffer(data)
      this.appended += data.length
    } catch (e) {
      if (e instanceof DOMException && e.name === 'QuotaExceededError') {
        const trimmed = this.trim(true)
        if (trimmed) {
          this.queue.unshift(data)
        } else if (!this.stopped) {
          this.stop()
          this.events.failed('Playback buffer full')
        }
      } else if (!this.stopped) {
        this.stop()
        this.events.failed('Playback buffer error')
      }
    }
  }

  private trim(force: boolean): boolean {
    const buffer = this.buffer
    if (!buffer || buffer.updating || !buffer.buffered.length) return false
    const start = buffer.buffered.start(0), keep = this.video.currentTime - (force ? 1 : 20)
    if (keep - start > (force ? 0.5 : 10)) {
      try { buffer.remove(start, keep); return true } catch { /* retried on next tick */ }
    }
    return false
  }

  /**
   * Until playback starts, jumps straight to the live edge whenever data arrives. A warm
   * join receives a cached keyframe group whose timestamps start well after 0; without this
   * the video would sit outside the buffered range until the next maintain() tick.
   */
  private catchUp(): void {
    const v = this.video
    if (this.stopped || this.started) return
    const ranges = v.buffered
    if (!ranges.length) return
    const start = ranges.start(ranges.length - 1), end = ranges.end(ranges.length - 1)
    if (v.currentTime < start || end - v.currentTime > this.maxLatency) v.currentTime = Math.max(start, end - 0.3)
    if (v.paused) v.play().catch(() => {})
    if (v.readyState >= 3 && !v.paused) this.started = true
  }

  private maintain(): void {
    const v = this.video, buffer = this.buffer
    if (!buffer || this.stopped) return
    const ranges = v.buffered
    if (ranges.length) {
      const end = ranges.end(ranges.length - 1)
      if (v.currentTime < ranges.start(ranges.length - 1) || end - v.currentTime > this.maxLatency) v.currentTime = Math.max(ranges.start(ranges.length - 1), end - 0.25)
      if (v.paused && v.readyState >= 2) v.play().catch(() => {})
    }
    this.trim(false)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.cancelOpen?.()
    this.abort.abort()
    const r = this.reader
    this.reader = null
    if (r) void r.cancel().catch(() => {})
    if (this.timer !== null) window.clearInterval(this.timer)
    this.timer = null
    try { if (this.source?.readyState === 'open') this.source.endOfStream() } catch { /* closing */ }
    this.video.removeAttribute('src')
    try { this.video.load() } catch { /* detached */ }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl)
    this.buffer = null
    this.source = null
    this.queue = []
  }
}
