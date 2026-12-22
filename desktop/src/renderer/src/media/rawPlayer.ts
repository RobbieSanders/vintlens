// TV-style fallback player: FFmpeg in the main process decodes the camera stream itself (as VLC
// does on the TV) and sends raw YUV pictures (YUV4MPEG). Each picture is drawn on a canvas with
// WebCodecs VideoFrame, which uploads it to the GPU. Used only for streams Chromium's own player
// cannot start, such as intra-refresh H.264 without keyframes.

export interface RawPlayerEvents {
  failed(reason: string): void
  ended(): void
  ready(): void
  frame(): void
}

export class RawPlayer {
  private abort = new AbortController()
  private stopped = false
  private chunks: Uint8Array[] = []
  private total = 0
  private count = 0
  private received = 0
  private width = 0
  private height = 0
  private frameBytes = 0
  readonly codecs: string[] = []

  constructor(private readonly canvas: HTMLCanvasElement, private readonly url: string, private readonly events: RawPlayerEvents) {}

  start(): void { void this.run() }
  frames(): number { return this.count }
  receivedBytes(): number { return this.received }
  hasAudio(): boolean { return false }
  info(): string { return `Compatibility decoding · ${this.width ? `${this.width}x${this.height}` : 'no picture size'} · ${this.count} pictures · ${Math.round(this.received / 1024)} KB received` }

  /** Copies the first n buffered bytes into one array and removes them from the buffer. */
  private take(n: number): Uint8Array {
    const out = new Uint8Array(n)
    let filled = 0
    while (filled < n) {
      const chunk = this.chunks[0], need = n - filled
      if (chunk.length <= need) { out.set(chunk, filled); filled += chunk.length; this.chunks.shift() }
      else { out.set(chunk.subarray(0, need), filled); filled += need; this.chunks[0] = chunk.subarray(need) }
    }
    this.total -= n
    return out
  }

  /** Drops the first n buffered bytes without copying them. */
  private skip(n: number): void {
    let remaining = n
    while (remaining > 0 && this.chunks.length) {
      const chunk = this.chunks[0]
      if (chunk.length <= remaining) { remaining -= chunk.length; this.chunks.shift() }
      else { this.chunks[0] = chunk.subarray(remaining); remaining = 0 }
    }
    this.total -= (n - remaining)
  }

  /** Length of the first line including "\n" (searches at most 256 bytes), or -1. */
  private lineLength(): number {
    let seen = 0
    for (const chunk of this.chunks) {
      const limit = Math.min(chunk.length, 256 - seen)
      for (let i = 0; i < limit; i++) if (chunk[i] === 10) return seen + i + 1
      seen += limit
      if (seen >= 256) break
    }
    return -1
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
    const context = this.canvas.getContext('2d')
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (this.stopped) return
        if (done) break
        this.received += value.length
        this.chunks.push(value)
        this.total += value.length
        if (!this.frameBytes) {
          const length = this.lineLength()
          if (length < 0) { if (this.total > 256) throw new Error('Invalid stream'); continue }
          const header = new TextDecoder().decode(this.take(length))
          this.width = Number(/ W(\d+)/.exec(header)?.[1]); this.height = Number(/ H(\d+)/.exec(header)?.[1])
          if (!this.width || !this.height) throw new Error('Invalid stream')
          this.frameBytes = this.width * this.height + 2 * (Math.ceil(this.width / 2) * Math.ceil(this.height / 2))
          this.canvas.width = this.width; this.canvas.height = this.height
          this.events.ready()
        }
        // Only the newest complete picture is drawn; older ones in the same read are skipped without copying.
        let latest: Uint8Array | null = null
        for (;;) {
          const length = this.lineLength()
          if (length < 0) {
            if (this.total > 256) throw new Error('Invalid stream')
            break
          }
          if (this.total < length + this.frameBytes) break
          this.skip(length)
          // If another complete frame follows right behind, skip this one zero-copy.
          if (this.total >= this.frameBytes * 2 + 6) {
            this.skip(this.frameBytes)
            continue
          }
          latest = this.take(this.frameBytes)
        }
        if (latest && context) {
          const frame = new VideoFrame(latest, { format: 'I420', codedWidth: this.width, codedHeight: this.height, timestamp: this.count * 66666 })
          try {
            context.drawImage(frame, 0, 0)
          } finally {
            frame.close()
          }
          this.count++
          this.events.frame()
        }
      }
      if (!this.stopped) this.events.ended()
    } catch (e) {
      if (!this.stopped) this.events.failed(e instanceof Error ? e.message : 'Stream failed')
    }
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.abort.abort()
    this.chunks = []
    this.total = 0
  }
}
