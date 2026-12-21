// Local RTSP authentication relay. FFmpeg connects to rtsp://127.0.0.1:<port>/<token> without
// credentials; the relay forwards to the camera and answers Basic/Digest challenges itself,
// so camera credentials never appear on a process command line. Tokens are single use and
// expire quickly; RTSP-over-TCP interleaved media passes through untouched.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, connect, type Server, type Socket } from 'node:net'
import type { Stream } from '../core/provider'

const TOKEN_TTL_MS = 30000
const MAX_HEADER = 64 * 1024
const MAX_BODY = 512 * 1024

interface Target { stream: Stream; expires: number }

interface Message { head: string; body: Buffer }

/** Splits a byte stream into RTSP messages and interleaved ($) binary frames. */
class RtspParser {
  private buffer: Buffer = Buffer.alloc(0)
  constructor(private readonly onMessage: (m: Message) => void, private readonly onBinary: (b: Buffer) => void, private readonly onError: () => void) {}
  push(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    for (;;) {
      if (!this.buffer.length) return
      if (this.buffer[0] === 0x24) {
        if (this.buffer.length < 4) return
        const size = 4 + this.buffer.readUInt16BE(2)
        if (this.buffer.length < size) return
        const frame = this.buffer.subarray(0, size)
        this.buffer = this.buffer.subarray(size)
        this.onBinary(frame)
        continue
      }
      const end = this.buffer.indexOf('\r\n\r\n')
      if (end < 0) { if (this.buffer.length > MAX_HEADER) this.onError(); return }
      const head = this.buffer.toString('latin1', 0, end)
      const length = Number(/\r\ncontent-length:\s*(\d+)/i.exec(head)?.[1] ?? 0)
      if (!Number.isFinite(length) || length < 0 || length > MAX_BODY) { this.onError(); return }
      if (end + 4 + length > this.buffer.length) return
      const body = Buffer.from(this.buffer.subarray(end + 4, end + 4 + length))
      this.buffer = this.buffer.subarray(end + 4 + length)
      this.onMessage({ head, body })
    }
  }
}

const md5 = (value: string): string => createHash('md5').update(value, 'utf8').digest('hex')

function parseChallenge(header: string): { scheme: 'basic' | 'digest'; params: Record<string, string> } | null {
  const m = /^\s*(basic|digest)\s*(.*)$/i.exec(header)
  if (!m) return null
  const params: Record<string, string> = {}
  for (const p of m[2].matchAll(/([a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/gi)) params[p[1].toLowerCase()] = p[2] ?? p[3]
  return { scheme: m[1].toLowerCase() as 'basic' | 'digest', params }
}

export function authorization(challenge: string, method: string, uri: string, user: string, pass: string, nc: number): string | null {
  const c = parseChallenge(challenge)
  if (!c) return null
  if (c.scheme === 'basic') return 'Basic ' + Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')
  const { realm = '', nonce = '', opaque, qop, algorithm } = c.params
  if (algorithm && !/^md5$/i.test(algorithm)) return null
  const ha1 = md5(`${user}:${realm}:${pass}`), ha2 = md5(`${method}:${uri}`)
  const parts = [`username="${user}"`, `realm="${realm}"`, `nonce="${nonce}"`, `uri="${uri}"`]
  if (qop && qop.split(',').map(s => s.trim()).includes('auth')) {
    const cnonce = randomBytes(8).toString('hex'), count = nc.toString(16).padStart(8, '0')
    parts.push(`response="${md5(`${ha1}:${nonce}:${count}:${cnonce}:auth:${ha2}`)}"`, 'qop=auth', `nc=${count}`, `cnonce="${cnonce}"`)
  } else parts.push(`response="${md5(`${ha1}:${nonce}:${ha2}`)}"`)
  if (opaque !== undefined) parts.push(`opaque="${opaque}"`)
  if (algorithm) parts.push(`algorithm=${algorithm}`)
  return 'Digest ' + parts.join(', ')
}

export class RtspRelay {
  private server: Server | null = null
  private port = 0
  private targets = new Map<string, Target>()
  private sockets = new Set<Socket>()
  /** Development hook: receives RTSP start lines and status lines (never headers). */
  debug: ((line: string) => void) | null = null
  /** Called when a camera could not be set up through the relay (host, reason). */
  onFailure: ((host: string, reason: string) => void) | null = null
  /** The camera refused a session for lack of capacity (host, RTSP status). */
  onRefused: ((host: string, status: string) => void) | null = null
  /** Connection-level events for diagnostics (no addresses or credentials). */
  onEvent: ((line: string) => void) | null = null

  get ready(): boolean { return this.port > 0 }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer(socket => this.accept(socket))
      server.on('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        this.port = typeof address === 'object' && address ? address.port : 0
        this.server = server
        resolve()
      })
    })
  }

  /** One-time local URL for a camera stream. */
  register(stream: Stream): string {
    const now = Date.now()
    for (const [k, t] of this.targets) if (t.expires < now) this.targets.delete(k)
    const token = randomUUID().replace(/-/g, '')
    this.targets.set(token, { stream, expires: now + TOKEN_TTL_MS })
    return `rtsp://127.0.0.1:${this.port}/${token}`
  }

  stop(): void {
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    this.targets.clear()
    this.server?.close()
    this.server = null
    this.port = 0
  }

  private accept(client: Socket): void {
    if (client.remoteAddress !== '127.0.0.1' && client.remoteAddress !== '::ffff:127.0.0.1') { client.destroy(); return }
    this.sockets.add(client)
    client.setNoDelay(true)
    let camera: Socket | null = null
    let target: Stream | null = null
    let proxyBase = '', cameraBase = '', cameraHost = '', cameraPort = 554
    let challenge: string | null = null
    let nc = 0
    let playing = false, closed = false, reconnects = 0
    const sent = new Map<string, { message: Message; retried: boolean; answered: boolean }>()
    const fail = (reason: string): void => { if (!playing && cameraHost) this.onFailure?.(cameraHost, reason) }
    const closeAll = (): void => { if (closed) return; closed = true; client.destroy(); camera?.destroy(); this.sockets.delete(client) }

    // Many embedded RTSP servers close the TCP connection after a 401 or between setup
    // requests; reconnect and resend unanswered requests until playback starts.
    const openCamera = (): void => {
      const socket = connect({ host: cameraHost, port: cameraPort })
      camera = socket
      const parser = new RtspParser(message => onCameraMessage(message), frame => { if (!closed && !client.destroyed && client.writable) client.write(frame) }, () => { fail('invalid response from camera'); closeAll() })
      socket.setNoDelay(true)
      socket.setTimeout(15000, () => { fail('camera did not respond'); closeAll() })
      socket.once('connect', () => { socket.setTimeout(0); this.onEvent?.(`camera connected${reconnects ? ` (reconnect ${reconnects})` : ''}`) })
      socket.on('data', chunk => { if (camera === socket) parser.push(chunk) })
      socket.on('error', (e: NodeJS.ErrnoException) => {
        this.onEvent?.(`camera connection error ${e.code ?? 'unknown'}`)
        if (camera === socket && !playing && reconnects >= 2) fail(`connection error (${e.code ?? 'unknown'})`)
      })
      socket.on('close', () => {
        if (camera !== socket || closed) return
        this.onEvent?.(playing ? 'camera closed the connection' : 'camera closed the connection before playback')
        const pending = [...sent.values()].filter(s => !s.answered)
        if (!playing && pending.length && reconnects < 2) {
          reconnects++
          openCamera()
          // Nonces may be per connection: allow one more challenge on the new connection.
          for (const p of pending) { p.retried = false; sendToCamera(p.message) }
          return
        }
        fail('camera closed the connection during setup')
        closeAll()
      })
    }

    const rewrite = (head: string): { method: string; uri: string; lines: string[] } | null => {
      const lines = head.split('\r\n')
      const m = /^([A-Z_]+) (\S+) (RTSP\/1\.0)$/.exec(lines[0])
      if (!m) return null
      let uri = m[2]
      if (uri.startsWith(proxyBase)) uri = cameraBase + uri.substring(proxyBase.length)
      else if (uri !== '*') {
        // Cameras often describe themselves with a different address than the one advertised in their stream URL.
        // returned (e.g. panel vs camera IP). The URI is only request text; it always goes
        // to the same camera connection, so any rtsp:// URI is forwarded unchanged.
        if (!/^rtsps?:\/\//i.test(uri)) return null
      }
      lines[0] = `${m[1]} ${uri} ${m[3]}`
      return { method: m[1], uri, lines: lines.filter(l => !/^authorization:/i.test(l)) }
    }

    const sendToCamera = (message: Message): void => {
      const r = rewrite(message.head)
      if (!r) {
        const method = /^([A-Z_]+) /.exec(message.head)?.[1] ?? 'request'
        this.onEvent?.(`${method} for an unexpected address refused`)
        fail(`unexpected ${method} address`)
        closeAll()
        return
      }
      const lines = [...r.lines]
      if (challenge && target) {
        const value = authorization(challenge, r.method, r.uri, target.username, target.password, ++nc)
        if (value) lines.push(`Authorization: ${value}`)
      }
      const cseq = /\r\ncseq:\s*(\d+)/i.exec(message.head)?.[1]
      if (cseq) sent.set(cseq, { message, retried: sent.get(cseq)?.retried ?? false, answered: false })
      this.debug?.('> ' + lines[0] + (challenge ? ' [auth]' : ''))
      if (!closed && camera && !camera.destroyed && camera.writable) {
        camera.write(Buffer.concat([Buffer.from(lines.join('\r\n') + '\r\n\r\n', 'latin1'), message.body]))
      }
    }

    const onCameraMessage = (message: Message): void => {
      const status = /^RTSP\/1\.0 (\d{3})/.exec(message.head)?.[1]
      this.debug?.('< ' + message.head.split('\r\n')[0])
      const cseq = /\r\ncseq:\s*(\d+)/i.exec(message.head)?.[1]
      const original = cseq ? sent.get(cseq) : undefined
      if (status === '401' && original) {
        const header = [...message.head.matchAll(/\r\nwww-authenticate:\s*([^\r\n]+)/gi)].map(m => m[1])
        const preferred = header.find(h => /^digest/i.test(h)) ?? header.find(h => /^basic/i.test(h))
        if (!original.retried && preferred) {
          challenge = preferred
          nc = 0
          original.retried = true
          // A camera that closes after 401 triggers a reconnect and this request is resent.
          if (camera && !camera.destroyed && camera.writable) sendToCamera(original.message)
          return
        }
        fail(preferred ? 'camera rejected the credentials' : 'unsupported camera authentication')
      }
      if (status === '453' || status === '503') this.onRefused?.(cameraHost, status)
      if (original) original.answered = true
      if (cseq && status !== '401') sent.delete(cseq)
      if (status === '200' && /^RTSP\/1\.0/.test(message.head) && original && /^PLAY /.test(original.message.head)) playing = true
      if (!closed && !client.destroyed && client.writable) {
        client.write(Buffer.concat([Buffer.from(message.head + '\r\n\r\n', 'latin1'), message.body]))
      }
    }

    const fromClient = new RtspParser(message => {
      if (!target) {
        const uri = /^[A-Z_]+ (\S+) RTSP\/1\.0/.exec(message.head)?.[1] ?? ''
        const token = /^rtsp:\/\/127\.0\.0\.1:\d+\/([0-9a-f]{32})/.exec(uri)?.[1]
        const entry = token ? this.targets.get(token) : undefined
        // Single use: the token is consumed by the first connection.
        if (!token || !entry || entry.expires < Date.now()) { this.onEvent?.(token ? 'expired or reused relay token refused' : 'request without relay token refused'); closeAll(); return }
        this.targets.delete(token)
        target = entry.stream
        proxyBase = `rtsp://127.0.0.1:${this.port}/${token}`
        const parsed = new URL(target.address)
        cameraBase = target.address
        cameraHost = parsed.hostname
        cameraPort = Number(parsed.port || 554)
        // Writes made while connecting are buffered by the socket.
        openCamera()
      }
      sendToCamera(message)
    }, frame => { if (!closed && camera && !camera.destroyed && camera.writable) camera.write(frame) }, closeAll)

    client.on('data', chunk => fromClient.push(chunk))
    client.on('error', closeAll)
    client.on('close', closeAll)
  }
}
