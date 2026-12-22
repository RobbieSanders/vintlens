// Built-in ONVIF LAN Auto-Discovery & Profile Lookup CameraProvider (zero external deps).
// Uses UDP multicast WS-Discovery (239.255.255.250:3702) + SOAP 1.2 with WS-Security
// UsernameToken (SHA-1 PasswordDigest) to discover IP cameras (Reolink, Amcrest, Hikvision,
// Tapo, Dahua, Axis, virtual ONVIF bridges) and pull HD/SD RTSP stream URIs automatically.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createSocket } from 'node:dgram'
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
import type { SourceRecord, SourceVault } from '../vault'
import type { OnvifAddInput, OnvifDiscoveredDevice, OnvifInspectResult, OnvifProfileSummary } from '../../shared/types'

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

function decodeXml(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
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

/** Extracts text inside the first matching XML tag regardless of namespace prefix. */
function tagText(xml: string, localName: string): string {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localName}>`, 'i')
  const m = re.exec(xml)
  return m ? decodeXml(m[1]) : ''
}

/** Extracts all matching XML element blocks (open tag + inner content + close tag). */
function tagBlocks(xml: string, localName: string): Array<{ open: string; inner: string }> {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}\\b([^>]*)>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localName}>`, 'gi')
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

function soapEnvelope(bodyXml: string, username: string, password: string): string {
  const header = buildWsseHeader(username, password)
  return `<?xml version="1.0" encoding="UTF-8"?>`
    + `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">`
    + `${header}<s:Body>${bodyXml}</s:Body></s:Envelope>`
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
  const smaller = profiles.slice(1).filter(p => (p.width * p.height) < hdPixels || p.token !== hd.token)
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
        socket.send(probe1, WSD_PORT, WSD_MULTICAST)
        socket.send(probe2, WSD_PORT, WSD_MULTICAST)
      } catch {
        finish()
      }
    })
  })
}

async function soapPost(url: string, bodyXml: string, username: string, password: string, action?: string): Promise<string> {
  const envelope = soapEnvelope(bodyXml, username, password)
  const contentType = action
    ? `application/soap+xml; charset=utf-8; action="${action}"`
    : 'application/soap+xml; charset=utf-8'
  const headers: Record<string, string> = { 'Content-Type': contentType }
  if (username) {
    headers.Authorization = 'Basic ' + Buffer.from(`${username}:${password}`, 'utf8').toString('base64')
  }
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: envelope,
    redirect: 'manual',
    signal: AbortSignal.timeout(8000)
  })
  const text = await response.text()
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

  // 1. Optional device info (manufacturer / model)
  let manufacturer = ''
  let model = ''
  try {
    const infoXml = await soapPost(xaddr, '<tds:GetDeviceInformation/>', user, password, 'http://www.onvif.org/ver10/device/wsdl/GetDeviceInformation')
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
      user, password, 'http://www.onvif.org/ver10/device/wsdl/GetCapabilities'
    )
    const candidate = parseMediaServiceUri(capXml, xaddr)
    try {
      const u = new URL(candidate)
      if ((u.protocol === 'http:' || u.protocol === 'https:') && isLanHost(u.hostname)) mediaUrl = u.toString()
    } catch { /* keep fallback xaddr */ }
  } catch (e) {
    if (e instanceof SafeError && e.message.includes('authentication')) throw e
  }

  // 3. List media profiles
  const profilesXml = await soapPost(mediaUrl, '<trt:GetProfiles/>', user, password, 'http://www.onvif.org/ver10/media/wsdl/GetProfiles')
  const profiles = parseMediaProfiles(profilesXml)
  if (!profiles.length) throw new SafeError('No compatible video profiles reported by this ONVIF camera.')

  const { hd, sd } = chooseHdAndSdProfiles(profiles)
  if (!hd) throw new SafeError('No compatible video profile found.')

  const fetchUri = async (token: string): Promise<string> => {
    const xml = await soapPost(
      mediaUrl,
      `<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup><trt:ProfileToken>${escapeXml(token)}</trt:ProfileToken></trt:GetStreamUri>`,
      user, password, 'http://www.onvif.org/ver10/media/wsdl/GetStreamUri'
    )
    const rawUri = parseStreamUri(xml)
    if (!rawUri) throw new SafeError('ONVIF camera did not return an RTSP stream URI.')
    return validateStreamUrl(rawUri).address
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
      const list = parseStoredOnvifCameras(existing)
      list.push(newEntry)
      const updated = await this.sourceVault.update(existing.instanceId, rec => {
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

  async disconnect(): Promise<void> {
    // No persistent remote session to tear down.
  }
}
