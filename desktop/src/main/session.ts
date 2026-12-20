// Per-app camera inventory, history handles and session-scoped thumbnail cache (RAM + disk)
// that automatically prunes thumbnails once their event rolls out of Vivint history.
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { thumbnailUrl, trusted } from './core/eventClip'
import { validId } from './core/historyClipApi'
import type { Camera, History, Overview } from './core/vivint'
import type { HistoryView, OverviewView } from '../shared/types'

export class AppSession {
  cameras: Camera[] = []
  private history = new Map<string, History>()
  private previousHistory = new Map<string, History>()
  private thumbs = new Map<string, string>()
  private thumbBytes = 0

  constructor(private readonly thumbDir: string = '') {}

  setCameras(cameras: Camera[]): void { this.cameras = [...cameras] }
  camera(key: string): Camera | undefined { return this.cameras.find(c => c.key === key) }

  private static eventId(event: History): string {
    return createHash('sha256').update(`${event.panel}|${event.device}|${event.historyId}|${event.time}|${event.kind}`).digest('hex').slice(0, 20)
  }

  overview(value: Overview, sessionMarker = ''): OverviewView {
    this.previousHistory = this.history
    this.history = new Map<string, History>()
    const seen = new Map<string, number>()
    const events: HistoryView[] = value.events.map(event => {
      const base = AppSession.eventId(event)
      const dup = seen.get(base) ?? 0
      seen.set(base, dup + 1)
      const id = dup === 0 ? base : `${base}-${dup}`
      this.history.set(id, event)
      const system = event.kind.startsWith('System ')
      const target = this.camera(`${event.panel}:${event.device}`)
      return {
        id, kind: event.kind, camera: event.camera, time: event.time, panel: event.panel, device: event.device, system,
        playable: !!target && !system && (trusted(event.clip) !== null || validId(event.historyId)),
        hasThumbnail: !!target && !system && thumbnailUrl(event.storageProvider, event.thumbnail) !== null
      }
    })
    if (value.historyAvailable && sessionMarker) this.pruneThumbs(value.events, sessionMarker)
    const signature = JSON.stringify([value.historyAvailable, value.stats.report(), value.events.map(e => [e.time, e.kind, e.camera])])
    return { arm: value.arm, dvr: value.dvr, historyAvailable: value.historyAvailable, events, signature }
  }

  event(id: string): History | undefined { return this.history.get(id) ?? this.previousHistory.get(id) }

  static thumbKey(e: History): string { return `${e.panel}:${e.device}:${e.historyId}:${e.time}` }

  static thumbFile(e: History, sessionMarker: string): string {
    return createHash('sha256').update(`${sessionMarker}|${AppSession.thumbKey(e)}`).digest('hex').slice(0, 24) + '.jpg'
  }

  cachedThumb(e: History, sessionMarker: string): string | null {
    const key = `${sessionMarker}|${AppSession.thumbKey(e)}`
    const hit = this.thumbs.get(key)
    if (hit) return hit
    if (!this.thumbDir || !sessionMarker) return null
    try {
      const bytes = readFileSync(join(this.thumbDir, AppSession.thumbFile(e, sessionMarker)))
      if (!bytes.length) return null
      const data = `data:image/jpeg;base64,${bytes.toString('base64')}`
      this.putMemory(key, data)
      return data
    } catch {
      return null
    }
  }

  storeThumb(e: History, sessionMarker: string, data: string): void {
    const key = `${sessionMarker}|${AppSession.thumbKey(e)}`
    this.putMemory(key, data)
    if (!this.thumbDir || !sessionMarker) return
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(data)
    if (!m) return
    try {
      mkdirSync(this.thumbDir, { recursive: true })
      writeFileSync(join(this.thumbDir, AppSession.thumbFile(e, sessionMarker)), Buffer.from(m[1], 'base64'))
    } catch { /* disk cache is best-effort */ }
  }

  /** Deletes cached thumbnails whose events are no longer present in Vivint history. */
  pruneThumbs(events: History[], sessionMarker: string): void {
    const keepFiles = new Set<string>()
    const keepKeys = new Set<string>()
    for (const e of events) {
      keepKeys.add(`${sessionMarker}|${AppSession.thumbKey(e)}`)
      keepFiles.add(AppSession.thumbFile(e, sessionMarker))
    }
    for (const [key, data] of [...this.thumbs]) {
      if (!keepKeys.has(key)) { this.thumbs.delete(key); this.thumbBytes -= data.length }
    }
    if (!this.thumbDir) return
    try {
      for (const name of readdirSync(this.thumbDir)) {
        if (!name.endsWith('.jpg') || !keepFiles.has(name)) rmSync(join(this.thumbDir, name), { force: true })
      }
    } catch { /* directory may not exist yet */ }
  }

  private putMemory(key: string, data: string): void {
    const old = this.thumbs.get(key)
    if (old) this.thumbBytes -= old.length
    this.thumbs.set(key, data)
    this.thumbBytes += data.length
    // Bounded in-memory cache (~12 MB of encoded images, at most 128 entries).
    while ((this.thumbBytes > 12 * 1024 * 1024 || this.thumbs.size > 128) && this.thumbs.size) {
      const [first, value] = this.thumbs.entries().next().value as [string, string]
      this.thumbs.delete(first)
      this.thumbBytes -= value.length
    }
  }

  clear(): void {
    this.cameras = []
    this.history.clear()
    this.previousHistory.clear()
    this.thumbs.clear()
    this.thumbBytes = 0
    if (this.thumbDir) try { rmSync(this.thumbDir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}
