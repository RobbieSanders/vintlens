// Throttled snapshot cache for on-demand / battery cameras (continuousStream: false).
// Never hammers sleeping battery cameras or leaks raw snapshot URLs/credentials to the renderer.
import { SafeError } from '../core/errors'
import { selectStream, type Camera, type Stream } from '../core/provider'
import { FfmpegProcess, rtspInput } from './ffmpeg'

const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024
const DEFAULT_CACHE_MS = 30000

export interface SnapshotResult {
  image: string | null
  capturedAt: number
  cached: boolean
}

interface CacheEntry {
  image: string
  capturedAt: number
}

function buildAuthHeaders(stream: Stream): Record<string, string> {
  const headers: Record<string, string> = { ...(stream.headers ?? {}) }
  if (stream.username || stream.password) {
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'authorization')) {
      headers.Authorization = 'Basic ' + Buffer.from(`${stream.username}:${stream.password}`, 'utf8').toString('base64')
    }
  }
  return headers
}

async function fetchHttpSnapshot(url: string, headers: Record<string, string>): Promise<string | null> {
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  const reqHeaders: Record<string, string> = { ...headers, Accept: 'image/jpeg, image/png, image/webp' }
  if (parsed.username || parsed.password) {
    if (!Object.keys(reqHeaders).some(k => k.toLowerCase() === 'authorization')) {
      let user = parsed.username
      let pass = parsed.password
      try { user = decodeURIComponent(user) } catch { /* keep raw */ }
      try { pass = decodeURIComponent(pass) } catch { /* keep raw */ }
      reqHeaders.Authorization = 'Basic ' + Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')
    }
    parsed.username = ''
    parsed.password = ''
  }
  const response = await fetch(parsed.toString(), {
    headers: reqHeaders,
    redirect: 'manual',
    signal: AbortSignal.timeout(10000)
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    return null
  }
  const type = (response.headers.get('content-type') ?? '').toLowerCase()
  const mime = type.startsWith('image/png') ? 'image/png'
    : type.startsWith('image/webp') ? 'image/webp'
      : type.startsWith('image/jpeg') || type.startsWith('image/jpg') ? 'image/jpeg'
        : ''
  if (!mime) {
    await response.body.cancel()
    return null
  }
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_SNAPSHOT_BYTES) { await reader.cancel(); return null }
    chunks.push(value)
  }
  if (!total) return null
  return `data:${mime};base64,${Buffer.concat(chunks).toString('base64')}`
}

async function grabRtspSnapshot(stream: Stream): Promise<string | null> {
  const args = [
    ...rtspInput(stream, { lowLatency: true }),
    '-map', '0:v:0', '-frames:v', '1', '-an',
    '-vf', "scale='min(960,iw)':-2",
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '5', 'pipe:1'
  ]
  const proc = new FfmpegProcess(args, { stdout: true })
  const chunks: Buffer[] = []
  let total = 0
  proc.child.stdout?.on('data', (chunk: Buffer) => {
    total += chunk.length
    if (total <= MAX_SNAPSHOT_BYTES) chunks.push(chunk)
  })
  return new Promise<string | null>(resolve => {
    let done = false
    const finish = (img: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      proc.kill()
      resolve(img)
    }
    const timer = setTimeout(() => finish(null), 10000)
    proc.onExit(code => {
      if (code === 0 && chunks.length && total <= MAX_SNAPSHOT_BYTES) {
        finish('data:image/jpeg;base64,' + Buffer.concat(chunks).toString('base64'))
      } else {
        finish(null)
      }
    })
  })
}

export class SnapshotService {
  private readonly cache = new Map<string, CacheEntry>()
  private readonly inflight = new Map<string, Promise<SnapshotResult>>()
  private generation = 0

  constructor(private readonly now: () => number = Date.now) {}

  clear(): void {
    this.generation++
    this.cache.clear()
    this.inflight.clear()
  }

  async getSnapshot(
    camera: Camera,
    options: { force?: boolean; minIntervalMs?: number; providerSnapshot?: () => Promise<string | null> } = {}
  ): Promise<SnapshotResult> {
    const gen = this.generation
    const minInterval = Math.max(5000, options.minIntervalMs ?? DEFAULT_CACHE_MS)
    const hit = this.cache.get(camera.key)
    const now = this.now()
    if (!options.force && hit && now - hit.capturedAt < minInterval) {
      return { image: hit.image, capturedAt: hit.capturedAt, cached: true }
    }
    const running = this.inflight.get(camera.key)
    if (running) return running

    const task = (async (): Promise<SnapshotResult> => {
      let image: string | null = null
      try {
        if (options.providerSnapshot) {
          const supplied = await options.providerSnapshot()
          if (supplied && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(supplied) && supplied.length <= MAX_SNAPSHOT_BYTES * 1.4) {
            image = supplied
          }
        }
        if (!image) {
          const snapStream = camera.streams.find(s => s.transport === 'mjpeg' && /^https?:\/\//i.test(s.address))
          if (snapStream) {
            image = await fetchHttpSnapshot(snapStream.address, buildAuthHeaders(snapStream))
            // Multipart MJPEG streams reject direct image/* fetch; grab 1 frame via FFmpeg instead.
            if (!image) image = await grabRtspSnapshot(snapStream)
          }
        }
        if (!image) {
          const stream = selectStream(camera.streams, false)
          if (stream && (stream.transport === 'rtsp' || /^rtsps?:\/\//i.test(stream.address) || (stream.transport === 'hls' && /^https?:\/\//i.test(stream.address)))) {
            image = await grabRtspSnapshot(stream)
          }
        }
      } catch (e) {
        if (e instanceof SafeError) throw e
        image = null
      }

      const capturedAt = this.now()
      if (gen !== this.generation) return { image: null, capturedAt: 0, cached: false }
      if (image) {
        this.cache.set(camera.key, { image, capturedAt })
        if (this.cache.size > 48) this.cache.delete(this.cache.keys().next().value!)
        return { image, capturedAt, cached: false }
      }
      // If refresh failed, return last known snapshot if still available rather than blanking the tile.
      if (hit) return { image: hit.image, capturedAt: hit.capturedAt, cached: true }
      return { image: null, capturedAt: 0, cached: false }
    })().finally(() => {
      if (this.inflight.get(camera.key) === task) this.inflight.delete(camera.key)
    })

    this.inflight.set(camera.key, task)
    return task
  }
}
