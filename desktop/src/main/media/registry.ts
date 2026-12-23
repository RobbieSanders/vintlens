// Serves media to renderer windows through the privileged vlmedia:// scheme using
// unguessable tokens. Remote recordings are proxied without redirects or credentials.
import { randomUUID } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { trustedClipUrl as trusted } from '../recordings'
import { pinnedHttpsFetch } from '../plugins/manager'
import type { LiveStreamHub } from './liveStreams'

export const SCHEME = 'vlmedia'

interface DirEntry { dir: string; allowed: (name: string) => boolean; owner: number; virtual?: (name: string) => string | null }
interface RemoteEntry { url: string; lastStatus: number; blocked: boolean; owner: number }
interface FileEntry { path: string; owner: number; type: string }

const TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.m4s': 'video/iso.segment', '.ts': 'video/mp2t'
}

const baseHeaders = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' }

export class MediaRegistry {
  private dirs = new Map<string, DirEntry>()
  private remotes = new Map<string, RemoteEntry>()
  private files = new Map<string, FileEntry>()

  constructor(private readonly live: LiveStreamHub) {}

  liveUrl(id: string): string { return `${SCHEME}://live/${id}` }

  registerDir(dir: string, allowed: (name: string) => boolean, owner: number, token: string = randomUUID(), virtual?: (name: string) => string | null): string {
    this.dirs.set(token, { dir, allowed, owner, virtual })
    return token
  }
  dirUrl(token: string, name: string): string { return `${SCHEME}://dir/${token}/${encodeURIComponent(name)}` }
  setDirOwner(token: string, owner: number): void { const e = this.dirs.get(token); if (e) e.owner = owner }
  unregisterDir(token: string): void { this.dirs.delete(token) }

  registerRemote(url: string, owner: number): string {
    if (!trusted(url)) throw new Error('Unsupported recording link')
    const token = randomUUID()
    this.remotes.set(token, { url, lastStatus: 0, blocked: false, owner })
    return token
  }
  remoteUrl(token: string): string { return `${SCHEME}://remote/${token}` }
  remoteStatus(token: string): { status: number; blocked: boolean } {
    const r = this.remotes.get(token)
    return { status: r?.lastStatus ?? 0, blocked: r?.blocked ?? false }
  }
  unregisterRemote(token: string): void { this.remotes.delete(token) }

  registerFile(path: string, owner: number): string {
    const token = randomUUID()
    this.files.set(token, { path, owner, type: TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream' })
    return token
  }
  fileUrl(token: string): string { return `${SCHEME}://file/${token}` }
  unregisterFile(token: string): void { this.files.delete(token) }

  releaseOwner(owner: number): void {
    for (const [k, v] of this.dirs) if (v.owner === owner) this.dirs.delete(k)
    for (const [k, v] of this.remotes) if (v.owner === owner) this.remotes.delete(k)
    for (const [k, v] of this.files) if (v.owner === owner) this.files.delete(k)
  }

  async handle(request: Request): Promise<Response> {
    let url: URL
    let parts: string[]
    try {
      url = new URL(request.url)
      parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    } catch { return status(400) }
    switch (url.hostname) {
      case 'live': {
        const body = this.live.claim(parts[0] ?? '')
        if (!body) return status(404)
        return new Response(body, { headers: { ...baseHeaders, 'Content-Type': 'video/mp4' } })
      }
      case 'dir': {
        const entry = this.dirs.get(parts[0] ?? '')
        const name = parts[1] ?? ''
        if (!entry || parts.length !== 2 || name !== basename(name) || !entry.allowed(name)) return status(404)
        const type = TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream'
        const text = entry.virtual?.(name)
        if (typeof text === 'string') return new Response(text, { headers: { ...baseHeaders, 'Content-Type': type } })
        return serveFile(join(entry.dir, name), type, request)
      }
      case 'file': {
        const entry = this.files.get(parts[0] ?? '')
        if (!entry) return status(404)
        return serveFile(entry.path, entry.type, request)
      }
      case 'remote': return this.proxy(parts[0] ?? '', request)
      default: return status(404)
    }
  }

  private async proxy(token: string, request: Request): Promise<Response> {
    const entry = this.remotes.get(token)
    if (!entry || !trusted(entry.url)) return status(404)
    const headers: Record<string, string> = { Accept: 'video/mp4, application/octet-stream' }
    const range = request.headers.get('range')
    if (range && /^bytes=\d*-\d*$/.test(range)) headers.Range = range
    let response: globalThis.Response
    // Timeout applies to receiving headers only; clearing it once connected prevents long
    // recordings from being cut off mid-playback at 45 seconds.
    const connect = new AbortController()
    const timer = setTimeout(() => connect.abort(), 45000)
    const onAbort = (): void => connect.abort()
    request.signal.addEventListener('abort', onAbort, { once: true })
    try {
      response = await pinnedHttpsFetch(new URL(entry.url), { headers, signal: connect.signal, timeoutMs: 45000 })
      clearTimeout(timer)
    } catch (e) {
      clearTimeout(timer)
      request.signal.removeEventListener('abort', onAbort)
      entry.lastStatus = -1
      entry.blocked = /certificate|ssl|tls/i.test(String((e as { cause?: { code?: string } }).cause?.code ?? ''))
      return status(502)
    }
    entry.lastStatus = response.status
    const code = response.status
    if (code === 401 || code === 403 || code === 404 || code === 429 || (code >= 300 && code < 400)) {
      entry.blocked = true
      request.signal.removeEventListener('abort', onAbort)
      await response.body?.cancel()
      return status(502)
    }
    if (!response.ok) {
      request.signal.removeEventListener('abort', onAbort)
      await response.body?.cancel()
      return status(502)
    }
    const type = (response.headers.get('content-type') ?? '').toLowerCase()
    if (!type.startsWith('video/mp4') && !type.startsWith('application/octet-stream')) {
      request.signal.removeEventListener('abort', onAbort)
      await response.body?.cancel()
      return status(415)
    }
    const out: Record<string, string> = { ...baseHeaders, 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' }
    for (const name of ['content-length', 'content-range']) { const v = response.headers.get(name); if (v) out[name] = v }
    return new Response(response.body, { status: code, headers: out })
  }
}

function status(code: number): Response {
  return new Response(null, { status: code, headers: baseHeaders })
}

function serveFile(path: string, type: string, request: Request): Response {
  let size: number
  try { const s = statSync(path); if (!s.isFile()) return status(404); size = s.size } catch { return status(404) }
  const range = request.headers.get('range')
  const headers: Record<string, string> = { ...baseHeaders, 'Content-Type': type, 'Accept-Ranges': 'bytes' }
  let start = 0, end = size - 1, code = 200
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null
  if (m && (m[1] !== '' || m[2] !== '') && size > 0) {
    if (m[1] === '' && m[2] !== '') {
      const suffix = Number(m[2])
      if (suffix === 0) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
      start = Math.max(0, size - suffix)
    } else {
      start = Number(m[1] || 0)
      if (m[2] !== '') end = Math.min(size - 1, Number(m[2]))
    }
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
    code = 206
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  }
  headers['Content-Length'] = String(size === 0 ? 0 : end - start + 1)
  if (size === 0 || request.method === 'HEAD') return new Response(null, { status: code, headers })
  const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>
  return new Response(body, { status: code, headers })
}
