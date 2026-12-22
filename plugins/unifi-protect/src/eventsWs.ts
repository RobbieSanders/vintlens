// Zero-dependency RFC 6455 WebSocket subscriber for UniFi Protect Integration API v1
// real-time events (/proxy/protect/integration/v1/subscribe/events) over local LAN TLS.
import { createHash, randomBytes } from 'node:crypto'
import { connect as netConnect, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { mapUniFiEventKind } from './client'

export interface UniFiWsCallbacks {
  onStatus(status: string): void
  onEvent(event: { id: string; cameraId: string; kind: string; time: number }): void
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/** Parses a Protect Integration API v1 WebSocket JSON message into an ArgusView event (or null). */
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

export class UniFiEventsSubscriber {
  private closed = false
  private socket: Socket | null = null
  private wake: (() => void) | null = null
  private pingTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly baseUrl: URL,
    private readonly apiKey: string,
    private readonly callbacks: UniFiWsCallbacks
  ) {}

  start(): void { void this.loop() }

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
      try {
        this.callbacks.onStatus('Connecting to UniFi Protect real-time events')
        await this.connectOnce()
        failures = 0
      } catch (err) {
        if (this.closed) return
        failures = Math.min(6, failures + 1)
        const delay = Math.min(60000, 2000 * (1 << failures))
        const msg = err instanceof Error ? err.message : 'Disconnected'
        this.callbacks.onStatus(`UniFi events disconnected (${msg}); retrying in ${delay / 1000}s`)
        await this.sleep(delay)
      }
    }
  }

  private sendFrame(socket: Socket, opcode: number, payload: Buffer): void {
    if (socket.destroyed || !socket.writable) return
    const mask = randomBytes(4)
    const len = payload.length
    let header: Buffer
    if (len < 126) {
      header = Buffer.alloc(6)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | len
      mask.copy(header, 2)
    } else {
      header = Buffer.alloc(8)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 126
      header.writeUInt16BE(len, 2)
      mask.copy(header, 4)
    }
    const masked = Buffer.allocUnsafe(len)
    for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3]
    socket.write(Buffer.concat([header, masked]))
  }

  private connectOnce(): Promise<void> {
    return new Promise((resolve, reject) => {
      const isHttps = this.baseUrl.protocol === 'https:'
      const port = this.baseUrl.port ? Number(this.baseUrl.port) : (isHttps ? 443 : 80)
      const wsKey = randomBytes(16).toString('base64')
      const expectedAccept = createHash('sha1').update(wsKey + WS_GUID).digest('base64')
      const path = '/proxy/protect/integration/v1/subscribe/events'

      let upgraded = false
      let buf = Buffer.alloc(0)
      let settled = false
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
        ? tlsConnect({ host: this.baseUrl.hostname, port, rejectUnauthorized: false })
        : netConnect({ host: this.baseUrl.hostname, port })
      this.socket = socket

      socket.setTimeout(30000)
      socket.on('timeout', () => done(new Error('timeout')))
      socket.on('error', err => done(err))
      socket.on('close', () => done(this.closed ? undefined : new Error('connection closed')))

      const onConnect = (): void => {
        if (this.closed) { done(); return }
        const req = [
          `GET ${path} HTTP/1.1`,
          `Host: ${this.baseUrl.host}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Sec-WebSocket-Version: 13',
          `X-API-KEY: ${this.apiKey}`,
          '',
          ''
        ].join('\r\n')
        socket.write(req)
      }
      if (isHttps) socket.once('secureConnect', onConnect)
      else socket.once('connect', onConnect)

      const processFrames = (): void => {
        for (;;) {
          if (buf.length < 2) return
          const b0 = buf[0], b1 = buf[1]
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
            if (!Number.isFinite(bigLen) || bigLen > 2 * 1024 * 1024) { done(new Error('frame too large')); return }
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

          if (opcode === 0x8) { done(); return } // Close
          if (opcode === 0x9) { this.sendFrame(socket, 0xA, payload); continue } // Ping -> Pong
          if (opcode === 0x1) { // Text frame
            const parsed = parseIntegrationEventMessage(payload.toString('utf8'))
            if (parsed && !this.closed) this.callbacks.onEvent(parsed)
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
          if (status !== '101' || accept !== expectedAccept) {
            done(new Error(`HTTP ${status ?? 'error'}`))
            return
          }
          upgraded = true
          socket.setTimeout(0)
          this.callbacks.onStatus('Connected to UniFi Protect real-time events')
          this.pingTimer = setInterval(() => this.sendFrame(socket, 0x9, Buffer.alloc(0)), 25000)
          this.pingTimer.unref?.()
        }
        processFrames()
      })
    })
  }
}
