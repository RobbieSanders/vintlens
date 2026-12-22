// Local AI event archive: stores detection snapshots (JPEG) and optional short MP4 clips
// in a private cache directory with an automatic storage cap. Cleared on sign-out.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { nativeImage } from 'electron'
import type { DetectionBox, LocalAiEvent } from '../../shared/types'
import { FfmpegProcess } from '../media/ffmpeg'

const MAX_ITEMS = 250

export class LocalEventStore {
  private dir: string
  private indexFile: string
  private readonly defaultDir: string
  private events: LocalAiEvent[] = []

  constructor(rootDir: string, customDir = '') {
    this.defaultDir = join(rootDir, 'local-events')
    this.dir = customDir ? customDir : this.defaultDir
    this.indexFile = join(this.dir, 'index.json')
    this.load()
  }

  directory(): string { return this.dir }
  isCustomDirectory(): boolean { return this.dir !== this.defaultDir }

  setDirectory(customDir: string): void {
    const next = customDir.trim() ? customDir.trim() : this.defaultDir
    if (next === this.dir) return
    this.dir = next
    this.indexFile = join(this.dir, 'index.json')
    this.events = []
    this.load()
  }

  private load(): void {
    try {
      if (!existsSync(this.indexFile)) return
      const parsed = JSON.parse(readFileSync(this.indexFile, 'utf8'))
      if (Array.isArray(parsed)) {
        this.events = parsed.filter((e): e is LocalAiEvent => e && typeof e.id === 'string' && typeof e.time === 'number').slice(0, MAX_ITEMS)
      }
    } catch {
      this.events = []
    }
  }

  private save(): void {
    try {
      mkdirSync(this.dir, { recursive: true })
      const tmp = this.indexFile + '.tmp'
      writeFileSync(tmp, JSON.stringify(this.events))
      renameSync(tmp, this.indexFile)
    } catch { /* best effort */ }
  }

  list(): LocalAiEvent[] {
    return this.events.map(e => ({ ...e }))
  }

  get(id: string): LocalAiEvent | undefined {
    return this.events.find(e => e.id === id)
  }

  snapshotPath(id: string): string { return join(this.dir, `${id}.jpg`) }
  clipPath(id: string): string { return join(this.dir, `${id}.mp4`) }

  snapshotDataUrl(id: string): string | null {
    const file = this.snapshotPath(id)
    try {
      if (!existsSync(file)) return null
      const bytes = readFileSync(file)
      return bytes.length ? `data:image/jpeg;base64,${bytes.toString('base64')}` : null
    } catch {
      return null
    }
  }

  /**
   * Saves a Local AI detection event with an RGB snapshot (encoded to JPEG).
   * Returns the created event ID so a deferred clip can be attached later.
   */
  record(input: {
    time: number
    camera: string
    cameraKey: string
    kind: string
    confidence: number
    arm: string
    pixels: Uint8Array | null
    width: number
    height: number
    boxes: DetectionBox[]
    capMb: number
  }): string {
    const id = randomUUID().replace(/-/g, '').slice(0, 20)
    let hasSnapshot = false
    try {
      mkdirSync(this.dir, { recursive: true })
      if (input.pixels && input.width > 0 && input.height > 0 && input.pixels.length === input.width * input.height * 3) {
        // Convert RGB24 to BGRA for Electron's nativeImage.createFromBitmap.
        const bgra = Buffer.allocUnsafe(input.width * input.height * 4)
        for (let i = 0, j = 0; i < input.pixels.length; i += 3, j += 4) {
          bgra[j] = input.pixels[i + 2]
          bgra[j + 1] = input.pixels[i + 1]
          bgra[j + 2] = input.pixels[i]
          bgra[j + 3] = 255
        }
        const img = nativeImage.createFromBitmap(bgra, { width: input.width, height: input.height })
        if (!img.isEmpty()) {
          writeFileSync(this.snapshotPath(id), img.toJPEG(82))
          hasSnapshot = true
        }
      }
    } catch { /* snapshot optional */ }

    const item: LocalAiEvent = {
      id,
      time: input.time,
      camera: input.camera,
      cameraKey: input.cameraKey,
      kind: input.kind,
      confidence: Math.round(input.confidence),
      arm: input.arm,
      hasClip: false,
      hasSnapshot,
      boxes: input.boxes.slice(0, 20)
    }
    this.events = [item, ...this.events].slice(0, MAX_ITEMS)
    this.prune(input.capMb)
    this.save()
    return id
  }

  /**
   * Remuxes a local HLS VOD playlist (`event.m3u8`) into a standalone faststart MP4
   * attached to an existing local event (no re-encoding).
   */
  async attachClipFromPlaylist(id: string, playlistPath: string, capMb: number): Promise<boolean> {
    const entry = this.events.find(e => e.id === id)
    if (!entry || !playlistPath || !existsSync(playlistPath)) return false
    const destination = this.clipPath(id)
    const tmp = `${destination}.tmp.mp4`
    try {
      mkdirSync(this.dir, { recursive: true })
      const proc = new FfmpegProcess(
        ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', playlistPath, '-c', 'copy', '-movflags', '+faststart', '-y', tmp],
        { cwd: dirname(playlistPath) }
      )
      const code = await new Promise<number | null>(resolve => {
        const timer = setTimeout(() => proc.kill(), 30000)
        proc.onExit(c => { clearTimeout(timer); resolve(c) })
      })
      if (code !== 0 || !existsSync(tmp) || statSync(tmp).size < 1024) {
        rmSync(tmp, { force: true })
        return false
      }
      renameSync(tmp, destination)
      entry.hasClip = true
      this.prune(capMb)
      this.save()
      return true
    } catch {
      rmSync(tmp, { force: true })
      return false
    }
  }

  remove(id: string): void {
    this.events = this.events.filter(e => e.id !== id)
    rmSync(this.snapshotPath(id), { force: true })
    rmSync(this.clipPath(id), { force: true })
    this.save()
  }

  clear(): void {
    this.events = []
    try { rmSync(this.dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }

  storageBytes(): number {
    let total = 0
    try {
      for (const name of readdirSync(this.dir)) {
        try { total += statSync(join(this.dir, name)).size } catch { /* ignore */ }
      }
    } catch { /* directory may not exist */ }
    return total
  }

  private prune(capMb: number): void {
    const capBytes = Math.max(50, capMb) * 1024 * 1024
    const keepIds = new Set(this.events.map(e => e.id))
    // Drop orphaned media files not in index (preserve active in-flight .tmp.mp4 remux files).
    try {
      const now = Date.now()
      for (const name of readdirSync(this.dir)) {
        if (name === 'index.json' || name === 'index.json.tmp') continue
        if (name.endsWith('.tmp.mp4')) {
          try { if (now - statSync(join(this.dir, name)).mtimeMs < 300000) continue } catch { continue }
          rmSync(join(this.dir, name), { force: true })
          continue
        }
        const stem = name.replace(/\.(jpg|mp4)$/, '')
        if (!keepIds.has(stem)) rmSync(join(this.dir, name), { force: true })
      }
    } catch { /* ignore */ }
    // Evict oldest events until under cap.
    while (this.events.length > 1 && this.storageBytes() > capBytes) {
      const oldest = this.events.pop()!
      rmSync(this.snapshotPath(oldest.id), { force: true })
      rmSync(this.clipPath(oldest.id), { force: true })
    }
  }
}
