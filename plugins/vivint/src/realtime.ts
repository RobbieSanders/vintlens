// Port of RealtimeSubscriber: read-only PubNub Subscribe V2 long-poll for doorbell rings
// (subscribe key documented by vivintpy; the account channel comes only from authuser).
import { request as httpsRequest } from 'node:https'
import { fresh, numericId, type Ding, type RealtimeConfig } from './vivint'
import { isObject, objectAt, optArray, optInt, optObject, optString, parseObject, type Json } from './json'

const SUBSCRIBE_KEY = 'sub-c-6fb03d68-6a78-11e2-ae8f-12313f022c90'

/** Long-poll GET over node:https so 300 s+ idle PubNub polls never hit Undici's 300 s headersTimeout. */
function longPollJson(url: string, timeoutMs: number, maxBytes: number, signal: AbortSignal): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('Aborted')); return }
    let settled = false
    const done = (err: Error | null, res?: { status: number; text: string }): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve(res!)
    }
    const req = httpsRequest(url, { method: 'GET', headers: { Accept: 'application/json' }, timeout: timeoutMs }, res => {
      const code = res.statusCode ?? 0
      if (code < 200 || code >= 300) {
        res.resume()
        done(null, { status: code, text: '' })
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > maxBytes) {
          req.destroy()
          done(new Error('Subscription response oversized'))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => done(null, { status: code, text: Buffer.concat(chunks, total).toString('utf8') }))
      res.on('error', err => done(err))
    })
    const onAbort = (): void => { req.destroy(); done(new Error('Aborted')) }
    signal.addEventListener('abort', onAbort, { once: true })
    req.on('timeout', () => { req.destroy(); done(new Error('Subscription poll timed out')) })
    req.on('error', err => done(err))
    req.end()
  })
}

export interface RealtimeListener {
  status(message: string): void
  signals(messages: number, dings: number, visitorHints: number): void
  doorbell(source: RealtimeSubscriber, config: RealtimeConfig, ding: Ding): void
  cameraHint(source: RealtimeSubscriber, panel: string, device: string, time: number): void
}

export function activeFlag(value: unknown): boolean {
  if (value === true) return true
  if (typeof value === 'number') return value > 0
  if (typeof value === 'string') { const s = value.trim(); return s.toLowerCase() === 'true' || /^[1-9][0-9]{0,17}$/.test(s) }
  return false
}

export function publishMillis(token: string | null | undefined): number {
  if (!token || !/^[0-9]{17}$/.test(token)) return -1
  return Number(BigInt(token) / 10000n)
}

export function crossSourceDuplicate(first: number, second: number): boolean {
  return first > 0 && second > 0 && Math.abs(first - second) <= 45000
}

export function cameraHint(d: Json | null): boolean {
  if (!d || !numericId(optString(d, '_id'))) return false
  if (activeFlag(d.vdt) || activeFlag(d.ctd)) return true
  const keys = Object.keys(d).sort().join(',')
  return keys === '_id,t' || keys === '_id,act,s' || keys === '_id,deter_on_duty,t'
}

export { fresh, numericId }

export class RealtimeSubscriber {
  private closed = false
  private pending: AbortController | null = null
  private wake: (() => void) | null = null

  constructor(
    private readonly loadConfig: () => Promise<RealtimeConfig>,
    private readonly listener: RealtimeListener
  ) {}

  start(): void { void this.run() }

  /** Wakes a sleeping subscriber immediately (e.g. right after session renewal). */
  wakeNow(): void { if (!this.closed) this.wake?.() }

  close(): void {
    this.closed = true
    this.pending?.abort()
    this.wake?.()
  }

  private sleep(ms: number): Promise<void> {
    if (this.closed) return Promise.resolve()
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.wake = null; resolve() }, ms)
      this.wake = () => { clearTimeout(timer); this.wake = null; resolve() }
    })
  }

  private status(value: string): void { if (!this.closed) this.listener.status(value) }

  private async run(): Promise<void> {
    let failures = 0
    while (!this.closed) {
      try {
        this.status('Discovering account subscription')
        const config = await this.loadConfig()
        if (this.closed) break
        let cursor = '0', region = 0
        while (!this.closed) {
          const url = `https://ps.pndsn.com/v2/subscribe/${SUBSCRIBE_KEY}/${encodeURIComponent(config.channel)}/0?uuid=${encodeURIComponent(config.uuid)}&tt=${cursor}&tr=${region}`
          const controller = new AbortController()
          this.pending = controller
          if (this.closed) return
          const began = performance.now()
          let body: Json | null
          try {
            const response = await longPollJson(url, 345000, 524288, controller.signal)
            if (response.status < 200 || response.status >= 300) {
              const code = response.status
              this.status(`Subscription HTTP ${code}; history fallback`)
              if (code === 401 || code === 403 || code === 429) { await this.sleep(300000); break }
              throw new Error('Subscription response rejected')
            }
            body = parseObject(response.text)
            if (!body) throw new Error('Subscription response unavailable or oversized')
          } finally {
            this.pending = null
          }
          if (this.closed) break
          const next = optObject(body, 't')
          const nextCursor = next ? optString(next, 't', '') : ''
          const nextRegion = next ? optInt(next, 'r', -1) : -1
          if (!/^[0-9]{17}$/.test(nextCursor) || nextRegion < 0) throw new Error('Invalid subscription cursor')
          const initial = cursor === '0'
          cursor = nextCursor; region = nextRegion; failures = 0
          this.status('Connected; waiting for real-time events')
          if (!initial) this.dispatch(body, config)
          if (performance.now() - began < 500) await this.sleep(500)
        }
      } catch (err) {
        if (this.closed) return
        const msg = err instanceof Error ? err.message : String(err ?? '')
        if (msg.startsWith('SESSION_EXPIRED:')) {
          // Do not permanently kill the subscriber: sleep quietly and retry once session is renewed (or wakeNow() is called).
          this.status('Session expired; renew Vivint sign-in in Settings')
          await this.sleep(60000)
          continue
        }
        failures = Math.min(6, failures + 1)
        const delay = Math.min(120000, 2000 * 2 ** failures)
        this.status(`Subscription disconnected; retry in ${delay / 1000}s; history fallback`)
        await this.sleep(delay)
      }
    }
  }

  private dispatch(body: Json, config: RealtimeConfig): void {
    const messages = optArray(body, 'm')
    let total = 0, dings = 0, visitors = 0
    if (messages) for (let i = 0; i < Math.min(messages.length, 256); i++) {
      if (this.closed) break
      const envelope = objectAt(messages, i)
      if (!envelope || config.channel !== optString(envelope, 'c') || optInt(envelope, 'e', 0) !== 0) continue
      total++
      const message = optObject(envelope, 'd'), published = optObject(envelope, 'p')
      const time = publishMillis(published ? optString(published, 't') : null)
      if (!message || !fresh(time, Date.now()) || optString(message, 't') !== 'account_partition' || optString(message, 'op') !== 'u') continue
      const panel = optString(message, 'panid'), partition = optString(message, 'parid')
      if (!config.panels.has(panel) || !numericId(partition)) continue
      const devices = optArray(optObject(message, 'da'), 'd')
      if (!devices) continue
      for (let j = 0; j < Math.min(devices.length, 128); j++) {
        const d = objectAt(devices, j)
        if (!d || !isObject(d) || !numericId(optString(d, '_id'))) continue
        if (activeFlag(d.vdt)) visitors++
        if (activeFlag(d.dng)) {
          dings++
          if (!this.closed) this.listener.doorbell(this, config, { panel, partition, device: optString(d, '_id'), time })
        } else if (cameraHint(d) && !this.closed) this.listener.cameraHint(this, panel, optString(d, '_id'), time)
      }
    }
    if (total > 0) this.listener.signals(total, dings, visitors)
  }
}
