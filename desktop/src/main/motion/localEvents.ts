// Local AI event archive: stores detection snapshots (JPEG) and optional short MP4 clips
// in a private cache directory with an automatic storage cap. Cleared on sign-out.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { nativeImage } from 'electron'
import type { DetectionBox, LocalAiEvent } from '../../shared/types'
import { FfmpegProcess } from '../media/ffmpeg'

const MAX_ITEMS = 250
const EVENT_FILE_RE = /^([0-9a-f]{20})\.(?:jpg|mp4)(?:\.tmp\.mp4)?$/i

function safeRemove(path: string): number {
  let size = 0
  try { size = statSync(path).size } catch { /* may not exist */ }
  try { rmSync(path, { force: true }); return size } catch { return 0 }
}

export class LocalEventStore {
  private dir: string
  private indexFile: string
  private readonly defaultDir: string
  private events: LocalAiEvent[] = []
  private generation = 0
  private readonly activeRemux = new Map<string, FfmpegProcess>()

  constructor(rootDir: string, customDir = '') {
    this.defaultDir = join(rootDir, 'local-events')
    this.dir = customDir ? customDir : this.defaultDir
    this.indexFile = join(this.dir, 'index.json')
    this.load()
  }

  directory(): string { return this.dir }
  isCustomDirectory(): boolean { return this.dir !== this.defaultDir }

  private stopAllRemux(): void {
    for (const proc of this.activeRemux.values()) proc.kill()
    this.activeRemux.clear()
  }

  setDirectory(customDir: string): void {
    const next = customDir.trim() ? customDir.trim() : this.defaultDir
    if (next === this.dir) return
    this.generation++
    this.stopAllRemux()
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
    let tmp = ''
    try {
      mkdirSync(this.dir, { recursive: true })
      tmp = `${this.indexFile}.${randomUUID().slice(0, 8)}.tmp`
      writeFileSync(tmp, JSON.stringify(this.events))
      renameSync(tmp, this.indexFile)
    } catch {
      if (tmp) safeRemove(tmp)
    }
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
    sourceName?: string
    providerId?: string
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
      ...(input.sourceName ? { sourceName: input.sourceName } : {}),
      ...(input.providerId ? { providerId: input.providerId } : {}),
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
    const gen = this.generation
    const dir = this.dir
    const destination = join(dir, `${id}.mp4`)
    const tmp = `${destination}.tmp.mp4`
    let proc: FfmpegProcess | null = null
    try {
      mkdirSync(dir, { recursive: true })
      proc = new FfmpegProcess(
        ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', basename(playlistPath), '-c', 'copy', '-movflags', '+faststart', '-y', tmp],
        { cwd: dirname(playlistPath) }
      )
      this.activeRemux.set(id, proc)
      const code = await new Promise<number | null>(resolve => {
        const timer = setTimeout(() => proc?.kill(), 30000)
        proc!.onExit(c => { clearTimeout(timer); resolve(c) })
      })
      if (this.activeRemux.get(id) === proc) this.activeRemux.delete(id)
      // Re-verify event & directory after async FFmpeg completes (sign-out/delete/dir change may have raced).
      const current = gen === this.generation ? this.events.find(e => e.id === id) : undefined
      if (!current || code !== 0 || !existsSync(tmp) || statSync(tmp).size < 1024) {
        safeRemove(tmp)
        return false
      }
      renameSync(tmp, destination)
      current.hasClip = true
      this.prune(capMb)
      this.save()
      return true
    } catch {
      if (proc && this.activeRemux.get(id) === proc) this.activeRemux.delete(id)
      safeRemove(tmp)
      return false
    }
  }

  remove(id: string): void {
    this.activeRemux.get(id)?.kill()
    this.activeRemux.delete(id)
    this.events = this.events.filter(e => e.id !== id)
    safeRemove(this.snapshotPath(id))
    safeRemove(this.clipPath(id))
    safeRemove(`${this.clipPath(id)}.tmp.mp4`)
    this.save()
  }

  clear(): void {
    this.generation++
    this.stopAllRemux()
    this.events = []
    if (!this.isCustomDirectory()) {
      try { rmSync(this.dir, { recursive: true, force: true }) } catch { /* best effort */ }
      return
    }
    // For user-chosen directories, remove ONLY ArgusView-owned event files & index — never arbitrary user files.
    try {
      for (const name of readdirSync(this.dir)) {
        if (name === 'index.json' || name.startsWith('index.json.') && name.endsWith('.tmp') || EVENT_FILE_RE.test(name)) {
          safeRemove(join(this.dir, name))
        }
      }
    } catch { /* best effort */ }
  }

  storageBytes(): number {
    let total = 0
    try {
      for (const name of readdirSync(this.dir)) {
        if (name !== 'index.json' && !EVENT_FILE_RE.test(name)) continue
        try { total += statSync(join(this.dir, name)).size } catch { /* ignore */ }
      }
    } catch { /* directory may not exist */ }
    return total
  }

  private prune(capMb: number): void {
    const capBytes = Math.max(50, capMb) * 1024 * 1024
    const keepIds = new Set(this.events.map(e => e.id))
    let totalBytes = 0
    // Drop orphaned ArgusView event files only (never touch non-event files in custom folders).
    try {
      const now = Date.now()
      for (const name of readdirSync(this.dir)) {
        if (name === 'index.json') {
          try { totalBytes += statSync(join(this.dir, name)).size } catch { /* ignore */ }
          continue
        }
        const match = EVENT_FILE_RE.exec(name)
        if (!match) continue
        const full = join(this.dir, name)
        if (name.endsWith('.tmp.mp4')) {
          try {
            const st = statSync(full)
            if (now - st.mtimeMs < 300000) { totalBytes += st.size; continue }
          } catch { continue }
          safeRemove(full)
          continue
        }
        const stem = match[1]
        if (!keepIds.has(stem)) {
          safeRemove(full)
        } else {
          try { totalBytes += statSync(full).size } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
    // Evict oldest events until under cap (O(N) without rescanning directory per eviction).
    while (this.events.length > 1 && totalBytes > capBytes) {
      const oldest = this.events.pop()!
      this.activeRemux.get(oldest.id)?.kill()
      this.activeRemux.delete(oldest.id)
      totalBytes -= safeRemove(this.snapshotPath(oldest.id))
      totalBytes -= safeRemove(this.clipPath(oldest.id))
      totalBytes -= safeRemove(`${this.clipPath(oldest.id)}.tmp.mp4`)
    }
  }
}
