// Port of RealtimeSubscriber: read-only PubNub Subscribe V2 long-poll for doorbell rings
// (subscribe key documented by vivintpy; the account channel comes only from authuser).
import { fresh, numericId, type Ding, type RealtimeConfig } from './core/vivint'
import { readLimited } from './core/vivint'
import { isObject, objectAt, optArray, optInt, optObject, optString, parseObject, type Json } from './core/json'
import type { SessionVault } from './vault'

const SUBSCRIBE_KEY = 'sub-c-6fb03d68-6a78-11e2-ae8f-12313f022c90'

export interface RealtimeListener {
  status(message: string): void
  signals(messages: number, dings: number, visitorHints: number): void
  doorbell(source: RealtimeSubscriber, config: RealtimeConfig, session: string, ding: Ding): void
  cameraHint(source: RealtimeSubscriber, session: string, panel: string, device: string, time: number): void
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

  constructor(private readonly vault: SessionVault, private readonly listener: RealtimeListener, readonly instanceId?: string) {}

  start(): void { void this.run() }

  close(): void {
    this.closed = true
    this.pending?.abort()
    this.wake?.()
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.wake = null; resolve() }, ms)
      this.wake = () => { clearTimeout(timer); this.wake = null; resolve() }
    })
  }

  private liveSession(marker: string): boolean { return !this.closed && marker === this.vault.sessionMarker() }
  private status(value: string): void { if (!this.closed) this.listener.status(value) }

  private async run(): Promise<void> {
    let failures = 0
    while (!this.closed) {
      try {
        this.status('Discovering account subscription')
        const marker = this.vault.sessionMarker()
        if (!marker) { this.status('Session unavailable; history fallback'); await this.sleep(30000); continue }
        const config = await this.vault.use(c => c.realtimeConfig(), this.instanceId)
        if (!this.liveSession(marker)) break
        let cursor = '0', region = 0
        while (this.liveSession(marker)) {
          const url = `https://ps.pndsn.com/v2/subscribe/${SUBSCRIBE_KEY}/${encodeURIComponent(config.channel)}/0?uuid=${encodeURIComponent(config.uuid)}&tt=${cursor}&tr=${region}`
          const controller = new AbortController()
          this.pending = controller
          if (this.closed) return
          const began = performance.now()
          let body: Json | null
          try {
            const response = await fetch(url, { headers: { Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(345000)]) })
            if (!response.ok) {
              await response.body?.cancel()
              const code = response.status
              this.status(`Subscription HTTP ${code}; history fallback`)
              if (code === 401 || code === 403 || code === 429) { await this.sleep(300000); break }
              throw new Error('Subscription response rejected')
            }
            body = parseObject(await readLimited(response, 524288))
            if (!body) throw new Error('Subscription response unavailable or oversized')
          } finally {
            this.pending = null
          }
          if (!this.liveSession(marker)) break
          const next = optObject(body, 't')
          const nextCursor = next ? optString(next, 't', '') : ''
          const nextRegion = next ? optInt(next, 'r', -1) : -1
          if (!/^[0-9]{17}$/.test(nextCursor) || nextRegion < 0) throw new Error('Invalid subscription cursor')
          const initial = cursor === '0'
          cursor = nextCursor; region = nextRegion; failures = 0
          this.status('Connected; waiting for real-time events')
          if (!initial) this.dispatch(body, config, marker)
          if (performance.now() - began < 500) await this.sleep(500)
        }
      } catch {
        if (this.closed) return
        failures = Math.min(6, failures + 1)
        const delay = Math.min(120000, 2000 * 2 ** failures)
        this.status(`Subscription disconnected; retry in ${delay / 1000}s; history fallback`)
        await this.sleep(delay)
      }
    }
  }

  private dispatch(body: Json, config: RealtimeConfig, marker: string): void {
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
          if (!this.closed) this.listener.doorbell(this, config, marker, { panel, partition, device: optString(d, '_id'), time })
        } else if (cameraHint(d) && !this.closed) this.listener.cameraHint(this, marker, panel, optString(d, '_id'), time)
      }
    }
    if (total > 0) this.listener.signals(total, dings, visitors)
  }
}
