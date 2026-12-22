// Port of TimeShiftPlaylist. Accepts only local "segment-N.ts|m4s" entries, keeps the newest
// contiguous run and republishes a normalized monotonic live playlist.

const NAME = /^segment-([0-9]{1,12})\.(ts|m4s)$/

export interface Segment { sequence: number; durationMs: number; name: string }

export class TimeShiftPlaylist {
  readonly durationMs: number
  readonly firstSequence: number
  readonly lastSequence: number

  private constructor(readonly segments: readonly Segment[], readonly initSegment: string | null) {
    this.durationMs = segments.reduce((sum, s) => sum + s.durationMs, 0)
    this.firstSequence = segments.length ? segments[0].sequence : -1
    this.lastSequence = segments.length ? segments[segments.length - 1].sequence : -1
  }

  static parse(input: string | null, maxSegments: number): TimeShiftPlaylist {
    let entries: Segment[] = []
    let init: string | null = null
    const maxBytes = Math.max(65536, maxSegments * 96 + 4096)
    if (input == null || input.length > maxBytes || !input.startsWith('#EXTM3U')) return new TimeShiftPlaylist(entries, null)
    let duration = 0
    for (const raw of input.split(/\r?\n/)) {
      const line = raw.trim()
      if (line.startsWith('#EXT-X-MAP:')) {
        const m = /URI="(init\.mp4)"/.exec(line)
        init = m ? m[1] : null
      } else if (line.startsWith('#EXTINF:')) {
        const seconds = Number.parseFloat(line.substring(8).split(',', 1)[0])
        duration = Number.isFinite(seconds) && seconds > 0 && seconds <= 60 ? Math.round(seconds * 1000) : 0
      } else if (line !== '' && !line.startsWith('#')) {
        const m = NAME.exec(line)
        if (m && duration > 0) {
          const sequence = Number(m[1])
          if (entries.length && sequence !== entries[entries.length - 1].sequence + 1) entries = []
          entries.push({ sequence, durationMs: duration, name: line })
        }
        duration = 0
      }
    }
    if (entries.length > maxSegments) entries = entries.slice(entries.length - maxSegments)
    return new TimeShiftPlaylist(entries, init)
  }

  static sequenceOf(name: string): number {
    const m = NAME.exec(name)
    return m ? Number(m[1]) : -1
  }

  retainSuffix(maxDuration: number, maxBytes: number, size: (name: string) => number): TimeShiftPlaylist {
    let duration = 0, bytes = 0, first = this.segments.length
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const seg = this.segments[i], length = size(seg.name)
      if (length <= 0 || length > maxBytes - bytes || seg.durationMs > maxDuration - duration) break
      bytes += length; duration += seg.durationMs; first = i
    }
    return new TimeShiftPlaylist(this.segments.slice(first), this.initSegment)
  }

  manifest(startWallTime = 0): string {
    if (!this.segments.length) return ''
    let target = 1
    for (const s of this.segments) target = Math.max(target, Math.ceil(s.durationMs / 1000))
    let b = `#EXTM3U\n#EXT-X-VERSION:${this.initSegment ? 7 : 3}\n#EXT-X-TARGETDURATION:${target}\n#EXT-X-MEDIA-SEQUENCE:${this.firstSequence}\n`
    if (this.initSegment) b += `#EXT-X-MAP:URI="${this.initSegment}"\n`
    if (startWallTime > 0) b += `#EXT-X-PROGRAM-DATE-TIME:${new Date(startWallTime).toISOString()}\n`
    for (const s of this.segments) b += `#EXTINF:${(s.durationMs / 1000).toFixed(3)},\n${s.name}\n`
    return b
  }
}
