// Zero-dependency RFC 6455 WebSocket subscriber for UniFi Protect Integration API v1
// real-time events (/proxy/protect/integration/v1/subscribe/events) over local LAN TLS.
import { createHash, randomBytes } from 'node:crypto'
import { connect as netConnect, isIP, type Socket } from 'node:net'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'
import { inflateSync } from 'node:zlib'
import { mapUniFiEventKind, sanitizeApiKey } from './client'

export interface UniFiWsCallbacks {
  onStatus(status: string): void
  onEvent(event: { id: string; cameraId: string; kind: string; time: number; alertKeySuffix?: string }): void
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_FRAME_BYTES = 2 * 1024 * 1024
const MAX_CONTROL_BYTES = 125

/** Builds an RFC 6455 masked client frame (enforcing the 125-byte cap on control frames). */
export function buildMaskedWsFrame(opcode: number, payload: Buffer): Buffer {
  const isControl = (opcode & 0x08) !== 0
  const body = isControl && payload.length > MAX_CONTROL_BYTES ? payload.subarray(0, MAX_CONTROL_BYTES) : payload
  const mask = randomBytes(4)
  const len = body.length
  let header: Buffer
  if (len < 126) {
    header = Buffer.alloc(6)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 0x80 | len
    mask.copy(header, 2)
  } else if (len <= 0xffff) {
    header = Buffer.alloc(8)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 0x80 | 126
    header.writeUInt16BE(len, 2)
    mask.copy(header, 4)
  } else {
    header = Buffer.alloc(14)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 0x80 | 127
    header.writeBigUInt64BE(BigInt(len), 2)
    mask.copy(header, 10)
  }
  const masked = Buffer.allocUnsafe(len)
  for (let i = 0; i < len; i++) masked[i] = body[i] ^ mask[i & 3]
  return Buffer.concat([header, masked])
}

/** Sanitizes socket/network error messages so raw LAN IP:port never leaks into status logs. */
function safeWsReason(err: unknown): string {
  const code = (err as NodeJS.ErrnoException)?.code
  if (code) return code
  const msg = err instanceof Error ? err.message : 'Disconnected'
  return msg
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[host]')
    .replace(/\[?[0-9a-f:]{3,}\]?(?::\d+)?/gi, m => (m.includes(':') ? '[host]' : m))
    .slice(0, 80)
}

/**
 * Decodes a UniFi Protect classic `/proxy/protect/ws/updates` binary packet (two 8-byte-framed
 * JSON blocks: action header + event payload, optionally zlib-compressed).
 */
export function decodeProtectUpdatePacket(packet: Buffer): { id: string; cameraId: string; kind: string; time: number } | null {
  const readBlock = (offset: number): { json: Record<string, unknown>; next: number } | null => {
    if (offset + 8 > packet.length) return null
    const format = packet[offset + 1]
    const deflated = packet[offset + 2]
    const size = packet.readUInt32BE(offset + 4)
    if (format !== 1 || size <= 0 || size > MAX_FRAME_BYTES || offset + 8 + size > packet.length) return null
    let raw: Buffer = packet.subarray(offset + 8, offset + 8 + size)
    if (deflated === 1) {
      try { raw = inflateSync(raw, { maxOutputLength: MAX_FRAME_BYTES }) } catch { return null }
    }
    try {
      const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
      return parsed && typeof parsed === 'object' ? { json: parsed, next: offset + 8 + size } : null
    } catch {
      return null
    }
  }
  const head = readBlock(0)
  if (!head) return null
  const action = typeof head.json.action === 'string' ? head.json.action.toLowerCase() : ''
  const modelKey = typeof head.json.modelKey === 'string' ? head.json.modelKey.toLowerCase() : ''
  if ((action !== 'add' && action !== 'update') || modelKey !== 'event') return null
  const body = readBlock(head.next)
  if (!body) return null
  const id = typeof head.json.id === 'string' ? head.json.id : typeof body.json.id === 'string' ? body.json.id : ''
  const cameraId = typeof body.json.camera === 'string' ? body.json.camera : typeof body.json.device === 'string' ? body.json.device : ''
  const eventType = typeof body.json.type === 'string' ? body.json.type : ''
  const kind = mapUniFiEventKind(eventType, body.json.smartDetectTypes)
  const time = typeof body.json.start === 'number' && Number.isFinite(body.json.start) ? body.json.start : Date.now()
  if (!id || !cameraId || !kind) return null
  return { id, cameraId, kind, time }
}

/** Classic local-account WebSocket subscriber for `/proxy/protect/ws/updates` binary push events. */
export class UniFiLocalUpdatesSubscriber {
  private closed = false
  private socket: Socket | null = null
  private wake: (() => void) | null = null
  private pingTimer: NodeJS.Timeout | null = null
  private readonly dedup = new EventDeduplicator()

  constructor(
    private readonly baseUrl: URL,
    private readonly getSession: () => Promise<{ cookie: string; lastUpdateId: string; certFingerprint: string }>,
    private readonly callbacks: UniFiWsCallbacks
  ) {}

  start(): void { void this.loop() }
  wakeNow(): void { if (!this.closed) this.wake?.() }

  close(): void {
    this.closed = true
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null }
    this.socket?.destroy()
    this.socket = null
    this.wake?.()
  }

  private sleep(ms: number): Promise<void> {
    if (this.closed) return Promise.resolve()
    return new Promise(resolve => {
      const t = setTimeout(() => { this.wake = null; resolve() }, ms)
      this.wake = () => { clearTimeout(t); this.wake = null; resolve() }
    })
  }

  private async loop(): Promise<void> {
    let failures = 0
    while (!this.closed) {
      const started = Date.now()
      try {
        this.callbacks.onStatus('Connecting to UniFi Protect local push events')
        const sess = await this.getSession()
        if (this.closed) return
        await this.connectOnce(sess)
        if (Date.now() - started >= 10000) failures = 0
        else failures = Math.min(6, failures + 1)
        if (!this.closed) {
          const base = failures === 0 ? 1500 : Math.min(60000, 1500 * (1 << failures))
          const jitter = Math.round(base * (0.8 + Math.random() * 0.4))
          await this.sleep(jitter)
        }
      } catch (err) {
        if (this.closed) return
        const rawMsg = err instanceof Error ? err.message : 'Disconnected'
        if (rawMsg.startsWith('SESSION_EXPIRED:')) {
          this.callbacks.onStatus('SESSION_EXPIRED: UniFi Protect local session rejected; renew in Settings')
          await this.sleep(60000)
          continue
        }
        failures = Math.min(6, failures + 1)
        const base = Math.min(60000, 2000 * (1 << failures))
        const jitter = Math.round(base * (0.8 + Math.random() * 0.4))
        this.callbacks.onStatus(`UniFi local push disconnected (${safeWsReason(err)}); retrying in ${Math.round(jitter / 1000)}s`)
        await this.sleep(jitter)
      }
    }
  }

  private connectOnce(sess: { cookie: string; lastUpdateId: string; certFingerprint: string }): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!sess.cookie || /[\r\n]/.test(sess.cookie)) { reject(new Error('SESSION_EXPIRED: missing cookie')); return }
      const isHttps = this.baseUrl.protocol === 'https:'
      const port = this.baseUrl.port ? Number(this.baseUrl.port) : (isHttps ? 443 : 80)
      const bareHost = this.baseUrl.hostname.replace(/^\[|\]$/g, '')
      const wsKey = randomBytes(16).toString('base64')
      const expectedAccept = createHash('sha1').update(wsKey + WS_GUID).digest('base64')
      const path = sess.lastUpdateId
        ? `/proxy/protect/ws/updates?lastUpdateId=${encodeURIComponent(sess.lastUpdateId)}`
        : '/proxy/protect/ws/updates'

      let upgraded = false, buf = Buffer.alloc(0), settled = false, awaitingPong = false
      let fragOpcode = 0, fragChunks: Buffer[] = [], fragBytes = 0
      const done = (err?: Error): void => {
        if (settled) return
        settled = true
        if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null }
        if (this.socket === socket) this.socket = null
        if (!socket.destroyed) socket.destroy()
        if (err) reject(err)
        else resolve()
      }

      const socket: Socket = isHttps
        ? tlsConnect({ host: bareHost, port, rejectUnauthorized: false, ...(isIP(bareHost) === 0 ? { servername: bareHost } : {}) })
        : netConnect({ host: bareHost, port })
      this.socket = socket
      socket.setTimeout(30000)
      socket.on('timeout', () => done(new Error('timeout')))
      socket.on('error', err => done(err))
      socket.on('close', () => done(this.closed ? undefined : new Error('connection closed')))

      const onConnect = (): void => {
        if (this.closed) { done(); return }
        if (isHttps && sess.certFingerprint) {
          const actualFp = (socket as TLSSocket).getPeerCertificate?.(false)?.fingerprint256 ?? ''
          if (!actualFp || actualFp.toUpperCase() !== sess.certFingerprint.toUpperCase()) {
            done(new Error('SESSION_EXPIRED: UniFi Console TLS certificate changed'))
            return
          }
        }
        socket.write([
          `GET ${path} HTTP/1.1`,
          `Host: ${this.baseUrl.host}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Sec-WebSocket-Version: 13',
          `Cookie: ${sess.cookie}`,
          '',
          ''
        ].join('\r\n'))
      }
      if (isHttps) socket.once('secureConnect', onConnect)
      else socket.once('connect', onConnect)

      const dispatchBinary = (payload: Buffer): void => {
        const parsed = decodeProtectUpdatePacket(payload)
        if (!parsed || this.closed) return
        const decision = this.dedup.accept(parsed)
        if (!decision.emit) return
        this.callbacks.onEvent({ ...parsed, ...(decision.suffix ? { alertKeySuffix: decision.suffix } : {}) })
      }

      const processFrames = (): void => {
        for (;;) {
          if (buf.length < 2) return
          const b0 = buf[0], b1 = buf[1]
          const fin = (b0 & 0x80) !== 0, opcode = b0 & 0x0f, masked = (b1 & 0x80) !== 0
          let len = b1 & 0x7f, offset = 2
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); offset = 4 }
          else if (len === 127) {
            if (buf.length < 10) return
            const bigLen = Number(buf.readBigUInt64BE(2))
            if (!Number.isFinite(bigLen) || bigLen > MAX_FRAME_BYTES) { done(new Error('frame too large')); return }
            len = bigLen; offset = 10
          }
          const maskLen = masked ? 4 : 0
          if (buf.length < offset + maskLen + len) return
          const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len))
          if (masked) {
            const maskKey = buf.subarray(offset, offset + 4)
            for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3]
          }
          buf = buf.subarray(offset + maskLen + len)
          if (opcode === 0x8) { done(); return }
          if (opcode === 0x9) {
            if (payload.length > MAX_CONTROL_BYTES) { done(new Error('invalid control frame')); return }
            if (!socket.destroyed && socket.writable) socket.write(buildMaskedWsFrame(0xA, payload))
            continue
          }
          if (opcode === 0xA) { awaitingPong = false; continue }
          if (opcode === 0x2 || opcode === 0x1) {
            if (fin) { fragOpcode = 0; fragChunks = []; fragBytes = 0; if (opcode === 0x2) dispatchBinary(payload) }
            else { fragOpcode = opcode; fragChunks = [payload]; fragBytes = payload.length }
          } else if (opcode === 0x0 && fragOpcode) {
            fragBytes += payload.length
            if (fragBytes > MAX_FRAME_BYTES) { done(new Error('frame too large')); return }
            fragChunks.push(payload)
            if (fin) {
              const assembled = Buffer.concat(fragChunks, fragBytes)
              const kind = fragOpcode
              fragOpcode = 0; fragChunks = []; fragBytes = 0
              if (kind === 0x2) dispatchBinary(assembled)
            }
          }
        }
      }

      socket.on('data', (chunk: Buffer) => {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
        if (!upgraded) {
          const headEnd = buf.indexOf('\r\n\r\n')
          if (headEnd < 0) { if (buf.length > 16384) done(new Error('invalid upgrade response')); return }
          const head = buf.subarray(0, headEnd).toString('latin1')
          buf = buf.subarray(headEnd + 4)
          const status = /^HTTP\/1\.1\s+(\d{3})/i.exec(head)?.[1]
          const accept = /\r\nsec-websocket-accept:\s*([^\r\n]+)/i.exec(head)?.[1]?.trim()
          if (status === '401' || status === '403') { done(new Error(`SESSION_EXPIRED: HTTP ${status}`)); return }
          if (status !== '101' || accept !== expectedAccept) { done(new Error(`HTTP ${status ?? 'error'}`)); return }
          upgraded = true
          socket.setTimeout(0)
          this.callbacks.onStatus('Connected to UniFi Protect local push events')
          this.pingTimer = setInterval(() => {
            if (awaitingPong) { done(new Error('ping timeout')); return }
            awaitingPong = true
            if (!socket.destroyed && socket.writable) socket.write(buildMaskedWsFrame(0x9, Buffer.alloc(0)))
          }, 25000)
          this.pingTimer.unref?.()
        }
        processFrames()
      })
    })
  }
}
export function parseIntegrationEventMessage(text: string): { id: string; cameraId: string; kind: string; time: number } | null {
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
  const action = typeof msg.type === 'string' ? msg.type.toLowerCase() : ''
  if (action !== 'add' && action !== 'update') return null
  const item = (msg.item && typeof msg.item === 'object' ? msg.item : null) as Record<string, unknown> | null
  if (!item) return null
  const modelKey = typeof item.modelKey === 'string' ? item.modelKey.toLowerCase() : ''
  if (modelKey && modelKey !== 'event') return null

  const id = typeof item.id === 'string' ? item.id : ''
  const cameraId = typeof item.device === 'string' ? item.device : typeof item.camera === 'string' ? item.camera : ''
  const eventType = typeof item.type === 'string' ? item.type : ''
  const kind = mapUniFiEventKind(eventType, item.smartDetectTypes)
  const time = typeof item.start === 'number' && Number.isFinite(item.start) ? item.start : Date.now()
  if (!id || !cameraId || !kind) return null
  return { id, cameraId, kind, time }
}

const KIND_RANK: Record<string, number> = {
  'Motion detected': 1,
  'Animal seen': 2,
  'Vehicle seen': 2,
  'Person seen': 3,
  'Person lingering': 4,
  'Doorbell pressed': 5
}

/** Deduplicates `add` + `update` frames while allowing upgrades (e.g. Motion -> Person seen). */
export class EventDeduplicator {
  private readonly seen = new Map<string, string>()

  accept(ev: { id: string; kind: string }): { emit: boolean; suffix?: string } {
    const prev = this.seen.get(ev.id)
    if (!prev) {
      this.seen.set(ev.id, ev.kind)
      if (this.seen.size > 250) this.seen.delete(this.seen.keys().next().value!)
      return { emit: true }
    }
    if (prev === ev.kind) return { emit: false }
    if ((KIND_RANK[ev.kind] ?? 0) > (KIND_RANK[prev] ?? 0)) {
      this.seen.set(ev.id, ev.kind)
      return { emit: true, suffix: ev.kind }
    }
    return { emit: false }
  }
}

export class UniFiEventsSubscriber {
  private closed = false
  private socket: Socket | null = null
  private wake: (() => void) | null = null
  private pingTimer: NodeJS.Timeout | null = null
  private readonly dedup = new EventDeduplicator()
  private readonly getApiKey: () => string
  private readonly getCertFingerprint: () => string

  constructor(
    private readonly baseUrl: URL,
    apiKeyOrGetter: string | (() => string),
    private readonly callbacks: UniFiWsCallbacks,
    getCertFingerprint?: () => string
  ) {
    this.getApiKey = typeof apiKeyOrGetter === 'function' ? apiKeyOrGetter : () => apiKeyOrGetter
    this.getCertFingerprint = getCertFingerprint ?? (() => '')
  }

  start(): void { void this.loop() }

  /** Wakes a sleeping subscriber immediately (e.g. after API key renewal). */
  wakeNow(): void { if (!this.closed) this.wake?.() }

  close(): void {
    this.closed = true
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null }
    this.socket?.destroy()
    this.socket = null
    this.wake?.()
  }

  private sleep(ms: number): Promise<void> {
    if (this.closed) return Promise.resolve()
    return new Promise(resolve => {
      const t = setTimeout(() => { this.wake = null; resolve() }, ms)
      this.wake = () => { clearTimeout(t); this.wake = null; resolve() }
    })
  }

  private async loop(): Promise<void> {
    let failures = 0
    while (!this.closed) {
      const started = Date.now()
      try {
        this.callbacks.onStatus('Connecting to UniFi Protect real-time events')
        await this.connectOnce()
        // Only reset failure count if the connection actually stayed healthy for >= 10 s;
        // always apply jittered backoff even on clean server Close (0x8) to prevent 0 ms storms.
        if (Date.now() - started >= 10000) failures = 0
        else failures = Math.min(6, failures + 1)
        if (!this.closed) {
          const base = failures === 0 ? 1500 : Math.min(60000, 1500 * (1 << failures))
          const jitter = Math.round(base * (0.8 + Math.random() * 0.4))
          this.callbacks.onStatus(`UniFi events closed; reconnecting in ${Math.round(jitter / 1000)}s`)
          await this.sleep(jitter)
        }
      } catch (err) {
        if (this.closed) return
        const rawMsg = err instanceof Error ? err.message : 'Disconnected'
        if (rawMsg.startsWith('SESSION_EXPIRED:')) {
          this.callbacks.onStatus('SESSION_EXPIRED: UniFi Protect API Key rejected; renew in Settings')
          await this.sleep(60000)
          continue
        }
        failures = Math.min(6, failures + 1)
        const base = Math.min(60000, 2000 * (1 << failures))
        const jitter = Math.round(base * (0.8 + Math.random() * 0.4))
        this.callbacks.onStatus(`UniFi events disconnected (${safeWsReason(err)}); retrying in ${Math.round(jitter / 1000)}s`)
        await this.sleep(jitter)
      }
    }
  }

  private sendFrame(socket: Socket, opcode: number, payload: Buffer): void {
    if (socket.destroyed || !socket.writable) return
    socket.write(buildMaskedWsFrame(opcode, payload))
  }

  private connectOnce(): Promise<void> {
    return new Promise((resolve, reject) => {
      let apiKey: string
      try {
        apiKey = sanitizeApiKey(this.getApiKey())
      } catch (e) {
        reject(e)
        return
      }
      if (!apiKey) {
        reject(new Error('SESSION_EXPIRED: UniFi Protect API Key missing'))
        return
      }

      const isHttps = this.baseUrl.protocol === 'https:'
      const port = this.baseUrl.port ? Number(this.baseUrl.port) : (isHttps ? 443 : 80)
      const bareHost = this.baseUrl.hostname.replace(/^\[|\]$/g, '')
      const wsKey = randomBytes(16).toString('base64')
      const expectedAccept = createHash('sha1').update(wsKey + WS_GUID).digest('base64')
      const path = '/proxy/protect/integration/v1/subscribe/events'

      let upgraded = false
      let buf = Buffer.alloc(0)
      let settled = false
      let awaitingPong = false
      let fragOpcode = 0
      let fragChunks: Buffer[] = []
      let fragBytes = 0

      const done = (err?: Error): void => {
        if (settled) return
        settled = true
        if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null }
        if (this.socket === socket) this.socket = null
        if (!socket.destroyed) socket.destroy()
        if (err) reject(err)
        else resolve()
      }

      const socket: Socket = isHttps
        ? tlsConnect({ host: bareHost, port, rejectUnauthorized: false, ...(isIP(bareHost) === 0 ? { servername: bareHost } : {}) })
        : netConnect({ host: bareHost, port })
      this.socket = socket

      socket.setTimeout(30000)
      socket.on('timeout', () => done(new Error('timeout')))
      socket.on('error', err => done(err))
      socket.on('close', () => done(this.closed ? undefined : new Error('connection closed')))

      const onConnect = (): void => {
        if (this.closed) { done(); return }
        if (isHttps) {
          const expectedFp = this.getCertFingerprint().trim()
          if (expectedFp) {
            const actualFp = (socket as TLSSocket).getPeerCertificate?.(false)?.fingerprint256 ?? ''
            if (!actualFp || actualFp.toUpperCase() !== expectedFp.toUpperCase()) {
              done(new Error('SESSION_EXPIRED: UniFi Console TLS certificate changed'))
              return
            }
          }
        }
        const req = [
          `GET ${path} HTTP/1.1`,
          `Host: ${this.baseUrl.host}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Sec-WebSocket-Version: 13',
          `X-API-KEY: ${apiKey}`,
          '',
          ''
        ].join('\r\n')
        socket.write(req)
      }
      if (isHttps) socket.once('secureConnect', onConnect)
      else socket.once('connect', onConnect)

      const dispatchText = (payload: Buffer): void => {
        const parsed = parseIntegrationEventMessage(payload.toString('utf8'))
        if (!parsed || this.closed) return
        const decision = this.dedup.accept(parsed)
        if (!decision.emit) return
        this.callbacks.onEvent({ ...parsed, ...(decision.suffix ? { alertKeySuffix: decision.suffix } : {}) })
      }

      const processFrames = (): void => {
        for (;;) {
          if (buf.length < 2) return
          const b0 = buf[0], b1 = buf[1]
          const fin = (b0 & 0x80) !== 0
          const opcode = b0 & 0x0f
          const masked = (b1 & 0x80) !== 0
          let len = b1 & 0x7f
          let offset = 2
          if (len === 126) {
            if (buf.length < 4) return
            len = buf.readUInt16BE(2)
            offset = 4
          } else if (len === 127) {
            if (buf.length < 10) return
            const bigLen = Number(buf.readBigUInt64BE(2))
            if (!Number.isFinite(bigLen) || bigLen > MAX_FRAME_BYTES) { done(new Error('frame too large')); return }
            len = bigLen
            offset = 10
          }
          const maskLen = masked ? 4 : 0
          if (buf.length < offset + maskLen + len) return
          const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len))
          if (masked) {
            const maskKey = buf.subarray(offset, offset + 4)
            for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3]
          }
          buf = buf.subarray(offset + maskLen + len)

          // Control frames (Close 0x8, Ping 0x9, Pong 0xA) can interleave mid-fragment and must be <= 125 bytes.
          if (opcode === 0x8) { done(); return }
          if (opcode === 0x9) {
            if (payload.length > MAX_CONTROL_BYTES) { done(new Error('invalid control frame')); return }
            this.sendFrame(socket, 0xA, payload)
            continue
          }
          if (opcode === 0xA) { awaitingPong = false; continue }

          // Data frames (Text 0x1, Binary 0x2, Continuation 0x0) with full RFC 6455 fragmentation support.
          if (opcode === 0x1 || opcode === 0x2) {
            if (fin) {
              fragOpcode = 0; fragChunks = []; fragBytes = 0
              if (opcode === 0x1) dispatchText(payload)
            } else {
              fragOpcode = opcode
              fragChunks = [payload]
              fragBytes = payload.length
              if (fragBytes > MAX_FRAME_BYTES) { done(new Error('frame too large')); return }
            }
          } else if (opcode === 0x0 && fragOpcode) {
            fragBytes += payload.length
            if (fragBytes > MAX_FRAME_BYTES) { done(new Error('frame too large')); return }
            fragChunks.push(payload)
            if (fin) {
              const assembled = Buffer.concat(fragChunks, fragBytes)
              const kind = fragOpcode
              fragOpcode = 0; fragChunks = []; fragBytes = 0
              if (kind === 0x1) dispatchText(assembled)
            }
          }
        }
      }

      socket.on('data', (chunk: Buffer) => {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
        if (!upgraded) {
          const headEnd = buf.indexOf('\r\n\r\n')
          if (headEnd < 0) {
            if (buf.length > 16384) done(new Error('invalid upgrade response'))
            return
          }
          const head = buf.subarray(0, headEnd).toString('latin1')
          buf = buf.subarray(headEnd + 4)
          const status = /^HTTP\/1\.1\s+(\d{3})/i.exec(head)?.[1]
          const accept = /\r\nsec-websocket-accept:\s*([^\r\n]+)/i.exec(head)?.[1]?.trim()
          if (status === '401' || status === '403') {
            done(new Error(`SESSION_EXPIRED: HTTP ${status}`))
            return
          }
          if (status !== '101' || accept !== expectedAccept) {
            done(new Error(`HTTP ${status ?? 'error'}`))
            return
          }
          upgraded = true
          socket.setTimeout(0)
          this.callbacks.onStatus('Connected to UniFi Protect real-time events')
          this.pingTimer = setInterval(() => {
            if (awaitingPong) { done(new Error('ping timeout')); return }
            awaitingPong = true
            this.sendFrame(socket, 0x9, Buffer.alloc(0))
          }, 25000)
          this.pingTimer.unref?.()
        }
        processFrames()
      })
    })
  }
}
