// Local HTTP(S) authentication relay for FFmpeg inputs (Home Assistant Bearer tokens,
// authenticated MJPEG / HLS cameras). FFmpeg connects to http://127.0.0.1:<port>/<token>
// with zero credentials on the process command line; the relay injects Authorization and
// custom headers while streaming the response directly back.
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { Readable } from 'node:stream'
import type { Stream } from '../core/provider'

const INITIAL_TTL_MS = 30000
const ACTIVE_TTL_MS = 120000
const MAX_TARGETS = 64

interface Target {
  baseUrl: URL
  headers: Record<string, string>
  expires: number
}

function sanitizeHeaders(stream: Stream): Record<string, string> {
  const out: Record<string, string> = {}
  if (stream.headers) {
    for (const [rawKey, rawVal] of Object.entries(stream.headers)) {
      const k = rawKey.trim()
      if (!k || /[\r\n:]/.test(k)) continue
      const v = String(rawVal ?? '').replace(/[\r\n]+/g, ' ').trim()
      if (v) out[k] = v
    }
  }
  if ((stream.username || stream.password) && !Object.keys(out).some(k => k.toLowerCase() === 'authorization')) {
    out.Authorization = 'Basic ' + Buffer.from(`${stream.username}:${stream.password}`, 'utf8').toString('base64')
  }
  return out
}

export class HttpRelay {
  private server: Server | null = null
  private port = 0
  private targets = new Map<string, Target>()
  private activeAborts = new Set<AbortController>()

  get ready(): boolean { return this.port > 0 }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => { void this.handle(req, res) })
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

  register(stream: Stream): string {
    const now = Date.now()
    for (const [k, t] of this.targets) if (t.expires < now) this.targets.delete(k)
    while (this.targets.size >= MAX_TARGETS) {
      const oldest = this.targets.keys().next().value
      if (oldest) this.targets.delete(oldest)
      else break
    }
    const baseUrl = new URL(stream.address)
    let effective = stream
    if (baseUrl.username || baseUrl.password) {
      if (!stream.username && !stream.password) {
        let user = baseUrl.username
        let pass = baseUrl.password
        try { user = decodeURIComponent(user) } catch { /* keep raw */ }
        try { pass = decodeURIComponent(pass) } catch { /* keep raw */ }
        effective = { ...stream, username: user, password: pass }
      }
      baseUrl.username = ''
      baseUrl.password = ''
    }
    const token = randomUUID().replace(/-/g, '')
    this.targets.set(token, { baseUrl, headers: sanitizeHeaders(effective), expires: now + INITIAL_TTL_MS })
    // Trailing slash ensures relative HLS URIs (e.g. "segment_0.m4s") resolve under /<token>/.
    return `http://127.0.0.1:${this.port}/${token}/`
  }

  stop(): void {
    for (const ac of this.activeAborts) ac.abort()
    this.activeAborts.clear()
    this.targets.clear()
    this.server?.closeAllConnections?.()
    this.server?.close()
    this.server = null
    this.port = 0
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const remote = req.socket.remoteAddress
    if (remote !== '127.0.0.1' && remote !== '::ffff:127.0.0.1') { res.destroy(); return }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }

    const rawPath = req.url ?? '/'
    const m = /^\/([0-9a-f]{32})(?:(\/[^?]*))?(\?.*)?$/i.exec(rawPath)
    if (!m) { res.writeHead(404).end(); return }
    const token = m[1]
    const subPath = m[2] ?? ''
    const query = m[3] ?? ''
    const target = this.targets.get(token)
    if (!target || target.expires < Date.now()) {
      this.targets.delete(token)
      res.writeHead(404).end()
      return
    }
    // Keep token alive & refresh LRU order while an active HLS playlist fetches subsequent segments.
    target.expires = Date.now() + ACTIVE_TTL_MS
    this.targets.delete(token)
    this.targets.set(token, target)

    let upstreamUrl: URL
    if (!subPath || subPath === '/') {
      upstreamUrl = new URL(target.baseUrl.toString())
      if (query) {
        const extra = new URLSearchParams(query.slice(1))
        for (const [k, v] of extra) upstreamUrl.searchParams.set(k, v)
      }
    } else {
      try {
        upstreamUrl = new URL(subPath.replace(/^\/+/, '') + query, target.baseUrl)
        if (upstreamUrl.origin !== target.baseUrl.origin) { res.writeHead(403).end(); return }
      } catch {
        res.writeHead(400).end()
        return
      }
    }

    const ac = new AbortController()
    this.activeAborts.add(ac)
    const onClose = (): void => ac.abort()
    req.on('close', onClose)
    res.on('close', onClose)

    const headers: Record<string, string> = { ...target.headers }
    const range = req.headers.range
    if (typeof range === 'string' && /^bytes=\d*-\d*$/.test(range)) headers.Range = range

    let upstream: Response
    const connectTimer = setTimeout(() => ac.abort(), 15000)
    try {
      upstream = await fetch(upstreamUrl.toString(), {
        method: req.method,
        headers,
        redirect: 'manual',
        signal: ac.signal
      })
      clearTimeout(connectTimer)
    } catch {
      clearTimeout(connectTimer)
      this.activeAborts.delete(ac)
      if (!res.headersSent) res.writeHead(502).end()
      return
    }

    const outHeaders: Record<string, string> = {}
    for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = upstream.headers.get(key)
      if (v) outHeaders[key] = v
    }
    res.writeHead(upstream.status, outHeaders)
    if (!upstream.body || req.method === 'HEAD') {
      await upstream.body?.cancel().catch(() => {})
      this.activeAborts.delete(ac)
      res.end()
      return
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as WebReadableStream)
    const cleanup = (): void => {
      this.activeAborts.delete(ac)
      nodeStream.destroy()
    }
    nodeStream.on('error', () => { cleanup(); if (!res.writableEnded) res.end() })
    nodeStream.on('end', () => { this.activeAborts.delete(ac) })
    res.on('close', cleanup)
    nodeStream.pipe(res)
  }
}
