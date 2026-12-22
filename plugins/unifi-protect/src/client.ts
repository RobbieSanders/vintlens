// Local LAN HTTPS client for Ubiquiti UniFi Protect consoles (UDM Pro/SE/Max, UNVR, Cloud Key+).
// Supports BOTH:
//  1. Official UniFi Protect Integration API v1 (API Key, Protect 5.x+)
//  2. Classic local UniFi OS user account (/api/auth/login + /proxy/protect/api/*)
// Zero external dependencies; strictly restricted to local LAN hosts so self-signed console certs are safe.
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

const MAX_JSON_BYTES = 4 * 1024 * 1024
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

/** True only for local private IPv4, loopback, `.local`/`.lan`, or single-label LAN hostnames. */
export function isLanHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host) return false
  if (host === 'localhost' || host === '::1' || host.endsWith('.local') || host.endsWith('.lan') || !host.includes('.')) return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return false
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
  if (octets.some(n => n > 255)) return false
  const [a, b] = octets
  return a === 10
    || a === 127
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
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
    const req = reqFn({
      hostname: baseUrl.hostname,
      port,
      path,
      method: options.method ?? 'GET',
      headers,
      // Local LAN UniFi consoles use self-signed TLS certificates by default.
      ...(isHttps ? { rejectUnauthorized: false } : {})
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
        finish(() => resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks, total)
        }))
      })
      res.on('error', err => finish(() => reject(err)))
    })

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

function parseCookieHeader(setCookies: string | string[] | undefined): string {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : []
  const pairs: string[] = []
  for (const raw of list) {
    const first = raw.split(';')[0]?.trim()
    if (first && first.includes('=')) pairs.push(first)
  }
  return pairs.join('; ')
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
  private cookie = ''
  private csrfToken = ''

  constructor(
    rawHost: string,
    private readonly apiKey = '',
    private readonly username = '',
    private readonly password = '',
    savedCookie = '',
    savedCsrf = ''
  ) {
    this.baseUrl = normalizeConsoleUrl(rawHost)
    this.cookie = savedCookie
    this.csrfToken = savedCsrf
  }

  get hasApiKey(): boolean { return Boolean(this.apiKey) }
  get hasLocalCreds(): boolean { return Boolean(this.username && this.password) }
  get sessionCookie(): string { return this.cookie }
  get sessionCsrf(): string { return this.csrfToken }

  // ---- 1. Official UniFi Protect Integration API v1 (API Key) ----

  async verifyApiKey(): Promise<{ applicationVersion?: string }> {
    const res = await sendLanRequest(this.baseUrl, '/proxy/protect/integration/v1/meta/info', {
      headers: { 'X-API-KEY': this.apiKey }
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
    const res = await sendLanRequest(this.baseUrl, path, { headers: { 'X-API-KEY': this.apiKey } })
    let map = res.status >= 200 && res.status < 300 ? (safeJson<Record<string, unknown>>(res.body) ?? {}) : {}
    const hasAny = Object.values(map).some(v => typeof v === 'string' && v.length > 0)
    if (!hasAny) {
      // Auto-enable High & Medium RTSPS streams via the official Integration API so users don't have to toggle each camera by hand.
      const created = await sendLanRequest(this.baseUrl, path, {
        method: 'POST',
        headers: { 'X-API-KEY': this.apiKey },
        body: JSON.stringify({ qualities: ['high', 'medium', 'low'] })
      })
      if (created.status >= 200 && created.status < 300) {
        map = safeJson<Record<string, unknown>>(created.body) ?? map
      }
    }
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(map)) {
      if (typeof v === 'string' && v.trim()) out[k.toLowerCase()] = v.trim()
    }
    return out
  }

  async listCamerasViaApiKey(): Promise<UniFiCamera[]> {
    const res = await sendLanRequest(this.baseUrl, '/proxy/protect/integration/v1/cameras', {
      headers: { 'X-API-KEY': this.apiKey }
    })
    if (res.status === 401 || res.status === 403) {
      throw new Error('SESSION_EXPIRED: UniFi Protect API Key was rejected. Renew this source in Settings.')
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Could not list UniFi Protect cameras (HTTP ${res.status}).`)
    }
    const rawList = safeJson<Array<Record<string, unknown>>>(res.body)
    if (!Array.isArray(rawList)) return []

    const cameras = await Promise.all(rawList.map(async cam => {
      const id = typeof cam.id === 'string' ? cam.id.trim() : ''
      if (!id) return null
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
      if (!streams.length) return null
      return { id, name, connected, hasAudio, streams } satisfies UniFiCamera
    }))

    return cameras.filter((c): c is UniFiCamera => c !== null)
  }

  async fetchSnapshotViaApiKey(cameraId: string): Promise<string | null> {
    const res = await sendLanRequest(
      this.baseUrl,
      `/proxy/protect/integration/v1/cameras/${encodeURIComponent(cameraId)}/snapshot?highQuality=false`,
      { headers: { 'X-API-KEY': this.apiKey, Accept: 'image/jpeg, image/png' }, maxBytes: MAX_IMAGE_BYTES }
    )
    if (res.status < 200 || res.status >= 300 || !res.body.length) return null
    const ct = headerStr(res.headers, 'content-type').split(';')[0].trim().toLowerCase()
    const mime = ct === 'image/png' ? 'image/png' : 'image/jpeg'
    return `data:${mime};base64,${res.body.toString('base64')}`
  }

  // ---- 2. Classic Local UniFi OS Account (/api/auth/login + /proxy/protect/api/*) ----

  async loginLocal(): Promise<void> {
    if (!this.username || !this.password) {
      throw new Error('Enter a UniFi Protect API Key or a local username and password.')
    }
    const res = await sendLanRequest(this.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: this.username, password: this.password, rememberMe: true })
    })
    if (res.status === 401 || res.status === 403) {
      const parsed = safeJson<{ code?: string; message?: string }>(res.body)
      if (/mfa|2fa|token/i.test(String(parsed?.code ?? '') + ' ' + String(parsed?.message ?? ''))) {
        throw new Error('This UniFi account requires 2FA. Use a UniFi Protect Integration API Key or a local-only user account without cloud 2FA.')
      }
      throw new Error('UniFi Console rejected the username or password.')
    }
    if (res.status === 429) {
      throw new Error('UniFi Console rate-limited login attempts. Wait a minute and try again.')
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`UniFi Console login failed (HTTP ${res.status}).`)
    }
    const cookie = parseCookieHeader(res.headers['set-cookie'])
    if (!cookie) throw new Error('UniFi Console did not return a session cookie.')
    this.cookie = cookie
    this.csrfToken = headerStr(res.headers, 'x-csrf-token') || headerStr(res.headers, 'x-updated-csrf-token')
  }

  private async localGet(path: string, accept = 'application/json', maxBytes = MAX_JSON_BYTES): Promise<HttpResult> {
    if (!this.cookie) await this.loginLocal()
    const run = (): Promise<HttpResult> => sendLanRequest(this.baseUrl, path, {
      headers: {
        Accept: accept,
        Cookie: this.cookie,
        ...(this.csrfToken ? { 'X-CSRF-Token': this.csrfToken } : {})
      },
      maxBytes
    })
    let res = await run()
    if ((res.status === 401 || res.status === 403) && this.hasLocalCreds) {
      this.cookie = ''
      await this.loginLocal()
      res = await run()
    }
    const nextCsrf = headerStr(res.headers, 'x-updated-csrf-token') || headerStr(res.headers, 'x-csrf-token')
    if (nextCsrf) this.csrfToken = nextCsrf
    return res
  }

  async fetchBootstrap(): Promise<{
    nvrHost: string
    rtspsPort: number
    rtspPort: number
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

    return { nvrHost, rtspsPort, rtspPort, cameras, cameraNameById }
  }

  async fetchSnapshotLocal(cameraId: string): Promise<string | null> {
    const res = await this.localGet(
      `/proxy/protect/api/cameras/${encodeURIComponent(cameraId)}/snapshot?w=960&h=540`,
      'image/jpeg, image/png',
      MAX_IMAGE_BYTES
    )
    if (res.status < 200 || res.status >= 300 || !res.body.length) return null
    const ct = headerStr(res.headers, 'content-type').split(';')[0].trim().toLowerCase()
    const mime = ct === 'image/png' ? 'image/png' : 'image/jpeg'
    return `data:${mime};base64,${res.body.toString('base64')}`
  }

  async fetchEventsLocal(sinceMs: number, limit = 60, cameraNames?: Map<string, string>): Promise<UniFiEvent[]> {
    const endMs = Date.now()
    const path = `/proxy/protect/api/events?start=${Math.max(0, Math.floor(sinceMs))}&end=${Math.floor(endMs)}&limit=${Math.min(100, Math.max(1, limit))}&types=ring&types=motion&types=smartDetectZone&types=smartDetectLoiterZone`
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
      'image/jpeg, image/png',
      MAX_IMAGE_BYTES
    )
    if (res.status < 200 || res.status >= 300 || !res.body.length) return null
    const ct = headerStr(res.headers, 'content-type').split(';')[0].trim().toLowerCase()
    const mime = ct === 'image/png' ? 'image/png' : 'image/jpeg'
    return `data:${mime};base64,${res.body.toString('base64')}`
  }
}
