// Built-in Stream Bridge CameraProvider (Phase 6):
// One-click discovery and connection for go2rtc, Frigate NVR, and Home Assistant
// with encrypted local credential/token storage.
import { randomBytes } from 'node:crypto'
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
import type { SourceRecord, SourceVault } from '../vault'
import type { BridgeAddInput, BridgeInspectResult, BridgeKind, BridgeUpdateInput, EditableBridgeInfo } from '../../shared/types'

export interface StoredBridgeCamera {
  id: string
  name: string
  entityId?: string
}

export function normalizeBridgeUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new SafeError('Enter the bridge server URL.')
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) throw new SafeError('Bridge URL contains invalid characters.')
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new SafeError('Enter a valid http:// or https:// bridge URL (e.g. http://192.168.1.20:1984).')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SafeError('Bridge URL must start with http:// or https://.')
  }
  parsed.username = ''
  parsed.password = ''
  parsed.hash = ''
  return parsed.toString().replace(/\/+$/, '')
}

function authHeaders(kind: BridgeKind, username: string, password: string, token: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (kind === 'homeassistant' && token) {
    headers.Authorization = `Bearer ${token}`
  } else if (username || password) {
    headers.Authorization = 'Basic ' + Buffer.from(`${username}:${password}`, 'utf8').toString('base64')
  }
  return headers
}

function humanizeName(raw: string): string {
  return raw
    .replace(/^camera\./i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase())
    .trim() || raw
}

const MAX_BRIDGE_JSON_BYTES = 8 * 1024 * 1024

async function readJsonLimited<T>(res: Response, label: string): Promise<T> {
  if (!res.body) throw new SafeError(`Empty response from ${label}.`)
  const len = Number(res.headers.get('content-length') ?? '0')
  if (len > MAX_BRIDGE_JSON_BYTES) {
    await res.body.cancel().catch(() => {})
    throw new SafeError(`${label} returned an unexpectedly large response.`)
  }
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_BRIDGE_JSON_BYTES) {
      await reader.cancel().catch(() => {})
      throw new SafeError(`${label} returned an unexpectedly large response.`)
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as T
  } catch {
    throw new SafeError(`Unexpected response from ${label}.`)
  }
}

/** Queries a go2rtc, Frigate, or Home Assistant bridge and returns discovered camera names (no secrets). */
export async function inspectBridge(
  kind: BridgeKind,
  rawUrl: string,
  credentials: { username?: string; password?: string; token?: string; rtspPort?: number } = {}
): Promise<BridgeInspectResult> {
  const baseUrl = normalizeBridgeUrl(rawUrl)
  const user = (credentials.username ?? '').trim()
  const pass = credentials.password ?? ''
  const token = (credentials.token ?? '').trim()
  const headers = authHeaders(kind, user, pass, token)

  if (kind === 'go2rtc') {
    const res = await fetch(`${baseUrl}/api/streams`, { headers, redirect: 'manual', signal: AbortSignal.timeout(8000) })
    if (res.status === 401 || res.status === 403) { await res.body?.cancel().catch(() => {}); throw new SafeError('go2rtc authentication failed.') }
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new SafeError(`go2rtc returned HTTP ${res.status}. Check the URL and port (default 1984).`) }
    const data = await readJsonLimited<Record<string, unknown>>(res, 'go2rtc /api/streams')
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SafeError('Unexpected response from go2rtc /api/streams.')
    const names = Object.keys(data).filter(Boolean).sort()
    if (!names.length) throw new SafeError('Connected to go2rtc, but no streams are configured yet.')
    return {
      kind,
      baseUrl,
      serverName: 'go2rtc',
      cameras: names.map(id => ({ id, name: humanizeName(id) }))
    }
  }

  if (kind === 'frigate') {
    const res = await fetch(`${baseUrl}/api/config`, { headers, redirect: 'manual', signal: AbortSignal.timeout(8000) })
    if (res.status === 401 || res.status === 403) { await res.body?.cancel().catch(() => {}); throw new SafeError('Frigate authentication failed.') }
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new SafeError(`Frigate returned HTTP ${res.status}. Check the URL and port (default 5000).`) }
    const data = await readJsonLimited<{ cameras?: Record<string, unknown>; go2rtc?: { streams?: Record<string, unknown> } }>(res, 'Frigate /api/config')
    const camNames = new Set<string>([
      ...Object.keys(data?.cameras ?? {}),
      ...Object.keys(data?.go2rtc?.streams ?? {})
    ])
    const sorted = [...camNames].filter(Boolean).sort()
    if (!sorted.length) throw new SafeError('Connected to Frigate, but no cameras were found in config.')
    return {
      kind,
      baseUrl,
      serverName: 'Frigate NVR',
      cameras: sorted.map(id => ({ id, name: humanizeName(id) }))
    }
  }

  // Home Assistant
  if (!token) throw new SafeError('Enter a Home Assistant Long-Lived Access Token.')
  const res = await fetch(`${baseUrl}/api/states`, { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) })
  if (res.status === 401 || res.status === 403) { await res.body?.cancel().catch(() => {}); throw new SafeError('Home Assistant token was rejected (HTTP 401).') }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new SafeError(`Home Assistant returned HTTP ${res.status}. Check the URL and port (default 8123).`) }
  const states = await readJsonLimited<Array<{ entity_id?: string; attributes?: { friendly_name?: string } }>>(res, 'Home Assistant /api/states')
  if (!Array.isArray(states)) throw new SafeError('Unexpected response from Home Assistant /api/states.')
  const cameras = states
    .filter(s => typeof s?.entity_id === 'string' && s.entity_id.startsWith('camera.'))
    .map(s => {
      const entityId = s.entity_id!
      const id = entityId.slice('camera.'.length)
      const name = typeof s.attributes?.friendly_name === 'string' && s.attributes.friendly_name.trim()
        ? s.attributes.friendly_name.trim()
        : humanizeName(id)
      return { id, name, entityId }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
  if (!cameras.length) throw new SafeError('Connected to Home Assistant, but no camera.* entities were found.')
  return {
    kind,
    baseUrl,
    serverName: 'Home Assistant',
    cameras
  }
}

export function parseStoredBridgeCameras(record: SourceRecord | null): StoredBridgeCamera[] {
  if (!record?.metadata.cameras) return []
  try {
    const parsed = JSON.parse(record.metadata.cameras)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((c): c is StoredBridgeCamera => !!c && typeof c.id === 'string' && typeof c.name === 'string')
  } catch {
    return []
  }
}

export class BridgeProvider implements CameraProvider {
  readonly id = 'bridge'
  readonly name = 'Stream Bridge'

  constructor(private readonly sourceVault: SourceVault) {}

  setupSchema(): SetupField[] {
    return [
      { name: 'baseUrl', type: 'url', label: 'Bridge URL', placeholder: 'http://192.168.1.20:1984', required: true },
      { name: 'label', type: 'text', label: 'Source name', placeholder: 'Home go2rtc', required: false }
    ]
  }

  async connect(): Promise<ConnectResult> {
    return { status: 'connected' }
  }

  async listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<Camera[]> {
    const record = this.sourceVault.get(instanceId)
    if (!record) return []
    const kind = (record.metadata.kind || 'go2rtc') as BridgeKind
    const baseUrl = record.metadata.baseUrl || ''
    if (!baseUrl) return []

    const username = secrets.get('username') ?? ''
    const password = secrets.get('password') ?? ''
    const token = secrets.get('token') ?? ''
    const preferWebRtc = record.metadata.preferWebRtc === 'true'
    const rtspPort = Number(record.metadata.rtspPort || '8554') || 8554
    const sourceName = label || record.label || 'Stream Bridge'

    // Refresh camera list live when reachable; fall back to cached camera list if bridge is temporarily offline.
    let items: StoredBridgeCamera[] = parseStoredBridgeCameras(record)
    try {
      const fresh = await inspectBridge(kind, baseUrl, { username, password, token, rtspPort })
      items = fresh.cameras
      if (JSON.stringify(items) !== record.metadata.cameras) {
        await this.sourceVault.update(instanceId, rec => { rec.metadata.cameras = JSON.stringify(items) })
      }
    } catch {
      if (!items.length) throw new SafeError(`Could not reach ${sourceName}.`)
    }

    const host = new URL(baseUrl).hostname
    return items.map(cam => {
      if (kind === 'homeassistant') {
        const entityId = cam.entityId || `camera.${cam.id}`
        const snapStream: Stream = {
          label: 'SD',
          transport: 'mjpeg',
          address: `${baseUrl}/api/camera_proxy_stream/${encodeURIComponent(entityId)}`,
          username: '',
          password: '',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined
        }
        return {
          key: makeCameraKey('bridge', instanceId, cam.id),
          sourceId: instanceId,
          sourceName,
          providerId: 'bridge',
          name: cam.name,
          streams: [snapStream],
          capabilities: defaultCapabilities({
            continuousStream: false,
            localAiSupported: false,
            dvrSupported: false,
            audio: false,
            cloudHistory: false,
            pushEvents: false
          })
        }
      }

      // go2rtc & Frigate expose both RTSP (port 8554) and WebRTC (WHEP) restreams.
      // Keep the preferred transport first under the same HD quality tier so SD callers
      // (grid tiles, Local AI, DVR, popups) never accidentally flip to the non-preferred transport.
      const rtspStream: Stream = {
        label: preferWebRtc ? 'HD (RTSP)' : 'HD',
        transport: 'rtsp',
        address: `rtsp://${host}:${rtspPort}/${encodeURIComponent(cam.id)}`,
        username,
        password
      }
      const whepPath = kind === 'frigate'
        ? `${baseUrl}/api/go2rtc/api/webrtc?src=${encodeURIComponent(cam.id)}`
        : `${baseUrl}/api/webrtc?src=${encodeURIComponent(cam.id)}`
      const webrtcStream: Stream = {
        label: preferWebRtc ? 'HD' : 'HD (WebRTC)',
        transport: 'webrtc',
        address: whepPath,
        username,
        password
      }
      const streams: Stream[] = preferWebRtc
        ? [webrtcStream, rtspStream]
        : [rtspStream, webrtcStream]

      return {
        key: makeCameraKey('bridge', instanceId, cam.id),
        sourceId: instanceId,
        sourceName,
        providerId: 'bridge',
        name: cam.name,
        streams,
        capabilities: defaultCapabilities({
          continuousStream: true,
          localAiSupported: true,
          dvrSupported: true,
          audio: true,
          cloudHistory: false,
          pushEvents: false
        })
      }
    })
  }

  async fetchSnapshot(instanceId: string, cameraKey: string, secrets: SecretStore): Promise<string | null> {
    const record = this.sourceVault.get(instanceId)
    if (!record || !record.metadata.baseUrl) return null
    const kind = (record.metadata.kind || 'go2rtc') as BridgeKind
    const baseUrl = record.metadata.baseUrl
    const camId = cameraKey.split(':').slice(2).join(':')
    if (!camId) return null

    let url = ''
    const username = secrets.get('username') ?? ''
    const password = secrets.get('password') ?? ''
    const token = secrets.get('token') ?? ''
    const headers: Record<string, string> = {
      ...authHeaders(kind, username, password, token),
      Accept: 'image/jpeg, image/png, image/webp'
    }
    if (kind === 'homeassistant') {
      const entityId = camId.startsWith('camera.') ? camId : `camera.${camId}`
      url = `${baseUrl}/api/camera_proxy/${encodeURIComponent(entityId)}`
    } else if (kind === 'frigate') {
      url = `${baseUrl}/api/${encodeURIComponent(camId)}/latest.jpg`
    } else {
      url = `${baseUrl}/api/frame.jpeg?src=${encodeURIComponent(camId)}`
    }

    try {
      const res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(8000) })
      if (!res.ok || !res.body) { await res.body?.cancel().catch(() => {}); return null }
      const ct = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      const mime = ct === 'image/png' ? 'image/png' : ct === 'image/webp' ? 'image/webp' : (ct === 'image/jpeg' || ct === 'image/jpg') ? 'image/jpeg' : ''
      if (!mime) { await res.body.cancel().catch(() => {}); return null }
      const len = Number(res.headers.get('content-length') ?? '0')
      if (len > 2 * 1024 * 1024) { await res.body.cancel().catch(() => {}); return null }
      const chunks: Uint8Array[] = []
      let total = 0
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.length
        if (total > 2 * 1024 * 1024) { await reader.cancel().catch(() => {}); return null }
        chunks.push(value)
      }
      if (!total) return null
      const buf = Buffer.concat(chunks, total)
      return `data:${mime};base64,${buf.toString('base64')}`
    } catch {
      return null
    }
  }

  async addBridge(input: BridgeAddInput): Promise<SourceRecord> {
    const inspected = await inspectBridge(input.kind, input.baseUrl, {
      username: input.username,
      password: input.password,
      token: input.token,
      rtspPort: input.rtspPort
    })
    const now = Date.now()
    const instanceId = `bridge-${randomBytes(6).toString('hex')}`
    const label = (input.label?.trim() || inspected.serverName).slice(0, 64)
    const secrets: Record<string, string> = {}
    if (input.username?.trim()) secrets.username = input.username.trim()
    if (input.password) secrets.password = input.password
    if (input.token?.trim()) secrets.token = input.token.trim()

    return this.sourceVault.upsert({
      instanceId,
      providerId: 'bridge',
      label,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      metadata: {
        kind: input.kind,
        baseUrl: inspected.baseUrl,
        rtspPort: String(input.rtspPort && input.rtspPort > 0 && input.rtspPort <= 65535 ? input.rtspPort : 8554),
        preferWebRtc: input.preferWebRtc ? 'true' : 'false',
        status: 'connected',
        error: '',
        cameras: JSON.stringify(inspected.cameras)
      },
      secrets
    })
  }

  getBridgeConfig(instanceId: string): EditableBridgeInfo {
    const record = this.sourceVault.get(instanceId)
    if (!record || record.providerId !== 'bridge') throw new SafeError('Stream bridge not found.')
    const kind = (record.metadata.kind || 'go2rtc') as BridgeKind
    const username = record.secrets.username ?? ''
    const rtspPort = Number(record.metadata.rtspPort || '8554') || 8554
    return {
      instanceId,
      kind,
      baseUrl: record.metadata.baseUrl || '',
      label: record.label,
      ...(username ? { username } : {}),
      hasPassword: Boolean(record.secrets.password),
      hasToken: Boolean(record.secrets.token),
      rtspPort,
      preferWebRtc: record.metadata.preferWebRtc === 'true'
    }
  }

  async updateBridge(instanceId: string, input: Omit<BridgeUpdateInput, 'instanceId'>): Promise<SourceRecord> {
    const existing = this.sourceVault.get(instanceId)
    if (!existing || existing.providerId !== 'bridge') throw new SafeError('Stream bridge not found.')
    const kind = (existing.metadata.kind || 'go2rtc') as BridgeKind
    const nextUser = input.username !== undefined ? input.username.trim() : (existing.secrets.username ?? '')
    const nextPass = input.clearPassword ? '' : (input.password || existing.secrets.password || '')
    const nextToken = input.token?.trim() || existing.secrets.token || ''
    const rtspPort = input.rtspPort && input.rtspPort > 0 && input.rtspPort <= 65535
      ? input.rtspPort
      : (Number(existing.metadata.rtspPort || '8554') || 8554)
    const preferWebRtc = input.preferWebRtc !== undefined ? input.preferWebRtc : existing.metadata.preferWebRtc === 'true'

    const inspected = await inspectBridge(kind, input.baseUrl, {
      username: nextUser,
      password: nextPass,
      token: nextToken,
      rtspPort
    })
    const nextLabel = (input.label?.trim() || existing.label || inspected.serverName).slice(0, 64)
    const updated = await this.sourceVault.update(instanceId, rec => {
      rec.label = nextLabel
      rec.metadata.baseUrl = inspected.baseUrl
      rec.metadata.rtspPort = String(rtspPort)
      rec.metadata.preferWebRtc = preferWebRtc ? 'true' : 'false'
      rec.metadata.status = 'connected'
      rec.metadata.error = ''
      rec.metadata.cameras = JSON.stringify(inspected.cameras)
      if (kind === 'homeassistant') {
        if (nextToken) rec.secrets.token = nextToken
      } else {
        if (nextUser) rec.secrets.username = nextUser
        else delete rec.secrets.username
        if (input.clearPassword) delete rec.secrets.password
        else if (nextPass) rec.secrets.password = nextPass
      }
    })
    if (!updated) throw new SafeError('Could not update stream bridge.')
    return updated
  }

  async disconnect(): Promise<void> {
    // Stateless HTTP/RTSP/WHEP bridge.
  }
}
