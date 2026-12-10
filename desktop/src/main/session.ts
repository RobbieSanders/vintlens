// Per-app camera inventory and history handles shared by IPC handlers.
import { randomUUID } from 'node:crypto'
import { thumbnailUrl, trusted } from './core/eventClip'
import { validId } from './core/historyClipApi'
import type { Camera, History, Overview } from './core/vivint'
import type { HistoryView, OverviewView } from '../shared/types'

export class AppSession {
  cameras: Camera[] = []
  private history = new Map<string, History>()
  private thumbs = new Map<string, { data: string; at: number }>()
  private thumbBytes = 0

  setCameras(cameras: Camera[]): void { this.cameras = [...cameras] }
  camera(key: string): Camera | undefined { return this.cameras.find(c => c.key === key) }

  overview(value: Overview): OverviewView {
    this.history.clear()
    const events: HistoryView[] = value.events.map(event => {
      const id = randomUUID()
      this.history.set(id, event)
      const system = event.kind.startsWith('System ')
      const target = this.camera(`${event.panel}:${event.device}`)
      return {
        id, kind: event.kind, camera: event.camera, time: event.time, panel: event.panel, device: event.device, system,
        playable: !!target && !system && (trusted(event.clip) !== null || validId(event.historyId)),
        hasThumbnail: !!target && !system && thumbnailUrl(event.storageProvider, event.thumbnail) !== null
      }
    })
    const signature = JSON.stringify([value.historyAvailable, value.stats.report(), value.events.map(e => [e.time, e.kind, e.camera])])
    return { arm: value.arm, dvr: value.dvr, historyAvailable: value.historyAvailable, events, signature }
  }

  event(id: string): History | undefined { return this.history.get(id) }

  static thumbKey(e: History): string { return `${e.panel}:${e.device}:${e.historyId}:${e.time}` }

  cachedThumb(e: History): string | null {
    const hit = this.thumbs.get(AppSession.thumbKey(e))
    return hit && performance.now() - hit.at <= 60000 ? hit.data : null
  }

  storeThumb(e: History, data: string): void {
    const key = AppSession.thumbKey(e)
    const old = this.thumbs.get(key)
    if (old) this.thumbBytes -= old.data.length
    this.thumbs.set(key, { data, at: performance.now() })
    this.thumbBytes += data.length
    // Bounded session-memory cache (~6 MB of encoded images, at most 64 entries).
    while ((this.thumbBytes > 8 * 1024 * 1024 || this.thumbs.size > 64) && this.thumbs.size) {
      const [first, entry] = this.thumbs.entries().next().value as [string, { data: string }]
      this.thumbs.delete(first)
      this.thumbBytes -= entry.data.length
    }
  }

  clear(): void {
    this.cameras = []
    this.history.clear()
    this.thumbs.clear()
    this.thumbBytes = 0
  }
}
