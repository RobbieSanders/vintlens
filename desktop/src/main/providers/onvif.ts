// Built-in ONVIF LAN Auto-Discovery & Profile Lookup CameraProvider (zero external deps).
// Uses UDP multicast WS-Discovery (239.255.255.250:3702) + SOAP 1.2 with WS-Security
// UsernameToken (SHA-1 PasswordDigest) to discover IP cameras (Reolink, Amcrest, Hikvision,
// Tapo, Dahua, Axis, virtual ONVIF bridges) and pull HD/SD RTSP stream URIs automatically.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'
import { SafeError } from '../core/errors'
import {
  defaultCapabilities,
  makeCameraKey,
  type Camera,
  type CameraProvider,
  type ConnectResult,
  type SecretStore,
  type SetupField,
  type Stream
} from '../core/provider'
import { validateStreamUrl } from '../core/streamProbe'
import { authorization as buildHttpAuth } from '../media/rtspRelay'
import type { SourceRecord, SourceVault } from '../vault'
import type { CameraUpdateInput, EditableCameraInfo, OnvifAddInput, OnvifDiscoveredDevice, OnvifInspectResult, OnvifProfileSummary } from '../../shared/types'

const WSD_MULTICAST = '239.255.255.250'
const WSD_PORT = 3702

export interface StoredOnvifCamera {
  id: string
  name: string
  xaddr: string
  hdUrl: string
  sdUrl?: string
  hasAudio: boolean
  manufacturer?: string
  model?: string
}

export interface OnvifResolvedDevice extends OnvifInspectResult {
  hdUrl: string
  sdUrl?: string
}

/** True when a hostname is a private/local LAN IPv4 address, loopback, or .local host. */
export function isLanHost(host: string): boolean {
  const h = host.trim().toLowerCase()
  if (!h) return false
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan')) return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  if (Number(m[3]) > 255 || Number(m[4]) > 255 || a > 255 || b > 255) return false
  return a === 10
    || a === 127
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
}

/** Normalizes either an IP/IP:port or a full http(s)://... ONVIF device_service URL. */
export function normalizeOnvifXaddr(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new SafeError('Enter a camera IP address or ONVIF URL.')
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) throw new SafeError('Invalid ONVIF address.')
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}/onvif/device_service`
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new SafeError('Enter a valid local camera IP or ONVIF URL (for example, 192.168.1.50 or http://192.168.1.50:8000/onvif/device_service).')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SafeError('ONVIF address must use http:// or https://.')
  }
  if (!isLanHost(parsed.hostname)) {
    throw new SafeError('ONVIF discovery is limited to local network addresses.')
  }
  parsed.username = ''
  parsed.password = ''
  parsed.hash = ''
  if (!parsed.pathname || parsed.pathname === '/') parsed.pathname = '/onvif/device_service'
  return parsed.toString()
}

// ---- XML / SOAP helpers (namespace-prefix tolerant) ----

function safeCodePoint(num: number, raw: string): string {
  if (!Number.isFinite(num) || num < 0 || num > 0x10ffff) return raw
  try { return String.fromCodePoint(num) } catch { return raw }
}

function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (m, hex: string) => safeCodePoint(parseInt(hex, 16), m))
    .replace(/&#([0-9]+);/g, (m, dec: string) => safeCodePoint(parseInt(dec, 10), m))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim()
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Extracts text inside the first matching XML tag regardless of namespace prefix (skips self-closing tags). */
function tagText(xml: string, localName: string): string {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}\\b(?:[^>"']|"[^"]*"|'[^']*')*(?<!\\/)>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localName}>`, 'i')
  const m = re.exec(xml)
  return m ? decodeXml(m[1]) : ''
}

/** Extracts all matching XML element blocks (open tag + inner content + close tag, skipping self-closing tags). */
function tagBlocks(xml: string, localName: string): Array<{ open: string; inner: string }> {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}\\b((?:[^>"']|"[^"]*"|'[^']*')*)(?<!\\/)>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localName}>`, 'gi')
  const out: Array<{ open: string; inner: string }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) out.push({ open: m[1], inner: m[2] })
  return out
}

function attrValue(openTagAttrs: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i')
  const m = re.exec(openTagAttrs)
  return m ? decodeXml(m[1]) : ''
}

/** Builds WS-Security UsernameToken header with SHA-1 PasswordDigest for ONVIF SOAP auth. */
export function buildWsseHeader(username: string, password: string, createdIso?: string, nonceBytes?: Buffer): string {
  if (!username) return ''
  const nonce = nonceBytes ?? randomBytes(16)
  const created = createdIso ?? new Date().toISOString()
  const digest = createHash('sha1')
    .update(Buffer.concat([nonce, Buffer.from(created, 'utf8'), Buffer.from(password, 'utf8')]))
    .digest('base64')
  return `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">`
    + `<UsernameToken><Username>${escapeXml(username)}</Username>`
    + `<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>`
    + `<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString('base64')}</Nonce>`
    + `<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${escapeXml(created)}</Created>`
    + `</UsernameToken></Security></s:Header>`
}

function soapEnvelope(bodyXml: string, username: string, password: string, clockOffsetMs = 0): string {
  const created = clockOffsetMs !== 0 ? new Date(Date.now() + clockOffsetMs).toISOString() : undefined
  const header = buildWsseHeader(username, password, created)
  return `<?xml version="1.0" encoding="UTF-8"?>`
    + `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">`
    + `${header}<s:Body>${bodyXml}</s:Body></s:Envelope>`
}

/** Parses UTCDateTime from an ONVIF GetSystemDateAndTime XML response into epoch ms (or null). */
export function parseSystemDateAndTime(xml: string): number | null {
  const utc = tagBlocks(xml, 'UTCDateTime')[0]?.inner
  if (!utc) return null
  const dateBlock = tagBlocks(utc, 'Date')[0]?.inner ?? ''
  const timeBlock = tagBlocks(utc, 'Time')[0]?.inner ?? ''
  const year = Number.parseInt(tagText(dateBlock, 'Year'), 10)
  const month = Number.parseInt(tagText(dateBlock, 'Month'), 10)
  const day = Number.parseInt(tagText(dateBlock, 'Day'), 10)
  const hour = Number.parseInt(tagText(timeBlock, 'Hour'), 10)
  const minute = Number.parseInt(tagText(timeBlock, 'Minute'), 10)
  const second = Number.parseInt(tagText(timeBlock, 'Second'), 10)
  if (![year, month, day, hour, minute, second].every(Number.isFinite)) return null
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  return Number.isFinite(ms) ? ms : null
}

/** Parses a WS-Discovery ProbeMatch UDP response into an OnvifDiscoveredDevice (or null if invalid/non-LAN). */
export function parseProbeMatch(xml: string): OnvifDiscoveredDevice | null {
  const xaddrsRaw = tagText(xml, 'XAddrs')
  if (!xaddrsRaw) return null
  const candidates = xaddrsRaw.split(/\s+/).filter(Boolean)
  let chosenUrl: URL | null = null
  for (const cand of candidates) {
    try {
      const u = new URL(cand)
      if ((u.protocol === 'http:' || u.protocol === 'https:') && isLanHost(u.hostname)) {
        chosenUrl = u
        break
      }
    } catch { /* skip malformed XAddr */ }
  }
  if (!chosenUrl) return null

  const scopes = tagText(xml, 'Scopes').split(/\s+/).filter(Boolean)
  let name = ''
  let hardware = ''
  for (const scope of scopes) {
    const nameMatch = /onvif:\/\/www\.onvif\.org\/name\/(.+)/i.exec(scope)
    if (nameMatch && !name) {
      try { name = decodeURIComponent(nameMatch[1]).replace(/_/g, ' ').trim() } catch { name = nameMatch[1] }
    }
    const hwMatch = /onvif:\/\/www\.onvif\.org\/hardware\/(.+)/i.exec(scope)
    if (hwMatch && !hardware) {
      try { hardware = decodeURIComponent(hwMatch[1]).replace(/_/g, ' ').trim() } catch { hardware = hwMatch[1] }
    }
  }
  const port = chosenUrl.port ? Number(chosenUrl.port) : (chosenUrl.protocol === 'https:' ? 443 : 80)
  return {
    xaddr: chosenUrl.toString(),
    host: chosenUrl.hostname,
    port,
    name: name || hardware || chosenUrl.hostname,
    ...(hardware ? { hardware } : {})
  }
}

/** Extracts the ONVIF Media service XAddr from a GetCapabilities or GetServices XML response. */
export function parseMediaServiceUri(xml: string, fallbackXaddr: string): string {
  const mediaBlocks = tagBlocks(xml, 'Media')
  for (const block of mediaBlocks) {
    const uri = tagText(block.inner, 'XAddr')
    if (uri) return uri
  }
  // Check GetServices response (<Service><Namespace>.../ver10/media/wsdl</Namespace><XAddr>...</XAddr></Service>)
  for (const svc of tagBlocks(xml, 'Service')) {
    const ns = tagText(svc.inner, 'Namespace')
    if (ns.includes('/ver10/media/wsdl') || ns.includes('/ver20/media/wsdl')) {
      const uri = tagText(svc.inner, 'XAddr')
      if (uri) return uri
    }
  }
  return fallbackXaddr
}

/** Parses ONVIF GetProfiles XML into sorted media profile summaries. */
export function parseMediaProfiles(xml: string): OnvifProfileSummary[] {
  const out: OnvifProfileSummary[] = []
  for (const block of tagBlocks(xml, 'Profiles')) {
    const token = attrValue(block.open, 'token')
    if (!token) continue
    const name = tagText(block.inner, 'Name') || token
    const videoBlock = tagBlocks(block.inner, 'VideoEncoderConfiguration')[0]?.inner ?? ''
    if (!videoBlock) continue
    const encoding = tagText(videoBlock, 'Encoding') || 'H264'
    const resBlock = tagBlocks(videoBlock, 'Resolution')[0]?.inner ?? videoBlock
    const width = Number.parseInt(tagText(resBlock, 'Width'), 10) || 0
    const height = Number.parseInt(tagText(resBlock, 'Height'), 10) || 0
    const hasAudio = tagBlocks(block.inner, 'AudioEncoderConfiguration').length > 0
      || tagBlocks(block.inner, 'AudioSourceConfiguration').length > 0
    out.push({ token, name, width, height, encoding, hasAudio })
  }
  // Highest resolution first; prefer H264/H265 over MJPEG on ties.
  const rank = (enc: string): number => (/h\.?264/i.test(enc) ? 3 : /h\.?265|hevc/i.test(enc) ? 2 : 1)
  out.sort((a, b) => (b.width * b.height) - (a.width * a.height) || rank(b.encoding) - rank(a.encoding))
  return out
}

/** Selects the best HD main profile and optional SD sub-stream profile. */
export function chooseHdAndSdProfiles(profiles: OnvifProfileSummary[]): { hd: OnvifProfileSummary | null; sd: OnvifProfileSummary | null } {
  if (!profiles.length) return { hd: null, sd: null }
  const hd = profiles[0]
  const hdPixels = hd.width * hd.height
  const smaller = profiles.slice(1).filter(p => hdPixels > 0 ? (p.width * p.height) < hdPixels : p.token !== hd.token)
  // Prefer a sub-stream around 640-1280px wide with H.264, then H.265, avoiding MJPEG when possible.
  const sd = smaller.find(p => p.width > 0 && p.width <= 1280 && /h\.?264/i.test(p.encoding))
    ?? smaller.find(p => p.width > 0 && p.width <= 1280 && /h\.?265|hevc/i.test(p.encoding))
    ?? smaller.find(p => /h\.?264|h\.?265|hevc/i.test(p.encoding))
    ?? smaller.find(p => p.width > 0 && p.width <= 1280)
    ?? smaller[0]
    ?? null
  return { hd, sd }
}

/** Extracts the RTSP Uri from a GetStreamUri SOAP response. */
export function parseStreamUri(xml: string): string {
  return tagText(xml, 'Uri')
}

function buildProbePacket(typeFilter: string): Buffer {
  const id = `urn:uuid:${randomUUID()}`
  const xml = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl" xmlns:tds="http://www.onvif.org/ver10/device/wsdl">`
    + `<e:Header><w:MessageID>${id}</w:MessageID><w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>`
    + `<e:Body><d:Probe><d:Types>${typeFilter}</d:Types></d:Probe></e:Body></e:Envelope>`
  return Buffer.from(xml, 'utf8')
}

/** Scans the local LAN via WS-Discovery UDP multicast for ONVIF cameras. */
export function discoverOnvifDevices(timeoutMs = 3000): Promise<OnvifDiscoveredDevice[]> {
  return new Promise(resolve => {
    const found = new Map<string, OnvifDiscoveredDevice>()
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    let closed = false
    const finish = (): void => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      try { socket.close() } catch { /* ignore */ }
      resolve([...found.values()].sort((a, b) => a.host.localeCompare(b.host) || a.port - b.port))
    }

    socket.on('error', () => finish())
    socket.on('message', msg => {
      const dev = parseProbeMatch(msg.toString('utf8'))
      if (!dev) return
      const key = `${dev.host}:${dev.port}`
      if (!found.has(key)) found.set(key, dev)
    })

    const timer = setTimeout(finish, timeoutMs)
    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(2)
        const probe1 = buildProbePacket('dn:NetworkVideoTransmitter')
        const probe2 = buildProbePacket('tds:Device')
        // On Windows PCs with Hyper-V/WSL2/VPN virtual adapters, send probes over every local IPv4 interface.
        const ifaces = networkInterfaces()
        const lanIps = new Set<string>()
        for (const list of Object.values(ifaces)) {
          for (const info of list ?? []) {
            if (info.family === 'IPv4' && !info.internal && info.address) lanIps.add(info.address)
          }
        }
        if (lanIps.size > 0) {
          for (const ip of lanIps) {
            try {
              socket.setMulticastInterface(ip)
              socket.send(probe1, WSD_PORT, WSD_MULTICAST, () => {})
              socket.send(probe2, WSD_PORT, WSD_MULTICAST, () => {})
            } catch { /* skip non-multicast adapter */ }
          }
        } else {
          socket.send(probe1, WSD_PORT, WSD_MULTICAST, () => {})
          socket.send(probe2, WSD_PORT, WSD_MULTICAST, () => {})
        }
      } catch {
        finish()
      }
    })
  })
}

const MAX_SOAP_BYTES = 2 * 1024 * 1024

async function readTextLimited(response: Response, maxBytes = MAX_SOAP_BYTES): Promise<string> {
  if (!response.body) return ''
  const len = Number(response.headers.get('content-length') ?? '0')
  if (len > maxBytes) {
    await response.body.cancel().catch(() => {})
    throw new SafeError('ONVIF camera returned an unexpectedly large response.')
  }
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new SafeError('ONVIF camera returned an unexpectedly large response.')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

async function fetchCameraClockOffsetMs(xaddr: string): Promise<number> {
  try {
    const body = soapEnvelope('<tds:GetSystemDateAndTime/>', '', '')
    const res = await fetch(xaddr, {
      method: 'POST',
      headers: { 'Content-Type': 'application/soap+xml; charset=utf-8; action="http://www.onvif.org/ver10/device/wsdl/GetSystemDateAndTime"' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(4000)
    })
    const xml = await readTextLimited(res, 256 * 1024)
    if (!res.ok) return 0
    const camMs = parseSystemDateAndTime(xml)
    if (camMs === null) return 0
    const offset = camMs - Date.now()
    // Apply offset when camera clock differs by more than 2 seconds (prevents WS-Security replay rejection).
    return Math.abs(offset) > 2000 ? offset : 0
  } catch {
    return 0
  }
}

async function soapPost(
  url: string,
  bodyXml: string,
  username: string,
  password: string,
  action?: string,
  clockOffsetMs = 0
): Promise<string> {
  const envelope = soapEnvelope(bodyXml, username, password, clockOffsetMs)
  const contentType = action
    ? `application/soap+xml; charset=utf-8; action="${action}"`
    : 'application/soap+xml; charset=utf-8'
  const send = (authHeader?: string): Promise<Response> => {
    const headers: Record<string, string> = { 'Content-Type': contentType }
    if (authHeader) headers.Authorization = authHeader
    return fetch(url, {
      method: 'POST',
      headers,
      body: envelope,
      redirect: 'manual',
      signal: AbortSignal.timeout(8000)
    })
  }

  // Try WS-Security SOAP auth first without sending cleartext HTTP Basic credentials preemptively;
  // only escalate to HTTP Digest (preferred) or Basic if the camera answers with an HTTP 401 challenge.
  let response = await send()
  if (response.status === 401 && username) {
    const challenge = response.headers.get('www-authenticate') ?? ''
    await response.body?.cancel().catch(() => {})
    if (/^digest\s/i.test(challenge.trim())) {
      const parsed = new URL(url)
      const uri = `${parsed.pathname}${parsed.search}`
      const digestHeader = buildHttpAuth(challenge, 'POST', uri, username, password, 1)
      if (digestHeader) response = await send(digestHeader)
    } else {
      const basicHeader = 'Basic ' + Buffer.from(`${username}:${password}`, 'utf8').toString('base64')
      response = await send(basicHeader)
    }
  }
  const text = await readTextLimited(response)
  if (response.status === 401 || response.status === 403 || /NotAuthorized|FailedAuthentication/i.test(text)) {
    throw new SafeError('ONVIF authentication failed. Check the camera username and password.')
  }
  if (!response.ok) {
    throw new SafeError(`ONVIF camera returned HTTP ${response.status}.`)
  }
  return text
}

/** Queries an ONVIF camera for device info, media profiles, and HD/SD RTSP stream URIs. */
export async function inspectOnvifDevice(rawXaddr: string, username = '', password = ''): Promise<OnvifResolvedDevice> {
  const xaddr = normalizeOnvifXaddr(rawXaddr)
  const user = username.trim()
  // Sync with camera UTC clock when credentials are supplied so drifted camera clocks accept WS-Security digests.
  const clockOffsetMs = user ? await fetchCameraClockOffsetMs(xaddr) : 0

  // 1. Optional device info (manufacturer / model)
  let manufacturer = ''
  let model = ''
  try {
    const infoXml = await soapPost(xaddr, '<tds:GetDeviceInformation/>', user, password, 'http://www.onvif.org/ver10/device/wsdl/GetDeviceInformation', clockOffsetMs)
    manufacturer = tagText(infoXml, 'Manufacturer')
    model = tagText(infoXml, 'Model')
  } catch (e) {
    if (e instanceof SafeError && e.message.includes('authentication')) throw e
  }

  // 2. Discover Media service endpoint
  let mediaUrl = xaddr
  try {
    const capXml = await soapPost(
      xaddr,
      '<tds:GetCapabilities><tds:Category>Media</tds:Category></tds:GetCapabilities>',
      user, password, 'http://www.onvif.org/ver10/device/wsdl/GetCapabilities', clockOffsetMs
    )
    const candidate = parseMediaServiceUri(capXml, xaddr)
    try {
      const u = new URL(candidate)
      const deviceHost = new URL(xaddr).hostname.toLowerCase()
      // Require Media XAddr to stay on the same device host so a hostile endpoint cannot redirect credentials elsewhere.
      if ((u.protocol === 'http:' || u.protocol === 'https:') && isLanHost(u.hostname) && u.hostname.toLowerCase() === deviceHost) {
        mediaUrl = u.toString()
      }
    } catch { /* keep fallback xaddr */ }
  } catch (e) {
    if (e instanceof SafeError && e.message.includes('authentication')) throw e
  }

  // 3. List media profiles
  const profilesXml = await soapPost(mediaUrl, '<trt:GetProfiles/>', user, password, 'http://www.onvif.org/ver10/media/wsdl/GetProfiles', clockOffsetMs)
  const profiles = parseMediaProfiles(profilesXml)
  if (!profiles.length) throw new SafeError('No compatible video profiles reported by this ONVIF camera.')

  const { hd, sd } = chooseHdAndSdProfiles(profiles)
  if (!hd) throw new SafeError('No compatible video profile found.')

  const fetchUri = async (token: string): Promise<string> => {
    const xml = await soapPost(
      mediaUrl,
      `<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup><trt:ProfileToken>${escapeXml(token)}</trt:ProfileToken></trt:GetStreamUri>`,
      user, password, 'http://www.onvif.org/ver10/media/wsdl/GetStreamUri', clockOffsetMs
    )
    const rawUri = parseStreamUri(xml)
    if (!rawUri) throw new SafeError('ONVIF camera did not return an RTSP stream URI.')
    const validated = validateStreamUrl(rawUri)
    try {
      const u = new URL(validated.address)
      if (!isLanHost(u.hostname)) throw new SafeError('ONVIF camera returned a non-LAN stream address.')
    } catch (e) {
      if (e instanceof SafeError) throw e
      throw new SafeError('ONVIF camera returned an invalid stream URI.')
    }
    return validated.address
  }

  const hdUrl = await fetchUri(hd.token)
  let sdUrl: string | undefined
  if (sd && sd.token !== hd.token) {
    try {
      const candidateSd = await fetchUri(sd.token)
      if (candidateSd !== hdUrl) sdUrl = candidateSd
    } catch { /* SD sub-stream is optional */ }
  }

  const host = new URL(xaddr).hostname
  const displayName = [manufacturer, model].filter(Boolean).join(' ').trim() || host
  return {
    xaddr,
    name: displayName,
    ...(manufacturer ? { manufacturer } : {}),
    ...(model ? { model } : {}),
    profiles,
    hasHd: true,
    hasSd: !!sdUrl,
    hasAudio: hd.hasAudio || !!sd?.hasAudio,
    hdUrl,
    sdUrl
  }
}

export function parseStoredOnvifCameras(record: SourceRecord | null): StoredOnvifCamera[] {
  if (!record?.metadata.cameras) return []
  try {
    const parsed = JSON.parse(record.metadata.cameras)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((c): c is StoredOnvifCamera =>
      !!c && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.hdUrl === 'string'
    )
  } catch {
    return []
  }
}

export class OnvifProvider implements CameraProvider {
  readonly id = 'onvif'
  readonly name = 'ONVIF'

  constructor(private readonly sourceVault: SourceVault) {}

  setupSchema(): SetupField[] {
    return [
      { name: 'xaddr', type: 'url', label: 'Camera IP or ONVIF URL', placeholder: '192.168.1.50', required: true },
      { name: 'username', type: 'text', label: 'Camera username', required: false },
      { name: 'password', type: 'password', label: 'Camera password', required: false, secret: true },
      { name: 'name', type: 'text', label: 'Camera name (optional)', required: false },
      { name: 'groupLabel', type: 'text', label: 'Site / Group', placeholder: 'Local ONVIF', required: false }
    ]
  }

  async connect(): Promise<ConnectResult> {
    return { status: 'connected' }
  }

  async listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<Camera[]> {
    const record = this.sourceVault.get(instanceId)
    const items = parseStoredOnvifCameras(record)
    const sourceName = label || record?.label || 'ONVIF Cameras'
    return items.map(cam => {
      const username = secrets.get(`cam:${cam.id}:user`) ?? ''
      const password = secrets.get(`cam:${cam.id}:pass`) ?? ''
      const streams: Stream[] = [
        { label: 'HD', transport: 'rtsp', address: cam.hdUrl, username, password }
      ]
      if (cam.sdUrl) {
        streams.push({ label: 'SD', transport: 'rtsp', address: cam.sdUrl, username, password })
      }
      return {
        key: makeCameraKey('onvif', instanceId, cam.id),
        sourceId: instanceId,
        sourceName,
        providerId: 'onvif',
        name: cam.name,
        streams,
        capabilities: defaultCapabilities({
          audio: cam.hasAudio,
          cloudHistory: false,
          pushEvents: false
        })
      }
    })
  }

  async addCamera(input: OnvifAddInput, preResolved?: OnvifResolvedDevice): Promise<SourceRecord> {
    const resolved = preResolved ?? await inspectOnvifDevice(input.xaddr, input.username ?? '', input.password ?? '')
    const name = (input.name?.trim() || resolved.name).slice(0, 80)
    const groupLabel = (input.groupLabel?.trim() || 'ONVIF Cameras').slice(0, 64)
    const username = (input.username?.trim() || '').slice(0, 256)
    const password = (input.password || '').slice(0, 512)

    const existing = this.sourceVault.byProvider('onvif').find(s => s.label.toLowerCase() === groupLabel.toLowerCase()) ?? null
    const now = Date.now()
    const camId = `cam-${randomBytes(4).toString('hex')}`
    const newEntry: StoredOnvifCamera = {
      id: camId,
      name,
      xaddr: resolved.xaddr,
      hdUrl: resolved.hdUrl,
      ...(resolved.sdUrl ? { sdUrl: resolved.sdUrl } : {}),
      hasAudio: resolved.hasAudio,
      ...(resolved.manufacturer ? { manufacturer: resolved.manufacturer } : {}),
      ...(resolved.model ? { model: resolved.model } : {})
    }

    if (existing) {
      const updated = await this.sourceVault.update(existing.instanceId, rec => {
        const list = parseStoredOnvifCameras(rec)
        if (list.some(c => c.xaddr.toLowerCase() === resolved.xaddr.toLowerCase() || c.hdUrl.toLowerCase() === resolved.hdUrl.toLowerCase())) {
          throw new SafeError(`This ONVIF camera is already in ${rec.label}. Edit it in Settings → Camera sources instead.`)
        }
        list.push(newEntry)
        rec.metadata.cameras = JSON.stringify(list)
        rec.metadata.status = 'connected'
        rec.metadata.error = ''
        if (username) rec.secrets[`cam:${camId}:user`] = username
        if (password) rec.secrets[`cam:${camId}:pass`] = password
      })
      if (!updated) throw new SafeError('Could not update ONVIF source.')
      return updated
    }

    const instanceId = `onvif-${randomBytes(6).toString('hex')}`
    const secrets: Record<string, string> = {}
    if (username) secrets[`cam:${camId}:user`] = username
    if (password) secrets[`cam:${camId}:pass`] = password

    return this.sourceVault.upsert({
      instanceId,
      providerId: 'onvif',
      label: groupLabel,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      metadata: {
        status: 'connected',
        error: '',
        cameras: JSON.stringify([newEntry])
      },
      secrets
    })
  }

  getCameraConfig(instanceId: string, cameraId: string): EditableCameraInfo {
    const existing = this.sourceVault.get(instanceId)
    if (!existing) throw new SafeError('Camera source not found.')
    const cam = parseStoredOnvifCameras(existing).find(c => c.id === cameraId)
    if (!cam) throw new SafeError('Camera not found.')
    const username = existing.secrets[`cam:${cam.id}:user`] ?? ''
    const hasPassword = Boolean(existing.secrets[`cam:${cam.id}:pass`])
    return {
      instanceId,
      cameraKey: makeCameraKey('onvif', instanceId, cam.id),
      providerId: 'onvif',
      name: cam.name,
      hdUrl: cam.hdUrl,
      ...(cam.sdUrl ? { sdUrl: cam.sdUrl } : {}),
      ...(username ? { username } : {}),
      hasPassword,
      groupLabel: existing.label,
      audio: cam.hasAudio
    }
  }

  async updateCamera(instanceId: string, cameraId: string, input: Omit<CameraUpdateInput, 'instanceId' | 'cameraKey'>): Promise<SourceRecord> {
    const name = input.name.trim()
    if (!name) throw new SafeError('Enter a camera name.')
    const hd = validateStreamUrl(input.hdUrl)
    const sd = input.sdUrl?.trim() ? validateStreamUrl(input.sdUrl) : null
    if (hd.transport !== 'rtsp' || (sd && sd.transport !== 'rtsp')) {
      throw new SafeError('ONVIF cameras require rtsp:// or rtsps:// stream URLs.')
    }

    const username = (input.username?.trim() || hd.embeddedUser || sd?.embeddedUser || '').slice(0, 256)
    const newPassword = (input.password || hd.embeddedPass || sd?.embeddedPass || '').slice(0, 512)

    const updated = await this.sourceVault.update(instanceId, rec => {
      const list = parseStoredOnvifCameras(rec)
      const idx = list.findIndex(c => c.id === cameraId)
      if (idx < 0) throw new SafeError('Camera not found.')
      const prev = list[idx]
      const hasAudio = input.audio !== undefined ? input.audio : prev.hasAudio
      const updatedEntry: StoredOnvifCamera = {
        ...prev,
        id: cameraId,
        name: name.slice(0, 80),
        hdUrl: hd.address,
        hasAudio
      }
      if (sd) updatedEntry.sdUrl = sd.address
      else delete updatedEntry.sdUrl
      list[idx] = updatedEntry
      rec.metadata.cameras = JSON.stringify(list)
      rec.metadata.status = 'connected'
      rec.metadata.error = ''
      if (username) rec.secrets[`cam:${cameraId}:user`] = username
      else delete rec.secrets[`cam:${cameraId}:user`]
      if (input.clearPassword) delete rec.secrets[`cam:${cameraId}:pass`]
      else if (newPassword) rec.secrets[`cam:${cameraId}:pass`] = newPassword
    })
    if (!updated) throw new SafeError('Camera source not found.')
    return updated
  }

  async removeCamera(instanceId: string, cameraId: string): Promise<'updated' | 'empty'> {
    let outcome: 'updated' | 'empty' = 'updated'
    const updated = await this.sourceVault.update(instanceId, rec => {
      const list = parseStoredOnvifCameras(rec)
      const next = list.filter(c => c.id !== cameraId)
      if (next.length === list.length) throw new SafeError('Camera not found.')
      if (next.length === 0) { outcome = 'empty'; return }
      rec.metadata.cameras = JSON.stringify(next)
      delete rec.secrets[`cam:${cameraId}:user`]
      delete rec.secrets[`cam:${cameraId}:pass`]
    })
    if (!updated) throw new SafeError('Camera source not found.')
    return outcome
  }

  async disconnect(): Promise<void> {
    // No persistent remote session to tear down.
  }
}
