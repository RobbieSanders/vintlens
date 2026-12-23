// Local RTSP authentication relay. FFmpeg connects to rtsp://127.0.0.1:<port>/<token> without
// credentials; the relay forwards to the camera and answers Basic/Digest challenges itself,
// so camera credentials never appear on a process command line. Tokens are single use and
// expire quickly; RTSP-over-TCP interleaved media passes through untouched.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, connect, isIP, type Server, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import type { Stream } from '../core/provider'
import { isLocalLanHost } from './ffmpeg'
import { ChunkQueue } from './liveStreams'

const TOKEN_TTL_MS = 30000
const MAX_HEADER = 64 * 1024
const MAX_BODY = 512 * 1024

interface Target { stream: Stream; expires: number }

interface Message { head: string; body: Buffer }

/** Zero-copy chunk-queued parser splitting a byte stream into RTSP messages and interleaved ($) binary frames. */
class RtspParser {
  private queue = new ChunkQueue()
  private stopped = false
  constructor(private readonly onMessage: (m: Message) => void, private readonly onBinary: (b: Buffer) => void, private readonly onError: () => void) {}
  stop(): void { this.stopped = true; this.queue.clear() }
  push(chunk: Buffer): void {
    if (this.stopped) return
    this.queue.push(chunk)
    for (;;) {
      if (this.stopped || !this.queue.length) return
      if (this.queue.peekByte() === 0x24) {
        if (this.queue.length < 4) return
        const size = 4 + this.queue.peekUInt16BE(2)
        if (this.queue.length < size) return
        const frame = this.queue.take(size)
        this.onBinary(frame)
        continue
      }
      const end = this.queue.indexOfCrlfCrlf(MAX_HEADER + 4)
      if (end < 0) { if (this.queue.length > MAX_HEADER) this.onError(); return }
      const headBuf = this.queue.take(end + 4)
      const head = headBuf.toString('latin1', 0, end)
      const length = Number(/\r\ncontent-length:\s*(\d+)/i.exec(head)?.[1] ?? 0)
      if (!Number.isFinite(length) || length < 0 || length > MAX_BODY) { this.onError(); return }
      if (this.queue.length < length) {
        // Put header back ahead of remaining chunks until full body arrives.
        const rest = this.queue.length ? this.queue.take(this.queue.length) : Buffer.alloc(0)
        this.queue.push(headBuf)
        if (rest.length) this.queue.push(rest)
        return
      }
      const body = length > 0 ? this.queue.take(length) : Buffer.alloc(0)
      this.onMessage({ head, body })
    }
  }
}

const digestHash = (alg: 'md5' | 'sha256', value: string): string => createHash(alg).update(value, 'utf8').digest('hex')
const escQuoted = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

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
  let hashAlg: 'md5' | 'sha256' = 'md5'
  if (algorithm) {
    if (/^md5$/i.test(algorithm)) hashAlg = 'md5'
    else if (/^sha-?256$/i.test(algorithm)) hashAlg = 'sha256'
    else return null
  }
  const ha1 = digestHash(hashAlg, `${user}:${realm}:${pass}`), ha2 = digestHash(hashAlg, `${method}:${uri}`)
  const parts = [`username="${escQuoted(user)}"`, `realm="${escQuoted(realm)}"`, `nonce="${escQuoted(nonce)}"`, `uri="${escQuoted(uri)}"`]
  if (qop && qop.split(',').map(s => s.trim()).includes('auth')) {
    const cnonce = randomBytes(8).toString('hex'), count = nc.toString(16).padStart(8, '0')
    parts.push(`response="${digestHash(hashAlg, `${ha1}:${nonce}:${count}:${cnonce}:auth:${ha2}`)}"`, 'qop=auth', `nc=${count}`, `cnonce="${cnonce}"`)
  } else parts.push(`response="${digestHash(hashAlg, `${ha1}:${nonce}:${ha2}`)}"`)
  if (opaque !== undefined) parts.push(`opaque="${escQuoted(opaque)}"`)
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
      const onStartError = (err: Error): void => reject(err)
      server.once('error', onStartError)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', onStartError)
        server.on('error', () => { this.port = 0; this.server = null })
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
    let proxyBase = '', cameraBase = '', cameraHost = '', cameraPort = 554, cameraTls = false
    let challenge: string | null = null
    let nc = 0
    const MAX_BACKLOG_BYTES = 8 * 1024 * 1024
    let playing = false, closed = false, reconnects = 0
    let cameraParser: RtspParser | null = null
    const sent = new Map<string, { message: Message; retried: boolean; answered: boolean }>()
    const fail = (reason: string): void => { if (!playing && cameraHost) this.onFailure?.(cameraHost, reason) }
    const closeAll = (): void => {
      if (closed) return
      closed = true
      cameraParser?.stop()
      fromClient?.stop()
      client.destroy()
      camera?.destroy()
      this.sockets.delete(client)
    }

    const pausedSources = new WeakSet<Socket>()
    const writeWithBackpressure = (dest: Socket, src: Socket | null, data: Buffer): void => {
      if (closed || dest.destroyed || !dest.writable) return
      if (dest.writableLength > MAX_BACKLOG_BYTES) { closeAll(); return }
      if (!dest.write(data) && src && !src.destroyed && !pausedSources.has(src)) {
        pausedSources.add(src)
        src.pause()
        dest.once('drain', () => {
          pausedSources.delete(src)
          if (!closed && !src.destroyed) src.resume()
        })
      }
    }

    // Many embedded RTSP servers close the TCP connection after a 401 or between setup
    // requests; reconnect and resend unanswered requests until playback starts.
    const openCamera = (): void => {
      const socket: Socket = cameraTls
        ? tlsConnect({
            host: cameraHost,
            port: cameraPort,
            // Local LAN NVRs commonly use self-signed certificates; enforce full TLS verification on public hosts.
            rejectUnauthorized: !isLocalLanHost(cameraHost),
            ...(isIP(cameraHost) === 0 ? { servername: cameraHost } : {})
          })
        : connect({ host: cameraHost, port: cameraPort })
      camera = socket
      const parser = new RtspParser(
        message => onCameraMessage(message),
        frame => writeWithBackpressure(client, socket, frame),
        () => { fail('invalid response from camera'); closeAll() }
      )
      cameraParser = parser
      socket.setNoDelay(true)
      socket.setTimeout(15000, () => { this.onEvent?.('camera did not respond'); closeAll() })
      socket.once(cameraTls ? 'secureConnect' : 'connect', () => {
        // Keep an active idle timeout after connect so stalled/half-open cameras don't hang forever.
        socket.setTimeout(30000)
        this.onEvent?.(`camera connected${cameraTls ? ' (TLS)' : ''}${reconnects ? ` (reconnect ${reconnects})` : ''}`)
      })
      socket.on('data', chunk => { if (camera === socket) parser.push(chunk) })
      socket.on('error', (e: NodeJS.ErrnoException) => {
        this.onEvent?.(`camera connection error ${e.code ?? 'unknown'}`)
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
        closeAll()
      })
    }

    const rewrite = (head: string): { method: string; uri: string; lines: string[] } | null => {
      const lines = head.split('\r\n')
      const m = /^([A-Z_]+) (\S+) (RTSP\/1\.0)$/.exec(lines[0])
      if (!m) return null
      let uri = m[2]
      if (uri.startsWith(proxyBase)) {
        const suffix = uri.substring(proxyBase.length)
        if (!suffix) {
          uri = cameraBase
        } else if (suffix.startsWith('/') && cameraBase.includes('?')) {
          const q = cameraBase.indexOf('?')
          const basePath = cameraBase.slice(0, q).replace(/\/+$/, '')
          uri = `${basePath}${suffix}${cameraBase.slice(q)}`
        } else if (suffix.startsWith('/') && cameraBase.endsWith('/')) {
          uri = cameraBase.replace(/\/+$/, '') + suffix
        } else {
          uri = cameraBase + suffix
        }
      } else if (uri !== '*') {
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
        const supported = (h: string): boolean => authorization(h, 'DESCRIBE', cameraBase, target?.username ?? '', target?.password ?? '', 1) !== null
        const preferred = header.find(h => /^digest/i.test(h) && supported(h)) ?? header.find(h => /^basic/i.test(h) && supported(h))
        if (!original.retried && preferred) {
          challenge = preferred
          nc = 0
          original.retried = true
          // A camera that closes after 401 triggers a reconnect and this request is resent.
          if (camera && !camera.destroyed && camera.writable) sendToCamera(original.message)
          return
        }
        if (!preferred) fail('unsupported camera authentication')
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
        cameraTls = parsed.protocol === 'rtsps:'
        if (cameraTls && parsed.searchParams.has('enableSrtp')) parsed.searchParams.delete('enableSrtp')
        parsed.username = ''
        parsed.password = ''
        cameraBase = parsed.toString()
        // Strip IPv6 brackets because net.connect()/tls.connect() expect a bare address (e.g. "fe80::1").
        cameraHost = parsed.hostname.replace(/^\[|\]$/g, '')
        cameraPort = Number(parsed.port || (cameraTls ? 322 : 554))
        // Writes made while connecting are buffered by the socket.
        openCamera()
      }
      sendToCamera(message)
    }, frame => { if (camera) writeWithBackpressure(camera, client, frame) }, closeAll)

    client.on('data', chunk => fromClient.push(chunk))
    client.on('error', closeAll)
    client.on('close', closeAll)
  }
}
