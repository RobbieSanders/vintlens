// Local LAN HTTPS client for Ubiquiti UniFi Protect consoles (UDM Pro/SE/Max, UNVR, Cloud Key+).
// Supports BOTH:
//  1. Official UniFi Protect Integration API v1 (API Key, Protect 5.x+)
//  2. Classic local UniFi OS user account (/api/auth/login + /proxy/protect/api/*)
// Zero external dependencies; strictly restricted to local LAN hosts so self-signed console certs are safe.
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import type { TLSSocket } from 'node:tls'
import { gunzipSync, inflateSync } from 'node:zlib'

const MAX_JSON_BYTES = 20 * 1024 * 1024
const MAX_IMAGE_BYTES = 2 * 1024 * 1024

export interface UniFiStream {
  label: string
  transport: 'rtsp'
  address: string
  username: string
  password: string
}

export interface UniFiCamera {
  id: string
  name: string
  connected: boolean
  hasAudio: boolean
  streams: UniFiStream[]
}

export interface UniFiEvent {
  id: string
  cameraId: string
  cameraName: string
  kind: string
  time: number
  hasThumbnail: boolean
}

export interface SecretStore {
  get(key: string): string | undefined
  getAll(): Record<string, string>
  set(key: string, value: string): Promise<void>
  setMany(values: Record<string, string>): Promise<void>
  delete(key: string): Promise<void>
  clear(): Promise<void>
}

function isPrivateLanIpv4(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
  // Explicitly block cloud metadata endpoint 169.254.169.254.
  if (a === 169 && b === 254 && c === 169 && d === 254) return false
  return a === 10
    || a === 127
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
}

/** True only for local private IPv4/IPv6, loopback, `.local`/`.lan`, or single-label LAN hostnames (never public IPv6 or 169.254.169.254). */
export function isLanHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0].replace(/\.+$/, '')
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.lan')) return true
  if (host.includes(':')) {
    if (host === '::1' || /^(?:0+:){7}0*1$/.test(host)) return true
    if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true
    const dotted = /^(?:::ffff:|(?:0+:){5}ffff:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
    if (dotted) return isPrivateLanIpv4(Number(dotted[1]), Number(dotted[2]), Number(dotted[3]), Number(dotted[4]))
    const hex = /^(?:::ffff:|(?:0+:){5}ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
    if (hex) {
      const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16)
      return isPrivateLanIpv4((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff)
    }
    return false
  }
  if (!host.includes('.')) return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return false
  return isPrivateLanIpv4(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]))
}

/** Rejects control characters / CRLF in API keys to prevent HTTP header injection. */
export function sanitizeApiKey(raw: string): string {
  const clean = raw.trim()
  if (/[\r\n\x00-\x1f\x7f]/.test(clean)) {
    throw new Error('UniFi Protect API Key contains invalid characters.')
  }
  return clean
}

/** Normalizes a console IP, host:port, or https://... URL and enforces local LAN reachability. */
export function normalizeConsoleUrl(raw: string): URL {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('Enter your UniFi Console IP address or hostname (for example, 192.168.1.1).')
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) throw new Error('UniFi Console address contains invalid characters.')
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new Error('Enter a valid UniFi Console IP or URL (for example, 192.168.1.1).')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('UniFi Console URL must use https:// or http://.')
  }
  if (!isLanHost(parsed.hostname)) {
    throw new Error('UniFi Protect connections are restricted to local network addresses (LAN IP or .local hostname).')
  }
  parsed.username = ''
  parsed.password = ''
  parsed.pathname = ''
  parsed.search = ''
  parsed.hash = ''
  return parsed
}

/** Strips `?enableSrtp` (which breaks FFmpeg RTSP demuxing) and normalizes RTSP(S) stream URLs. */
export function cleanRtspsUrl(raw: string, fallbackHost?: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'rtsps:' && u.protocol !== 'rtsp:') return null
    if (!isLanHost(u.hostname)) {
      if (fallbackHost && isLanHost(fallbackHost)) u.hostname = fallbackHost
      else return null
    }
    u.username = ''
    u.password = ''
    u.hash = ''
    if (u.searchParams.has('enableSrtp')) u.searchParams.delete('enableSrtp')
    return u.toString()
  } catch {
    return null
  }
}

/** Maps UniFi Protect event type + smartDetectTypes into ArgusView's standard event kinds. */
export function mapUniFiEventKind(type: string, smartDetectTypes?: unknown): string | null {
  const t = (type || '').toLowerCase()
  if (t === 'ring') return 'Doorbell pressed'
  if (t === 'smartdetectzone' || t === 'smartdetectline' || t === 'smartdetectloiterzone') {
    const list = Array.isArray(smartDetectTypes) ? smartDetectTypes.map(v => String(v).toLowerCase()) : []
    if (t === 'smartdetectloiterzone' && list.includes('person')) return 'Person lingering'
    if (list.includes('person') || list.includes('face')) return 'Person seen'
    if (list.includes('vehicle') || list.includes('licenseplate')) return 'Vehicle seen'
    if (list.includes('animal')) return 'Animal seen'
    if (list.includes('package')) return 'Person seen'
    return 'Motion detected'
  }
  if (t === 'motion') return 'Motion detected'
  return null
}

interface HttpResult {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

function sendLanRequest(
  baseUrl: URL,
  path: string,
  options: {
    method?: 'GET' | 'POST'
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
    maxBytes?: number
    expectedFingerprint?: string
    onFingerprint?: (fp: string) => void
  } = {}
): Promise<HttpResult> {
  const isHttps = baseUrl.protocol === 'https:'
  const reqFn = isHttps ? httpsRequest : httpRequest
  const port = baseUrl.port ? Number(baseUrl.port) : (isHttps ? 443 : 80)
  const maxBytes = options.maxBytes ?? MAX_JSON_BYTES
  const timeoutMs = options.timeoutMs ?? 10000
  const payload = options.body !== undefined ? Buffer.from(options.body, 'utf8') : null
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Encoding': 'gzip, deflate',
    ...(options.headers ?? {})
  }
  if (payload) {
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json'
    }
    headers['Content-Length'] = String(payload.length)
  }

  return new Promise<HttpResult>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const bareHost = baseUrl.hostname.replace(/^\[|\]$/g, '')
    const req = reqFn({
      hostname: bareHost,
      port,
      path,
      method: options.method ?? 'GET',
      headers,
      // Local LAN UniFi consoles use self-signed TLS certificates; TOFU leaf-cert SHA-256 pinning below verifies identity.
      ...(isHttps ? { rejectUnauthorized: false, ...(isIP(bareHost) === 0 ? { servername: bareHost } : {}) } : {})
    }, res => {
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > maxBytes) {
          req.destroy()
          finish(() => reject(new Error('UniFi Protect response exceeded size limit.')))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        let body: Buffer = Buffer.concat(chunks, total)
        const enc = headerStr(res.headers, 'content-encoding').toLowerCase()
        try {
          if (enc === 'gzip') body = gunzipSync(body, { maxOutputLength: maxBytes })
          else if (enc === 'deflate') body = inflateSync(body, { maxOutputLength: maxBytes })
        } catch {
          finish(() => reject(new Error('UniFi Protect response could not be decoded or exceeded size limit.')))
          return
        }
        finish(() => resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body
        }))
      })
      res.on('error', err => finish(() => reject(err)))
    })

    if (isHttps && (options.expectedFingerprint || options.onFingerprint)) {
      req.on('socket', socket => {
        const checkCert = (): void => {
          const tlsSock = socket as TLSSocket
          const fp = typeof tlsSock.getPeerCertificate === 'function' ? (tlsSock.getPeerCertificate(false)?.fingerprint256 ?? '') : ''
          if (!fp) return
          if (options.expectedFingerprint && fp.toUpperCase() !== options.expectedFingerprint.toUpperCase()) {
            req.destroy()
            finish(() => reject(new Error('SESSION_EXPIRED: UniFi Console TLS certificate changed. Reconnect in Settings to trust the new certificate.')))
            return
          }
          options.onFingerprint?.(fp)
        }
        if ((socket as TLSSocket).authorized !== undefined && (socket as TLSSocket).getPeerCertificate?.(false)?.fingerprint256) checkCert()
        else socket.once('secureConnect', checkCert)
      })
    }

    const timer = setTimeout(() => {
      req.destroy()
      finish(() => reject(new Error('UniFi Console connection timed out. Check the IP address and LAN connection.')))
    }, timeoutMs)

    req.on('error', err => {
      const code = (err as NodeJS.ErrnoException)?.code ?? ''
      if (code === 'ECONNREFUSED') finish(() => reject(new Error('Connection refused by UniFi Console. Verify the IP address and port.')))
      else if (code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') finish(() => reject(new Error('UniFi Console could not be reached on your local network.')))
      else finish(() => reject(new Error(`Could not reach UniFi Console (${code || 'network error'}).`)))
    })

    if (payload) req.write(payload)
    req.end()
  })
}

export function mergeCookies(existing: string, setCookies: string | string[] | undefined): string {
  const jar = new Map<string, string>()
  for (const part of existing.split(';')) {
    const trimmed = part.trim()
    const eq = trimmed.indexOf('=')
    if (eq > 0) jar.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim())
  }
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : []
  for (const raw of list) {
    const first = raw.split(';')[0]?.trim()
    if (!first) continue
    const eq = first.indexOf('=')
    if (eq > 0) jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim())
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

function imageMime(headers: Record<string, string | string[] | undefined>): string {
  const ct = headerStr(headers, 'content-type').split(';')[0].trim().toLowerCase()
  if (ct === 'image/png') return 'image/png'
  if (ct === 'image/webp') return 'image/webp'
  if (ct === 'image/jpeg' || ct === 'image/jpg') return 'image/jpeg'
  return ''
}

// Per-instance login mutex & shared rotated session state so concurrent 401s never stampede /api/auth/login (HTTP 429).
const loginInflight = new Map<string, Promise<{ cookie: string; csrf: string }>>()
const sharedSessions = new Map<string, { cookie: string; csrf: string }>()

export function clearSharedSession(instanceId: string): void {
  sharedSessions.delete(instanceId)
}

function headerStr(headers: Record<string, string | string[] | undefined>, name: string): string {
  const val = headers[name.toLowerCase()]
  return Array.isArray(val) ? (val[0] ?? '') : (val ?? '')
}

function safeJson<T>(buf: Buffer): T | null {
  try {
    return JSON.parse(buf.toString('utf8')) as T
  } catch {
    return null
  }
}

export class UniFiProtectClient {
  readonly baseUrl: URL
  private readonly cleanApiKey: string
  private cookie = ''
  private csrfToken = ''
  private pinnedFingerprint = ''

  constructor(
    rawHost: string,
    apiKey = '',
    private readonly username = '',
    private readonly password = '',
    savedCookie = '',
    savedCsrf = '',
    private readonly instanceId = '',
    savedFingerprint = ''
  ) {
    this.baseUrl = normalizeConsoleUrl(rawHost)
    this.cleanApiKey = apiKey ? sanitizeApiKey(apiKey) : ''
    const shared = instanceId ? sharedSessions.get(instanceId) : undefined
    this.cookie = shared?.cookie || savedCookie
    this.csrfToken = shared?.csrf || savedCsrf
    this.pinnedFingerprint = savedFingerprint
  }

  get hasApiKey(): boolean { return Boolean(this.cleanApiKey) }
  get hasLocalCreds(): boolean { return Boolean(this.username && this.password) }
  get sessionCookie(): string { return this.cookie }
  get sessionCsrf(): string { return this.csrfToken }
  get certFingerprint(): string { return this.pinnedFingerprint }

  private request(path: string, opts: Parameters<typeof sendLanRequest>[2] = {}): Promise<HttpResult> {
    return sendLanRequest(this.baseUrl, path, {
      ...opts,
      expectedFingerprint: this.pinnedFingerprint || undefined,
      onFingerprint: fp => { if (!this.pinnedFingerprint && fp) this.pinnedFingerprint = fp }
    })
  }

  // ---- 1. Official UniFi Protect Integration API v1 (API Key) ----

  async verifyApiKey(): Promise<{ applicationVersion?: string }> {
    const res = await this.request('/proxy/protect/integration/v1/meta/info', {
      headers: { 'X-API-KEY': this.cleanApiKey }
    })
    if (res.status === 401 || res.status === 403) {
      throw new Error('UniFi Protect API Key was rejected. Check the key under Protect → Settings → Control Plane → Integrations.')
    }
    if (res.status === 404) {
      throw new Error('UniFi Protect Integration API v1 was not found on this console. Update UniFi Protect to 5.x+, or sign in with a local username and password instead.')
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`UniFi Protect returned HTTP ${res.status}.`)
    }
    return safeJson<{ applicationVersion?: string }>(res.body) ?? {}
  }

  private async getOrCreateRtspsStreams(cameraId: string): Promise<Record<string, string>> {
    const path = `/proxy/protect/integration/v1/cameras/${encodeURIComponent(cameraId)}/rtsps-stream`
    const res = await this.request(path, { headers: { 'X-API-KEY': this.cleanApiKey } })
    let map = res.status >= 200 && res.status < 300 ? (safeJson<Record<string, unknown>>(res.body) ?? {}) : {}
    const hasAny = Object.values(map).some(v => typeof v === 'string' && v.length > 0)
    if (!hasAny) {
      // Auto-enable RTSPS streams via Integration API; fall back for 2-channel / 1-channel cameras that reject 'medium'.
      for (const qualities of [['high', 'medium', 'low'], ['high', 'low'], ['high']]) {
        const created = await this.request(path, {
          method: 'POST',
          headers: { 'X-API-KEY': this.cleanApiKey },
          body: JSON.stringify({ qualities })
        })
        if (created.status >= 200 && created.status < 300) {
          map = safeJson<Record<string, unknown>>(created.body) ?? map
          break
        }
        if (created.status !== 400) break
      }
    }
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(map)) {
      if (typeof v === 'string' && v.trim()) out[k.toLowerCase()] = v.trim()
    }
    return out
  }

  async listCamerasViaApiKey(): Promise<UniFiCamera[]> {
    const res = await this.request('/proxy/protect/integration/v1/cameras', {
      headers: { 'X-API-KEY': this.cleanApiKey }
    })
    if (res.status === 401 || res.status === 403) {
      throw new Error('SESSION_EXPIRED: UniFi Protect API Key was rejected. Renew this source in Settings.')
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Could not list UniFi Protect cameras (HTTP ${res.status}).`)
    }
    const rawList = safeJson<Array<Record<string, unknown>>>(res.body)
    if (!Array.isArray(rawList)) return []

    // Bound concurrency to 5 parallel camera RTSPS lookups so large UNVR consoles are never flooded.
    const results: Array<UniFiCamera | null> = new Array(rawList.length).fill(null)
    let cursor = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const idx = cursor++
        if (idx >= rawList.length) return
        const cam = rawList[idx]
        const id = typeof cam?.id === 'string' ? cam.id.trim() : ''
        if (!id) continue
        const name = (typeof cam.name === 'string' && cam.name.trim() ? cam.name.trim() : `UniFi Camera ${id.slice(0, 6)}`).slice(0, 80)
        const state = typeof cam.state === 'string' ? cam.state.toUpperCase() : 'CONNECTED'
        const connected = cam.isConnected !== false && state !== 'DISCONNECTED'
        const ff = (cam.featureFlags && typeof cam.featureFlags === 'object' ? cam.featureFlags : {}) as Record<string, unknown>
        const hasAudio = ff.hasMic !== false && cam.isMicEnabled !== false

        let rtspsMap: Record<string, string> = {}
        try { rtspsMap = await this.getOrCreateRtspsStreams(id) } catch { /* skip broken camera */ }

        const highUrl = cleanRtspsUrl(rtspsMap.high ?? '', this.baseUrl.hostname)
        const medUrl = cleanRtspsUrl(rtspsMap.medium ?? '', this.baseUrl.hostname)
        const lowUrl = cleanRtspsUrl(rtspsMap.low ?? '', this.baseUrl.hostname)

        const streams: UniFiStream[] = []
        const hdUrl = highUrl ?? medUrl ?? lowUrl
        const sdUrl = (highUrl && (medUrl ?? lowUrl)) || (medUrl && lowUrl) || null
        if (hdUrl) streams.push({ label: 'HD', transport: 'rtsp', address: hdUrl, username: '', password: '' })
        if (sdUrl && sdUrl !== hdUrl) streams.push({ label: 'SD', transport: 'rtsp', address: sdUrl, username: '', password: '' })
        if (!streams.length) continue
        results[idx] = { id, name, connected, hasAudio, streams }
      }
    }
    const pool = Math.min(5, Math.max(1, rawList.length))
    await Promise.all(Array.from({ length: pool }, () => worker()))

    return results.filter((c): c is UniFiCamera => c !== null)
  }

  async fetchSnapshotViaApiKey(cameraId: string): Promise<string | null> {
    const res = await this.request(
      `/proxy/protect/integration/v1/cameras/${encodeURIComponent(cameraId)}/snapshot?highQuality=false`,
      { headers: { 'X-API-KEY': this.cleanApiKey, Accept: 'image/jpeg, image/png, image/webp' }, maxBytes: MAX_IMAGE_BYTES }
    )
    if (res.status < 200 || res.status >= 300 || !res.body.length) return null
    const mime = imageMime(res.headers)
    if (!mime) return null
    return `data:${mime};base64,${res.body.toString('base64')}`
  }

  // ---- 2. Classic Local UniFi OS Account (/api/auth/login + /proxy/protect/api/*) ----

  async loginLocal(forReconnect = false): Promise<void> {
    if (!this.username || !this.password) {
      throw new Error('Enter a UniFi Protect API Key or a local username and password.')
    }
    const key = this.instanceId || `${this.baseUrl.host}:${this.username}`
    const existing = loginInflight.get(key)
    if (existing) {
      const session = await existing
      this.cookie = session.cookie
      this.csrfToken = session.csrf
      return
    }
    const task = (async (): Promise<{ cookie: string; csrf: string }> => {
      const res = await this.request('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: this.username, password: this.password, rememberMe: true })
      })
      if (res.status === 401 || res.status === 403) {
        const parsed = safeJson<{ code?: string; message?: string }>(res.body)
        if (/mfa|2fa|token/i.test(String(parsed?.code ?? '') + ' ' + String(parsed?.message ?? ''))) {
          throw new Error('This UniFi account requires 2FA. Use a UniFi Protect Integration API Key or a local-only user account without cloud 2FA.')
        }
        const prefix = forReconnect ? 'SESSION_EXPIRED: ' : ''
        throw new Error(`${prefix}UniFi Console rejected the username or password.`)
      }
      if (res.status === 429) {
        throw new Error('UniFi Console rate-limited login attempts. Wait a minute and try again.')
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`UniFi Console login failed (HTTP ${res.status}).`)
      }
      const cookie = mergeCookies('', res.headers['set-cookie'])
      if (!cookie) throw new Error('UniFi Console did not return a session cookie.')
      const csrf = headerStr(res.headers, 'x-csrf-token') || headerStr(res.headers, 'x-updated-csrf-token')
      if (this.instanceId) sharedSessions.set(this.instanceId, { cookie, csrf })
      return { cookie, csrf }
    })()
    loginInflight.set(key, task)
    try {
      const session = await task
      this.cookie = session.cookie
      this.csrfToken = session.csrf
    } finally {
      if (loginInflight.get(key) === task) loginInflight.delete(key)
    }
  }

  private async localGet(path: string, accept = 'application/json', maxBytes = MAX_JSON_BYTES): Promise<HttpResult> {
    if (!this.cookie) await this.loginLocal(true)
    const run = (): Promise<HttpResult> => this.request(path, {
      headers: {
        Accept: accept,
        Cookie: this.cookie,
        ...(this.csrfToken ? { 'X-CSRF-Token': this.csrfToken } : {})
      },
      maxBytes
    })
    const usedCookie = this.cookie
    let res = await run()
    if ((res.status === 401 || res.status === 403) && this.hasLocalCreds) {
      // If another concurrent request already rotated the session cookie, try it before logging in again.
      const shared = this.instanceId ? sharedSessions.get(this.instanceId) : undefined
      if (shared && shared.cookie && shared.cookie !== usedCookie) {
        this.cookie = shared.cookie
        this.csrfToken = shared.csrf
      } else {
        this.cookie = ''
        await this.loginLocal(true)
      }
      res = await run()
    }
    if (res.headers['set-cookie']) {
      this.cookie = mergeCookies(this.cookie, res.headers['set-cookie'])
    }
    const nextCsrf = headerStr(res.headers, 'x-updated-csrf-token') || headerStr(res.headers, 'x-csrf-token')
    if (nextCsrf) this.csrfToken = nextCsrf
    if (this.instanceId && this.cookie) sharedSessions.set(this.instanceId, { cookie: this.cookie, csrf: this.csrfToken })
    return res
  }

  async fetchBootstrap(): Promise<{
    nvrHost: string
    rtspsPort: number
    rtspPort: number
    lastUpdateId: string
    cameras: UniFiCamera[]
    cameraNameById: Map<string, string>
  }> {
    const res = await this.localGet('/proxy/protect/api/bootstrap')
    if (res.status === 401 || res.status === 403) {
      throw new Error('SESSION_EXPIRED: UniFi Protect local session expired. Renew this source in Settings.')
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Could not load UniFi Protect bootstrap (HTTP ${res.status}).`)
    }
    const data = safeJson<{
      lastUpdateId?: string
      nvr?: { host?: string; ports?: { rtsps?: number; rtsp?: number } }
      cameras?: Array<{
        id?: string
        name?: string
        state?: string
        isConnected?: boolean
        featureFlags?: { hasMic?: boolean }
        channels?: Array<{ id?: number; name?: string; isRtspEnabled?: boolean; rtspAlias?: string; width?: number; height?: number }>
      }>
    }>(res.body)
    if (!data || !Array.isArray(data.cameras)) {
      throw new Error('Unexpected response from UniFi Protect bootstrap API.')
    }

    const rtspsPort = Number(data.nvr?.ports?.rtsps) || 7441
    const rtspPort = Number(data.nvr?.ports?.rtsp) || 7447
    const nvrHost = this.baseUrl.hostname
    const cameraNameById = new Map<string, string>()
    const cameras: UniFiCamera[] = []

    for (const cam of data.cameras) {
      const id = typeof cam.id === 'string' ? cam.id.trim() : ''
      if (!id) continue
      const name = (typeof cam.name === 'string' && cam.name.trim() ? cam.name.trim() : `UniFi Camera ${id.slice(0, 6)}`).slice(0, 80)
      cameraNameById.set(id, name)

      const enabledChannels = (Array.isArray(cam.channels) ? cam.channels : [])
        .filter(ch => ch && ch.isRtspEnabled && typeof ch.rtspAlias === 'string' && ch.rtspAlias.trim())
        .sort((a, b) => ((Number(b.width) || 0) * (Number(b.height) || 0)) - ((Number(a.width) || 0) * (Number(a.height) || 0)) || (Number(a.id) || 0) - (Number(b.id) || 0))

      const streams: UniFiStream[] = []
      if (enabledChannels.length > 0) {
        const hd = enabledChannels[0]
        const hdAddr = `rtsps://${nvrHost}:${rtspsPort}/${encodeURIComponent(hd.rtspAlias!.trim())}`
        streams.push({ label: 'HD', transport: 'rtsp', address: hdAddr, username: '', password: '' })
        const sd = enabledChannels.slice(1).find(ch => (Number(ch.width) || 0) <= 1280) ?? enabledChannels[enabledChannels.length - 1]
        if (sd && sd !== hd && sd.rtspAlias !== hd.rtspAlias) {
          const sdAddr = `rtsps://${nvrHost}:${rtspsPort}/${encodeURIComponent(sd.rtspAlias!.trim())}`
          streams.push({ label: 'SD', transport: 'rtsp', address: sdAddr, username: '', password: '' })
        }
      }
      if (!streams.length) continue
      cameras.push({
        id,
        name,
        connected: cam.isConnected !== false && String(cam.state ?? '').toUpperCase() !== 'DISCONNECTED',
        hasAudio: cam.featureFlags?.hasMic !== false,
        streams
      })
    }

    const lastUpdateId = typeof data.lastUpdateId === 'string' ? data.lastUpdateId : ''
    return { nvrHost, rtspsPort, rtspPort, lastUpdateId, cameras, cameraNameById }
  }

  async fetchSnapshotLocal(cameraId: string): Promise<string | null> {
    const res = await this.localGet(
      `/proxy/protect/api/cameras/${encodeURIComponent(cameraId)}/snapshot?w=960&h=540`,
      'image/jpeg, image/png, image/webp',
      MAX_IMAGE_BYTES
    )
    if (res.status < 200 || res.status >= 300 || !res.body.length) return null
    const mime = imageMime(res.headers)
    if (!mime) return null
    return `data:${mime};base64,${res.body.toString('base64')}`
  }

  async fetchEventsLocal(sinceMs: number, limit = 60, cameraNames?: Map<string, string>): Promise<UniFiEvent[]> {
    const endMs = Date.now()
    const path = `/proxy/protect/api/events?start=${Math.max(0, Math.floor(sinceMs))}&end=${Math.floor(endMs)}&limit=${Math.min(100, Math.max(1, limit))}&types=ring&types=motion&types=smartDetectZone&types=smartDetectLine&types=smartDetectLoiterZone`
    const res = await this.localGet(path)
    if (res.status < 200 || res.status >= 300) return []
    const raw = safeJson<Array<{
      id?: string
      type?: string
      camera?: string
      start?: number
      thumbnail?: string
      smartDetectTypes?: unknown
    }>>(res.body)
    if (!Array.isArray(raw)) return []

    const events: UniFiEvent[] = []
    for (const item of raw) {
      if (!item || typeof item.id !== 'string' || typeof item.camera !== 'string') continue
      const kind = mapUniFiEventKind(String(item.type ?? ''), item.smartDetectTypes)
      if (!kind) continue
      const time = typeof item.start === 'number' && Number.isFinite(item.start) ? item.start : 0
      if (!time) continue
      events.push({
        id: item.id,
        cameraId: item.camera,
        cameraName: cameraNames?.get(item.camera) ?? item.camera,
        kind,
        time,
        hasThumbnail: Boolean(item.thumbnail || item.id)
      })
    }
    events.sort((a, b) => b.time - a.time)
    return events
  }

  async fetchEventThumbnailLocal(eventId: string): Promise<string | null> {
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(eventId)) return null
    const res = await this.localGet(
      `/proxy/protect/api/events/${encodeURIComponent(eventId)}/thumbnail?w=480&h=270`,
      'image/jpeg, image/png, image/webp',
      MAX_IMAGE_BYTES
    )
    if (res.status < 200 || res.status >= 300 || !res.body.length) return null
    const mime = imageMime(res.headers)
    if (!mime) return null
    return `data:${mime};base64,${res.body.toString('base64')}`
  }
}
