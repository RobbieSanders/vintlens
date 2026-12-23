// Port of VivintClient (OAuth/PKCE sign-in, MFA, token refresh, camera discovery, history,
// PubNub configuration). Requests are pinned to id.vivint.com / www.vivintsky.com and never
// follow redirects automatically.
import { createHash, randomBytes } from 'node:crypto'
import { SafeError } from './errors'
import * as EventClip from './eventClip'
import * as EventTimestamp from './eventTimestamp'
import * as HistoryClipApi from './historyClipApi'
import { isObject, objectAt, optArray, optBoolean, optInt, optNumber, optObject, optString, parseObject, type Json } from './json'
import { formatMap } from './recordingFields'
import * as SecurityPolicy from './securityPolicy'
import * as AlertLogic from './alertLogic'

const ID = 'https://id.vivint.com'
const API = 'https://www.vivintsky.com/api'
const CALLBACK = 'vivint://app/oauth_redirect'

interface Cookie { name: string; value: string; domain: string; hostOnly: boolean; path: string; expiresAt: number; secure: boolean }

class SessionCookies {
  private values: Cookie[] = []
  save(url: URL, headers: string[]): void {
    for (const header of headers) {
      const parts = header.split(';').map(p => p.trim())
      const [pair, ...attributes] = parts
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const cookie: Cookie = { name: pair.substring(0, eq).trim(), value: pair.substring(eq + 1).trim(), domain: url.hostname.toLowerCase(), hostOnly: true,
        path: url.pathname.substring(0, Math.max(1, url.pathname.lastIndexOf('/'))) || '/', expiresAt: Number.MAX_SAFE_INTEGER, secure: false }
      let maxAge: number | null = null
      for (const attribute of attributes) {
        const i = attribute.indexOf('=')
        const key = (i < 0 ? attribute : attribute.substring(0, i)).trim().toLowerCase()
        const val = i < 0 ? '' : attribute.substring(i + 1).trim()
        if (key === 'domain' && val) {
          const domain = val.replace(/^\./, '').toLowerCase()
          if (url.hostname === domain || url.hostname.endsWith('.' + domain)) { cookie.domain = domain; cookie.hostOnly = false } else { cookie.domain = '' }
        } else if (key === 'path' && val.startsWith('/')) cookie.path = val
        else if (key === 'expires') { const t = Date.parse(val); if (!Number.isNaN(t)) cookie.expiresAt = t }
        else if (key === 'max-age') { const n = Number.parseInt(val, 10); if (!Number.isNaN(n)) maxAge = n }
        else if (key === 'secure') cookie.secure = true
      }
      if (cookie.domain === '') continue
      if (maxAge !== null) cookie.expiresAt = maxAge <= 0 ? 0 : Date.now() + maxAge * 1000
      this.values = this.values.filter(old => !(old.name === cookie.name && old.domain === cookie.domain && old.path === cookie.path))
      if (cookie.expiresAt > Date.now()) this.values.push(cookie)
    }
  }
  load(url: URL): Cookie[] {
    const now = Date.now()
    this.values = this.values.filter(c => c.expiresAt > now)
    const host = url.hostname.toLowerCase()
    return this.values.filter(c => (c.hostOnly ? host === c.domain : host === c.domain || host.endsWith('.' + c.domain))
      && (url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : c.path + '/'))
      && (!c.secure || url.protocol === 'https:')).sort((a, b) => b.path.length - a.path.length)
  }
  clear(): void { this.values = [] }
}

export interface Stream { label: string; address: string; username: string; password: string }
export interface Camera { name: string; key: string; streams: Stream[] }

export interface History {
  kind: string; camera: string; time: number; panel: string; device: string; clip: string; thumbnail: string
  storageProvider: string; clipAuth: string; hdAuth: string; historyId: string
  sourceId?: string; sourceName?: string; cameraKey?: string
}

export interface Alert {
  key: string; camera: string; kind: string; arm: string; time: number; history: History | null
  cameraKey?: string; sourceId?: string
}

export class EventStats {
  received = 0; recognized = 0; unknown = 0; invalidTime = 0; unmatched = 0; historyResponses = 0; historyFailures = 0
  iconFields = 0; messageFields = 0; deviceFields = 0; contextFields = 0
  lastKind = ''; lastEventTime = 0; latestReceived = 0
  readonly formats = new Map<string, number>()
  assumedZone = 'UTC'
  knownTypesBeforeTime = 0; tooOld = 0; future = 0
  lastUnknownTime = 0; lastUnknownCategory = ''
  readonly recognizedTypes = new Map<string, number>()
  readonly unknownCategories = new Map<string, number>()

  unrecognized(event: Json | null, time: number): void {
    this.unknown++
    if (!event) return
    const category = SecurityPolicy.unknownEventCategory(optString(event, 'icon'), optString(event, 'me'))
    this.unknownCategories.set(category, (this.unknownCategories.get(category) ?? 0) + 1)
    if (time >= this.lastUnknownTime) { this.lastUnknownTime = time; this.lastUnknownCategory = category }
  }
  inspectTime(event: Json, time: number, kind: string | null, zone: string): void {
    this.assumedZone = zone
    const fmt = EventTimestamp.format(optString(event, 'ts'))
    this.formats.set(fmt, (this.formats.get(fmt) ?? 0) + 1)
    if (kind !== null) this.knownTypesBeforeTime++
    if (time > this.latestReceived) this.latestReceived = time
  }
  inspect(event: Json | null): void {
    this.received++
    if (!event) return
    if ('icon' in event) this.iconFields++
    if ('me' in event) this.messageFields++
    if ('dn' in event) this.deviceFields++
    if (optObject(event, 'pnlctx')) this.contextFields++
  }
  recognize(kind: string, time: number): void {
    this.recognized++
    this.recognizedTypes.set(kind, (this.recognizedTypes.get(kind) ?? 0) + 1)
    if (time >= this.lastEventTime) { this.lastEventTime = time; this.lastKind = kind }
  }
  report(): string {
    return `History responses: ${this.historyResponses} · failed: ${this.historyFailures}`
      + `\nEvents received: ${this.received} · recognized: ${this.recognized} · unrecognized: ${this.unknown}`
      + `\nInvalid timestamp: ${this.invalidTime} · camera not matched: ${this.unmatched}`
      + `\nFields present (counts): icon ${this.iconFields}, message ${this.messageFields}, device ${this.deviceFields}, context ${this.contextFields}`
      + `\nTimestamp formats: ${formatMap(this.formats)} · assumed zone: ${this.assumedZone}`
      + `\nLatest received time (computer clock): ${EventTimestamp.display(this.latestReceived)}`
      + `\nKnown types before time filtering: ${this.knownTypesBeforeTime}`
      + `\nLatest recognized type: ${this.lastKind || 'None'} · ${EventTimestamp.display(this.lastEventTime)}`
      + `\nRecognized types: ${formatMap(this.recognizedTypes)}`
      + `\nUnrecognized categories: ${formatMap(this.unknownCategories)}`
      + `\nLatest unrecognized: ${this.lastUnknownCategory || 'None'} · ${EventTimestamp.display(this.lastUnknownTime)}`
      + `\nOutside alert time window: old ${this.tooOld}, future ${this.future}`
  }
}

export interface Overview { arm: string; dvr: boolean; historyAvailable: boolean; events: History[]; stats: EventStats }
export interface AlertBatch { cameraArms: Map<string, string>; events: Alert[]; stats: EventStats }
export interface RealtimeConfig { channel: string; uuid: string; panels: Set<string> }
export interface Ding { panel: string; partition: string; device: string; time: number }

function base64Url(bytes: Buffer, padding: boolean): string {
  const text = bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
  return padding ? text : text.replace(/=+$/, '')
}
const random = (): string => base64Url(randomBytes(40), true)
const query = (...pairs: string[]): string => {
  const parts: string[] = []
  for (let i = 0; i < pairs.length; i += 2) parts.push(`${encodeURIComponent(pairs[i])}=${encodeURIComponent(pairs[i + 1])}`)
  return parts.join('&').replace(/%20/g, '+')
}

function stage(uri: URL): string {
  const p = uri.pathname
  if (p === '/oauth2/auth') return 'OAuth setup'
  if (p === '/idp/api/submit') return 'Account sign-in'
  if (p === '/idp/api/validate') return 'Verification code'
  if (p === '/oauth2/token') return 'Token exchange'
  if (p === '/api/authuser') return 'Account discovery'
  if (p.startsWith('/api/systems/')) return 'Device discovery'
  if (p.startsWith('/api/panel-login/')) return 'Panel authorization'
  return 'Authentication continuation'
}

function safeErrorText(uri: URL, status: number, result: Json, cookieCount: number): string {
  const label = `${stage(uri)}: HTTP ${status}`
  const msg = optString(result, 'msg', optString(result, 'message', ''))
  if (msg.toLowerCase() === 'invalid username and/or password') return label + ' (Vivint rejected the email or password).'
  const code = optString(result, 'error', '')
  const description = `${msg} ${code} ${optString(result, 'error_description', '')} ${optString(result, 'errorMessage', '')}`.toLowerCase()
  if (status === 429 || description.includes('too many') || description.includes('rate limit')) return label + ' (rate limited; stop and try later).'
  if (uri.pathname === '/idp/api/validate') {
    const info = ` [session cookies: ${cookieCount}]`
    if (description.includes('expired')) return label + ' (expired verification or session).' + info
    if (description.includes('session') || description.includes('cookie') || description.includes('challenge')) return label + ' (session or challenge rejected).' + info
    if (['invalid', 'incorrect', 'wrong', 'mismatch'].some(w => description.includes(w))) return label + ' (verification rejected).' + info
    if (description.includes('required') || description.includes('missing')) return label + ' (required verification data missing).' + info
    return label + ' (verification rejected; no recognized reason).' + info
  }
  switch (code) {
    case 'invalid_request': case 'invalid_client': case 'invalid_grant': case 'unauthorized_client': case 'unsupported_grant_type':
    case 'invalid_scope': case 'access_denied': case 'login_required': case 'interaction_required': case 'temporarily_unavailable': case 'server_error':
      return `${label} (${code}).`
    default: return label + ' (no recognized error code).'
  }
}

function privateIpv4(host: string | null): boolean {
  if (!host) return false
  const p = host.split('.')
  if (p.length !== 4 || !p.every(x => /^[0-9]{1,3}$/.test(x))) return false
  const x = p.map(Number)
  if (x.some(n => n > 255)) return false
  return x[0] === 10 || (x[0] === 172 && x[1] >= 16 && x[1] <= 31) || (x[0] === 192 && x[1] === 168)
}

function streams(camera: Json, credentials: Json): Stream[] {
  const result: Stream[] = []
  if (optBoolean(camera, 'cpri', false)) return result
  const user = optString(credentials, 'n', ''), pass = optString(credentials, 'pswd', '')
  if (!user || !pass) return result
  const seen = new Set<string>()
  for (const key of ['cius', 'ciu']) {
    const list = optArray(camera, key)
    if (!list) continue
    const label = key === 'cius' ? 'SD' : 'HD'
    for (const item of list) {
      if (typeof item !== 'string' || /[\x00-\x1f\x7f\s]/.test(item)) continue
      try {
        const raw = new URL(item)
        if (raw.protocol.toLowerCase() !== 'rtsp:' || !privateIpv4(raw.hostname) || raw.username || raw.password || raw.hash || item.includes('#')) continue
        const address = raw.toString()
        const suffix = address.lastIndexOf(',audio=opus')
        if (suffix >= 0 && suffix + ',audio=opus'.length === address.length) {
          const clean = address.substring(0, suffix)
          if (!seen.has(clean)) { seen.add(clean); result.push({ label: label + ' (without Opus option)', address: clean, username: user, password: pass }) }
        }
        if (!seen.has(address)) { seen.add(address); result.push({ label, address, username: user, password: pass }) }
        if (result.length >= 8) return result
      } catch { /* skip malformed address */ }
    }
  }
  return result
}

export function selectStream(streams: Stream[], hd: boolean): Stream | null {
  const wanted = hd ? 'HD' : 'SD'
  return streams.find(s => s.label.startsWith(wanted) && !s.label.includes('without Opus'))
    ?? streams.find(s => s.label.startsWith(wanted))
    ?? streams[0]
    ?? null
}

const isCamera = (d: Json): boolean => 'ciu' in d || 'cius' in d

function eventDevice(event: Json): string {
  let name = optString(event, 'dn', '').trim()
  const ctx = optObject(event, 'pnlctx')
  if (!name && ctx) name = optString(ctx, 'dn', '').trim()
  return name
}

function historyEntry(kind: string, camera: string, time: number, panelId: string, device: string, event: Json, system: boolean): History {
  return {
    kind, camera, time, panel: panelId, device,
    clip: system ? '' : EventClip.suppliedClip(event),
    thumbnail: system ? '' : EventClip.value(event, 'thu'),
    storageProvider: EventClip.value(event, 'storage_provider'),
    clipAuth: EventClip.signatureShape(EventClip.value(event, 'clpt')),
    hdAuth: EventClip.signatureShape(EventClip.value(event, 'hdt')),
    historyId: optString(event, '_id', '')
  }
}

export function numericId(value: string | null | undefined): boolean { return value != null && /^[0-9]{1,20}$/.test(value) }
export function fresh(published: number, now: number): boolean { return published > 0 && published <= now + 5000 && now - published <= 45000 }

export class VivintClient {
  private cookies = new SessionCookies()
  private abort = new AbortController()
  private verifier: string | null = null
  private state: string | null = null
  private username: string | null = null
  private password: string | null = null
  private token: string | null = null
  private mfaType: string | null = null
  private refreshToken: string | null = null
  private accessExpiry = 0

  private async request(address: string, body: string | null, contentType: string | null, authorized: boolean): Promise<Json> {
    let uri: URL
    try { uri = new URL(address) } catch { throw new SafeError('Unexpected authentication destination.') }
    const host = uri.hostname
    if (uri.protocol !== 'https:' || uri.username || uri.password || uri.port !== '' || /^https:\/\/[^/]*:/.test(address)
      || !(authorized ? host === 'www.vivintsky.com' : host === 'id.vivint.com')) {
      throw new SafeError('Unexpected authentication destination.')
    }
    const jar = this.cookies.load(uri)
    const headers: Record<string, string> = { Accept: '*/*' }
    if (jar.length) headers.Cookie = jar.map(c => `${c.name}=${c.value}`).join('; ')
    if (authorized) {
      if (!this.token) throw new SafeError('Sign in first.')
      headers.Authorization = 'Bearer ' + this.token
    }
    if (body !== null && contentType) headers['Content-Type'] = contentType
    const response = await fetch(uri, {
      method: body !== null ? 'POST' : 'GET', headers, body: body ?? undefined, redirect: 'manual',
      signal: AbortSignal.any([AbortSignal.timeout(35000), this.abort.signal])
    })
    this.cookies.save(uri, response.headers.getSetCookie())
    const status = response.status
    if (status >= 300 && status < 400) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (!location) throw new SafeError('Unexpected redirect.')
      return { location }
    }
    const raw = await readLimited(response, 8 * 1024 * 1024)
    const result = parseObject(raw)
    if (!result) {
      if (status >= 400) throw new SafeError(`${stage(uri)}: HTTP ${status} (non-JSON response; session cookies: ${jar.length}).`)
      return {}
    }
    if (status >= 400) {
      const msg = optString(result, 'msg', optString(result, 'message', ''))
      if (!authorized && uri.pathname === '/idp/api/submit' && this.mfaType === null
        && ('validate' in result || 'mfa' in result || msg === 'Multi-factor authentication required')) return result
      throw new SafeError(safeErrorText(uri, status, result, jar.length))
    }
    return result
  }

  private get(address: string, authorized: boolean): Promise<Json> { return this.request(address, null, null, authorized) }
  private postJson(address: string, data: Json): Promise<Json> { return this.request(address, JSON.stringify(data), 'text/plain; charset=utf-8', false) }

  private async finish(response: Json): Promise<Json> {
    for (let i = 0; i < 5; i++) {
      if ('access_token' in response) return response
      const next = optString(response, 'location', optString(response, 'url', ''))
      if (!next) break
      const uri = new URL(next, ID + '/')
      if (uri.protocol === 'vivint:') {
        const callback = new URL(next)
        if (callback.host !== 'app' || callback.pathname !== '/oauth_redirect' || this.state !== (callback.searchParams.get('state') ?? '')) throw new SafeError('OAuth state validation failed.')
        const code = callback.searchParams.get('code') ?? ''
        if (!code) throw new SafeError('Missing authorization code.')
        return this.request(ID + '/oauth2/token', query('grant_type', 'authorization_code', 'client_id', 'ios', 'redirect_uri', CALLBACK, 'code', code, 'code_verifier', this.verifier ?? ''),
          'application/x-www-form-urlencoded', false)
      }
      response = await this.get(uri.toString(), false)
    }
    return response
  }

  private async accept(response: Json): Promise<boolean> {
    const msg = optString(response, 'msg', optString(response, 'message', ''))
    if ('validate' in response || msg === 'Multi-factor authentication required') { this.mfaType = 'code'; return false }
    if ('mfa' in response) { this.mfaType = 'mfa'; return false }
    const result = await this.finish(response)
    this.takeTokens(result, null)
    this.password = null; this.username = null; this.verifier = null; this.state = null; this.mfaType = null
    return true
  }

  private takeTokens(response: Json, previousRefresh: string | null): void {
    this.token = optString(response, 'access_token', '')
    if (!this.token) throw new SafeError('Authentication response did not contain an access token.')
    const returnedRefresh = optString(response, 'refresh_token', '').trim()
    this.refreshToken = returnedRefresh || previousRefresh || ''
    const now = Date.now()
    const lifetime = optNumber(response, 'expires_in', 0)
    this.accessExpiry = now + Math.max(60, Math.min(lifetime > 0 ? lifetime : 300, 86400)) * 1000
    try {
      const parts = optString(response, 'id_token', '').split('.')
      if (parts.length === 3) {
        const claims = parseObject(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
        const exp = optNumber(claims, 'exp', 0) * 1000
        const iat = optNumber(claims, 'iat', 0) * 1000
        // Adjust for local clock skew using iat when available so minor PC clock drift doesn't cause a refresh storm.
        const relativeExp = exp > 0 && iat > 0 && exp > iat ? now + (exp - iat) : exp
        if (relativeExp > now + 60000) {
          this.accessExpiry = lifetime > 0 ? Math.min(this.accessExpiry, relativeExp) : Math.min(now + 86400000, relativeExp)
        }
      }
    } catch { /* id token claims are optional */ }
  }

  restore(access: string, refresh: string, until: number): void { this.token = access; this.refreshToken = refresh; this.accessExpiry = until }
  access(): string | null { return this.token }
  refresh(): string | null { return this.refreshToken }
  accessUntil(): number { return this.accessExpiry }

  async renew(): Promise<void> {
    if (!this.refreshToken) throw new SafeError('Full sign-in required.')
    const previous = this.refreshToken
    const response = await this.request(ID + '/oauth2/token?client_id=ios', query('grant_type', 'refresh_token', 'refresh_token', previous), 'application/x-www-form-urlencoded', false)
    this.takeTokens(response, previous)
  }

  async login(user: string, pass: string): Promise<boolean> {
    this.username = user; this.password = pass
    do { this.verifier = random().replace(/[^a-zA-Z0-9]/g, '') } while (this.verifier.length < 43)
    this.state = random()
    const challenge = base64Url(createHash('sha256').update(this.verifier, 'utf8').digest(), false)
    const initial = await this.get(ID + '/oauth2/auth?' + query('response_type', 'code', 'client_id', 'ios', 'scope', 'openid email devices email_verified',
      'redirect_uri', CALLBACK, 'state', this.state, 'code_challenge', challenge, 'code_challenge_method', 'S256'), false)
    if (optString(initial, 'location').startsWith(CALLBACK)) return this.accept(initial)
    return this.accept(await this.postJson(ID + '/idp/api/submit?client_id=ios', { username: user, password: pass }))
  }

  async verify(code: string): Promise<boolean> {
    if (this.mfaType === null || this.password === null) throw new SafeError('Start sign-in again.')
    if (!/^[0-9]{4,10}$/.test(code)) throw new SafeError('Verification code must contain only digits.')
    return this.accept(await this.postJson(`${ID}/idp/api/${this.mfaType === 'code' ? 'validate' : 'submit'}?client_id=ios`,
      { [this.mfaType]: code, username: this.username, password: this.password }))
  }

  private async systems(): Promise<{ user: Json | null; systems: unknown[] | null }> {
    const account = await this.get(API + '/authuser', true)
    const user = optObject(account, 'u')
    return { user, systems: optArray(user, 'system') }
  }

  private async system(panelId: string): Promise<Json | null> {
    return optObject(await this.get(`${API}/systems/${panelId}?includerules=false`, true), 'system')
  }

  async cameras(): Promise<Camera[]> {
    const { systems } = await this.systems()
    if (!systems || systems.length === 0) throw new SafeError("No compatible panel returned. This account may use Vivint's newer platform.")
    const result: Camera[] = []
    const seen = new Set<string>()
    let found = 0
    for (let i = 0; i < systems.length; i++) {
      const s = objectAt(systems, i)
      if (!s) continue
      const panelId = optString(s, 'panid', '')
      if (!/^[0-9]+$/.test(panelId)) continue
      const partitions = optArray(await this.system(panelId), 'par')
      if (!partitions) continue
      let creds: Json | null = null
      for (let j = 0; j < partitions.length; j++) {
        const devices = optArray(objectAt(partitions, j), 'd')
        if (!devices) continue
        for (let k = 0; k < devices.length; k++) {
          const d = objectAt(devices, k)
          if (!d || !isCamera(d)) continue
          const id = optString(d, '_id', String(k))
          if (seen.has(`${panelId}:${id}`)) continue
          seen.add(`${panelId}:${id}`)
          found++
          if (optBoolean(d, 'cpri', false)) continue
          if (!creds) creds = await this.get(`${API}/panel-login/${panelId}`, true)
          const available = streams(d, creds)
          if (available.length) result.push({ name: optString(d, 'n', `Camera ${found}`), key: `${panelId}:${id}`, streams: available })
        }
      }
    }
    if (!result.length) throw new SafeError('No usable local streams returned. Camera privacy or account compatibility may be the cause.')
    return result
  }

  async recordingDiagnostics(): Promise<string> {
    const { systems } = await this.systems()
    if (!systems) throw new SafeError('No compatible panels.')
    let out = 'Recording capability (read-only)\nNo credentials, addresses, IDs or footage.\n'
    let total = 0
    const fields: [string, string][] = [['uses_dvr', 'DVR enabled'], ['edge_dvr_recording_status', 'Edge recording status'], ['sd_card_stored_video_days', 'Stored video days'],
      ['sd_card_status', 'Storage status'], ['sd_card_remaining_life_percentage', 'Storage life (%)'], ['sd_dvr_camera_record_percentage', 'Recording percentage'],
      ['sd_dvr_playback_service_is_provisioned', 'Playback provisioned'], ['sd_dvr_playback_service_is_running', 'Playback running']]
    for (let i = 0; i < systems.length; i++) {
      const entry = objectAt(systems, i)
      if (!entry) continue
      const panelId = optString(entry, 'panid', '')
      if (!/^[0-9]+$/.test(panelId)) continue
      const sys = await this.system(panelId)
      if (!sys) continue
      const services = optArray(sys, 'srvs')
      const smartDrive = !!services?.some((_, j) => optString(objectAt(services, j), 't') === 'SPMO_DVR')
      out += `\nSystem ${i + 1} - Smart Drive reported: ${smartDrive ? 'Yes' : 'No'}\n`
      const partitions = optArray(sys, 'par')
      if (!partitions) continue
      for (let j = 0; j < partitions.length; j++) {
        const devices = optArray(objectAt(partitions, j), 'd')
        if (!devices) continue
        for (let k = 0; k < devices.length; k++) {
          const dev = objectAt(devices, k)
          if (!dev || !isCamera(dev)) continue
          total++
          const name = optString(dev, 'n', '').toLowerCase()
          const label = ({ driveway: 'Driveway', doorbell: 'Doorbell', backyard: 'Backyard', 'living room': 'Living Room' } as Record<string, string>)[name] ?? `Camera ${total}`
          out += `\n${label}\n`
          for (const [key, title] of fields) out += `${title}: ${recordingValue(dev, key)}\n`
        }
      }
    }
    return out + `\nCamera count: ${total}`
  }

  async overview(localTime: boolean): Promise<Overview> {
    const zone = EventTimestamp.zone(localTime)
    const result: Overview = { arm: 'Unknown', dvr: false, historyAvailable: true, events: [], stats: new EventStats() }
    const { systems } = await this.systems()
    if (!systems) throw new SafeError('No compatible panels.')
    const states = new Set<string>()
    for (let i = 0; i < systems.length; i++) {
      const entry = objectAt(systems, i)
      if (!entry) continue
      const panelId = optString(entry, 'panid', '')
      if (!/^[0-9]+$/.test(panelId)) continue
      const sys = await this.system(panelId)
      if (!sys) { result.historyAvailable = false; result.stats.historyFailures++; continue }
      const services = optArray(sys, 'srvs')
      if (services) for (let j = 0; j < services.length; j++) {
        const service = objectAt(services, j)
        if (service && optString(service, 't') === 'SPMO_DVR' && optString(service, 'exid') !== '') result.dvr = true
      }
      const partitions = optArray(sys, 'par')
      const cameraNames = new Map<string, string>()
      if (partitions) for (let j = 0; j < partitions.length; j++) {
        const partition = objectAt(partitions, j)
        if (!partition) continue
        states.add(SecurityPolicy.arm(optInt(partition, 's', -1)))
        const devices = optArray(partition, 'd')
        if (!devices) continue
        for (let k = 0; k < devices.length; k++) {
          const d = objectAt(devices, k)
          if (!d || optBoolean(d, 'cpri', false) || !isCamera(d)) continue
          const id = optString(d, '_id', ''), name = optString(d, 'n', '').trim()
          if (/^[0-9]+$/.test(id) && name) cameraNames.set(id, name)
        }
      }
      let history: unknown[] | null
      const isAuthOrRate = (e: unknown): boolean =>
        AlertLogic.rateLimited(e) || /\bHTTP 401\b/.test(e instanceof Error ? e.message : String(e ?? ''))
      try {
        history = optArray(await this.get(`${API}/${panelId}/1/history?lim=100`, true), 'his')
          ?? optArray(await this.get(`${API}/${panelId}/1/history?lim=30`, true), 'his')
      } catch (e) {
        if (isAuthOrRate(e)) throw e
        try { history = optArray(await this.get(`${API}/${panelId}/1/history?lim=30`, true), 'his') } catch (e2) {
          if (isAuthOrRate(e2)) throw e2
          result.historyAvailable = false; result.stats.historyFailures++; continue
        }
      }
      if (!history) { result.historyAvailable = false; result.stats.historyFailures++; continue }
      result.stats.historyResponses++
      for (let j = 0; j < history.length; j++) {
        const event = objectAt(history, j)
        result.stats.inspect(event)
        if (!event) { result.stats.unknown++; continue }
        const time = EventTimestamp.parse(optString(event, 'ts', ''), zone)
        const icon = optString(event, 'icon', '')
        let eventKind = SecurityPolicy.kind(icon, optString(event, 'me', ''))
        result.stats.inspectTime(event, time, eventKind, zone)
        if (time <= 0) { result.stats.invalidTime++; continue }
        if (eventKind === null) {
          if (icon === 'armed_stay') eventKind = 'System armed stay'
          else if (icon === 'armed_away') eventKind = 'System armed away'
          else if (icon === 'disarmed') eventKind = 'System disarmed'
          else { result.stats.unrecognized(event, time); continue }
        }
        result.stats.recognize(eventKind, time)
        const system = eventKind.startsWith('System ')
        let camera = eventDevice(event), device = optString(event, 'did', '')
        if (!system) {
          const context = optObject(event, 'pnlctx')
          if (!device && context) device = optString(context, 'did', '')
          if (cameraNames.has(device)) camera = cameraNames.get(device)!
          else if (!device && camera) {
            let matched = ''
            for (const [id, name] of cameraNames) if (camera.toLowerCase() === name.toLowerCase()) {
              if (matched) { matched = ''; break }
              matched = id
            }
            device = matched
          }
          if (!cameraNames.has(device)) result.stats.unmatched++
        }
        result.events.push(historyEntry(eventKind, camera, time, panelId, device, event, system))
      }
    }
    if (states.size === 1) result.arm = [...states][0]
    else if (states.size > 1) result.arm = 'Multiple alarm states'
    result.events.sort((a, b) => b.time - a.time)
    if (result.events.length > 100) result.events.length = 100
    return result
  }

  async resolveHistoryClip(event: History, timing: (message: string) => void = () => {}): Promise<string> {
    const start = performance.now()
    if (!(await this.recordingCameraAllowed(event))) throw new Error('Camera authorization or privacy check failed')
    timing(`Camera permission check: ${Math.round(performance.now() - start)} ms`)
    timing(`Recording source: ${EventClip.trusted(event.clip) !== null ? 'Supplied media URL' : 'Legacy history lookup'} · History ID length: ${event.historyId?.length ?? 0} · Thumbnail reference: ${event.thumbnail ? 'present' : 'absent'}`)
    if (EventClip.trusted(event.clip) !== null) return event.clip
    if (!HistoryClipApi.validId(event.historyId)) throw new Error('History identifier unavailable')
    const linkStart = performance.now()
    try {
      return await HistoryClipApi.resolve(this.token, event.historyId)
    } catch (e) {
      if (!(e instanceof Error) || e.message !== 'Clip gRPC: UNIMPLEMENTED') throw e
      // The public Beam schema documents this legacy read-only route. Never reconstruct a media URL from a token.
      const response = await this.get(`${API}/token/${event.historyId}`, true)
      for (const field of ['clip_url', 'clipUrl', 'url']) {
        const url = optString(response, field, '')
        if (EventClip.trusted(url) !== null) return url
      }
      throw new Error('Legacy clip service returned no supported URL')
    } finally {
      timing(`Clip service: ${Math.round(performance.now() - linkStart)} ms`)
    }
  }

  async recordingCamerasAllowed(events: History[]): Promise<Set<string>> {
    const requested = new Set<string>(), allowed = new Set<string>(), panels = new Set<string>()
    for (const e of events) if (/^[0-9]+$/.test(e.panel) && /^[0-9]+$/.test(e.device)) { requested.add(`${e.panel}:${e.device}`); panels.add(e.panel) }
    if (!panels.size) return allowed
    const { systems } = await this.systems()
    if (!systems) return allowed
    for (let i = 0; i < systems.length; i++) {
      const s = objectAt(systems, i)
      if (!s) continue
      const panelId = optString(s, 'panid')
      if (!panels.delete(panelId)) continue
      const parts = optArray(await this.system(panelId), 'par')
      if (!parts) continue
      for (let j = 0; j < parts.length; j++) {
        const devices = optArray(objectAt(parts, j), 'd')
        if (!devices) continue
        for (let k = 0; k < devices.length; k++) {
          const d = objectAt(devices, k)
          if (!d || optBoolean(d, 'cpri', false) || !isCamera(d)) continue
          const key = `${panelId}:${optString(d, '_id')}`
          if (requested.has(key)) allowed.add(key)
        }
      }
    }
    return allowed
  }

  async recordingCameraAllowed(event: History): Promise<boolean> {
    if (!/^[0-9]+$/.test(event.panel) || !/^[0-9]+$/.test(event.device)) return false
    const { systems } = await this.systems()
    let allowedPanel = false
    if (systems) for (let i = 0; i < systems.length; i++) if (event.panel === optString(objectAt(systems, i), 'panid')) allowedPanel = true
    if (!allowedPanel) return false
    const parts = optArray(await this.system(event.panel), 'par')
    if (parts) for (let i = 0; i < parts.length; i++) {
      const devices = optArray(objectAt(parts, i), 'd')
      if (!devices) continue
      for (let j = 0; j < devices.length; j++) {
        const d = objectAt(devices, j)
        if (d && event.device === optString(d, '_id') && !optBoolean(d, 'cpri', false) && isCamera(d)) return true
      }
    }
    return false
  }

  async realtimeConfig(): Promise<RealtimeConfig> {
    const { user, systems } = await this.systems()
    if (!user) throw new SafeError('Account subscription unavailable.')
    const channel = optString(user, 'mbc', ''), id = optString(user, '_id', '')
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(channel) || !/^[A-Za-z0-9_-]{1,85}$/.test(id)) throw new SafeError('Account subscription unavailable.')
    const panels = new Set<string>()
    if (systems) for (let i = 0; i < systems.length; i++) {
      const panelId = optString(objectAt(systems, i), 'panid')
      if (numericId(panelId)) panels.add(panelId)
    }
    if (!panels.size) throw new SafeError('No authorized panels.')
    return { channel: 'PlatformChannel#' + channel, uuid: 'pn-' + id.toUpperCase(), panels }
  }

  async realtimeDoorbell(config: RealtimeConfig, ding: Ding): Promise<Alert | null> {
    if (!config.panels.has(ding.panel) || !numericId(ding.partition) || !numericId(ding.device)) return null
    if (!fresh(ding.time, Date.now())) return null
    const partitions = optArray(await this.system(ding.panel), 'par')
    if (!partitions) return null
    for (let i = 0; i < partitions.length; i++) {
      const partition = objectAt(partitions, i)
      if (!partition || ding.partition !== optString(partition, 'parid')) continue
      const armValue = SecurityPolicy.arm(optInt(partition, 's', -1))
      if (armValue === 'Unknown') return null
      const devices = optArray(partition, 'd')
      if (!devices) continue
      for (let j = 0; j < devices.length; j++) {
        const d = objectAt(devices, j)
        if (!d || ding.device !== optString(d, '_id') || optBoolean(d, 'cpri', false) || !isCamera(d)) continue
        const name = optString(d, 'n', '').trim()
        if (!name || !fresh(ding.time, Date.now())) return null
        return { key: `${ding.panel}:${ding.time}:${name.toLowerCase()}:Doorbell pressed`, camera: name, kind: 'Doorbell pressed', arm: armValue, time: ding.time, history: null }
      }
    }
    return null
  }

  async alerts(localTime: boolean): Promise<AlertBatch> {
    const zone = EventTimestamp.zone(localTime)
    const { systems } = await this.systems()
    if (!systems) throw new SafeError('No compatible panels.')
    const batch: AlertBatch = { cameraArms: new Map(), events: [], stats: new EventStats() }
    for (let i = 0; i < systems.length; i++) {
      const summary = objectAt(systems, i)
      if (!summary) continue
      const panelId = optString(summary, 'panid', '')
      if (!/^[0-9]+$/.test(panelId)) continue
      const partitions = optArray(await this.system(panelId), 'par')
      if (!partitions) { batch.stats.historyFailures++; continue }
      const names = new Map<string, string>(), arms = new Map<string, string>()
      const byId = new Map<string, { name: string; arm: string; id: string }>()
      const idByName = new Map<string, string>()
      for (let j = 0; j < partitions.length; j++) {
        const partition = objectAt(partitions, j)
        if (!partition) continue
        const armValue = SecurityPolicy.arm(optInt(partition, 's', -1))
        const devices = optArray(partition, 'd')
        if (!devices) continue
        for (let k = 0; k < devices.length; k++) {
          const d = objectAt(devices, k)
          if (!d || optBoolean(d, 'cpri', false) || !isCamera(d)) continue
          const name = optString(d, 'n', '').trim()
          const id = optString(d, '_id', String(k))
          if (name) {
            names.set(name.toLowerCase(), name); arms.set(name.toLowerCase(), armValue)
            byId.set(id, { name, arm: armValue, id })
            idByName.set(name.toLowerCase(), id)
            batch.cameraArms.set(`${panelId}:${id}`, armValue)
          }
        }
      }
      let list: unknown[] | null
      try { list = optArray(await this.get(`${API}/${panelId}/1/history?lim=30`, true), 'his') } catch (e) {
        if (AlertLogic.rateLimited(e) || /\bHTTP 401\b/.test(e instanceof Error ? e.message : String(e ?? ''))) throw e
        batch.stats.historyFailures++; continue
      }
      if (!list) { batch.stats.historyFailures++; continue }
      batch.stats.historyResponses++
      for (let j = 0; j < list.length; j++) {
        const event = objectAt(list, j)
        batch.stats.inspect(event)
        if (!event) { batch.stats.unknown++; continue }
        const time = EventTimestamp.parse(optString(event, 'ts', ''), zone)
        const eventKind = SecurityPolicy.kind(optString(event, 'icon', ''), optString(event, 'me', ''))
        batch.stats.inspectTime(event, time, eventKind, zone)
        if (time <= 0) { batch.stats.invalidTime++; continue }
        if (eventKind === null) { batch.stats.unrecognized(event, time); continue }
        batch.stats.recognize(eventKind, time)
        const pnlctx = optObject(event, 'pnlctx')
        const rawDid = optString(event, 'did', '') || (pnlctx ? optString(pnlctx, 'did', '') : '')
        const matchedById = rawDid ? byId.get(rawDid) : undefined
        const device = eventDevice(event).toLowerCase()
        const name = matchedById?.name ?? names.get(device)
        if (name === undefined) { batch.stats.unmatched++; continue }
        const resolvedDid = (matchedById?.id ?? rawDid) || idByName.get(device) || ''
        const arm = matchedById?.arm ?? arms.get(device) ?? 'Unknown'
        const now = Date.now()
        if (time > now + 5000) { batch.stats.future++; continue }
        if (now - time > 300000) { batch.stats.tooOld++; continue }
        batch.events.push({
          key: `${panelId}:${time}:${resolvedDid || device}:${eventKind}`, camera: name, kind: eventKind, arm, time,
          history: historyEntry(eventKind, name, time, panelId, resolvedDid, event, false)
        })
      }
    }
    return batch
  }

  clear(): void {
    this.abort.abort()
    this.abort = new AbortController()
    this.token = null; this.refreshToken = null; this.accessExpiry = 0; this.username = null; this.password = null
    this.verifier = null; this.state = null; this.mfaType = null
    this.cookies.clear()
  }
}

function recordingValue(camera: Json, key: string): string {
  const v = camera[key]
  if (typeof v === 'boolean') return String(v)
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0 || v > 1e15) return 'Unavailable'
    if (key.endsWith('_percentage') && v <= 1) return `${(v * 100).toFixed(0)}% (fraction ${v.toFixed(3)})`
    return String(v)
  }
  if (typeof v === 'string') {
    const s = v.trim()
    if ((key === 'edge_dvr_recording_status' || key === 'sd_card_status') && /^[A-Za-z][A-Za-z_ -]{0,39}$/.test(s)) return s
    if (key === 'sd_card_capacity_bytes' && /^[0-9]{1,15}$/.test(s)) return s
  }
  return 'Not reported'
}

export async function readLimited(response: Response, limit: number): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value: chunk } = await reader.read()
    if (done) break
    total += chunk.length
    if (total > limit) { await reader.cancel(); throw new SafeError('Response too large.') }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export const isJsonObject = isObject
