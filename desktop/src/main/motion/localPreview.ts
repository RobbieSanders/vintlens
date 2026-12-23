// Port of LocalEventPreview: a detection snapshot plus an optional short completed clip
// copied out of the rolling motion buffer into a private VOD playlist.
import { randomUUID } from 'node:crypto'
import { copyFileSync, linkSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { TimeShiftPlaylist, type Segment } from '../core/timeShiftPlaylist'
import { MIN_FREE, deleteTree, freeBytes } from '../media/timeShift'
import type { Box } from './logic'

const MAX_CLIP = 24 * 1024 * 1024

export class LocalEventPreview {
  clip: string | null
  private constructor(readonly key: string, readonly session: string, readonly pixels: Uint8Array, readonly boxes: Box[], clip: string | null,
    readonly status: string, readonly clipDurationMs = 0, readonly clipBytes = 0, readonly clipSegments = 0, readonly deferredClip = false) {
    this.clip = clip
  }

  static snapshot(key: string, session: string, pixels: Uint8Array, boxes: Box[], status: string, deferredClip = false): LocalEventPreview {
    return new LocalEventPreview(key, session, pixels.slice(), boxes, null, status, 0, 0, 0, deferredClip)
  }

  static capture(cacheRoot: string, key: string, session: string, pixels: Uint8Array, boxes: Box[], segment: string | null, playlist: string | null, video: boolean, budgetMs = 250, clipSeconds = 10, manifestOverride?: string): LocalEventPreview {
    if (!video) return new LocalEventPreview(key, session, pixels.slice(), boxes, null, 'Detection snapshot')
    const size = (path: string): number => { try { const s = statSync(path); return s.isFile() ? s.size : 0 } catch { return 0 } }
    if (!segment || size(segment) === 0) return new LocalEventPreview(key, session, pixels.slice(), boxes, null, 'Recording unavailable · Snapshot shown')
    const targetMs = Math.max(5000, Math.min(30000, (clipSeconds === 20 || clipSeconds === 30 ? clipSeconds : 10) * 1000))
    const maxDurationMs = targetMs + 4000
    // Allow plenty of segments for 1 s GOP cameras; the cumulative duration loop below bounds the clip length.
    const maxSegs = Math.max(40, Math.ceil(maxDurationMs / 1000) * 2)
    const deadline = performance.now() + Math.max(250, Math.min(2000, budgetMs))
    let folder: string | null = null
    try {
      const parent = join(cacheRoot, 'popup-clips')
      mkdirSync(parent, { recursive: true })
      if (freeBytes(parent) <= MIN_FREE + MAX_CLIP) throw new Error('Insufficient preview storage')
      folder = join(parent, 'local-' + randomUUID())
      mkdirSync(folder)
      const selected: Segment[] = []
      let init: string | null = null
      const manifestText = manifestOverride && manifestOverride.startsWith('#EXTM3U')
        ? manifestOverride
        : (playlist && size(playlist) > 0 && size(playlist) <= 524288 ? readFileSync(playlist, 'utf8') : null)
      if (manifestText && playlist) {
        const p = TimeShiftPlaylist.parse(manifestText, maxSegs)
        init = p.initSegment
        const source = dirname(playlist)
        let length = 0, duration = 0, end = -1
        p.segments.forEach((s, i) => { if (s.name === basename(segment)) end = i })
        for (let i = end; i >= 0; i--) {
          const s = p.segments[i], n = size(join(source, s.name))
          if (n <= 0 || n > MAX_CLIP - length || (selected.length && duration + s.durationMs > maxDurationMs)) break
          selected.unshift(s); length += n; duration += s.durationMs
          if (duration >= targetMs) break
        }
      }
      if (!selected.length) throw new Error('Completed playlist segment unavailable or too large')
      const source = dirname(playlist!)
      let total = 0, target = 1, duration = 0, media = ''
      const copy = (name: string): void => {
        if (performance.now() >= deadline) throw new Error('Preview preparation budget reached')
        const src = join(source, name), dst = join(folder!, name), n = size(src)
        if (n <= 0 || n > MAX_CLIP - total) throw new Error('Recording exceeds preview limit')
        try { linkSync(src, dst) } catch { copyFileSync(src, dst) }
        if (size(dst) !== n) throw new Error('Incomplete recording')
        total += n
      }
      if (init) copy(init)
      for (const s of selected) {
        copy(s.name)
        duration += s.durationMs; target = Math.max(target, Math.ceil(s.durationMs / 1000))
        media += `#EXTINF:${(s.durationMs / 1000).toFixed(3)},\n${s.name}\n`
      }
      const file = join(folder, 'event.m3u8')
      writeFileSync(file, `#EXTM3U\n#EXT-X-VERSION:${init ? 7 : 3}\n#EXT-X-TARGETDURATION:${target}\n#EXT-X-MEDIA-SEQUENCE:${selected[0].sequence}\n#EXT-X-PLAYLIST-TYPE:VOD\n${init ? `#EXT-X-MAP:URI="${init}"\n` : ''}${media}#EXT-X-ENDLIST\n`)
      return new LocalEventPreview(key, session, pixels.slice(), boxes, file, `Recorded event · ${Math.round(duration / 1000)}s`, duration, total, selected.length)
    } catch (e) {
      if (folder) deleteTree(folder)
      const why = e instanceof Error ? e.message : ''
      const reason = why === 'Preview preparation budget reached' ? 'Preparation timed out' : why.startsWith('Completed playlist') ? 'No usable segment'
        : why.startsWith('Insufficient preview storage') ? 'Low storage' : why.startsWith('Recording exceeds') ? 'Clip exceeds storage limit' : 'Incomplete recording or copy failed'
      return new LocalEventPreview(key, session, pixels.slice(), boxes, null, `Recording unavailable · ${reason} · Snapshot shown`)
    }
  }

  detachClip(): string | null { const file = this.clip; this.clip = null; return file }

  static deleteClip(file: string | null): void {
    if (!file) return
    const parent = dirname(file)
    if (basename(parent).startsWith('local-') && basename(file) === 'event.m3u8') deleteTree(parent)
  }

  close(): void { if (this.clip) { LocalEventPreview.deleteClip(this.clip); this.clip = null } }
}
