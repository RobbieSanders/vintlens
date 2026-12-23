// Built-in Manual RTSP / Stream URL CameraProvider.
// Supports local IP cameras and standard stream bridges (go2rtc, Home Assistant, MediaMTX).
// Credentials are stored exclusively in the encrypted SourceVault secrets map.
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
  type Stream,
  type StreamTransport
} from '../core/provider'
import { probeStream, validateStreamUrl } from '../core/streamProbe'
import { resolveWhepUrl } from '../media/webrtcSignaling'
import type { SourceRecord, SourceVault } from '../vault'
import type { CameraUpdateInput, EditableCameraInfo, RtspCameraInput, StreamProbeResult } from '../../shared/types'

export interface StoredRtspCamera {
  id: string
  name: string
  hdUrl: string
  sdUrl?: string
  transport: StreamTransport
  sdTransport?: StreamTransport
  hasAudio: boolean
}

export function parseStoredRtspCameras(record: SourceRecord | null): StoredRtspCamera[] {
  if (!record?.metadata.cameras) return []
  try {
    const parsed = JSON.parse(record.metadata.cameras)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((c): c is StoredRtspCamera =>
      !!c && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.hdUrl === 'string'
    )
  } catch {
    return []
  }
}

export function buildRtspStreamFromInput(input: RtspCameraInput, subStream = false): Stream {
  const raw = subStream ? (input.sdUrl ?? '') : input.hdUrl
  const validated = validateStreamUrl(raw)
  const username = (input.username?.trim() || validated.embeddedUser || '').slice(0, 256)
  const password = (input.password || validated.embeddedPass || '').slice(0, 512)
  return {
    label: subStream ? 'SD' : 'HD',
    transport: validated.transport,
    address: validated.address,
    username,
    password
  }
}

export class RtspProvider implements CameraProvider {
  readonly id = 'rtsp'
  readonly name = 'RTSP / Stream URL'

  constructor(private readonly sourceVault: SourceVault) {}

  setupSchema(): SetupField[] {
    return [
      { name: 'name', type: 'text', label: 'Camera name', placeholder: 'Front Driveway', required: true },
      { name: 'groupLabel', type: 'text', label: 'Site / Group', placeholder: 'Home', required: false },
      { name: 'hdUrl', type: 'url', label: 'HD stream URL', placeholder: 'rtsp://192.168.1.50:554/stream1', required: true },
      { name: 'sdUrl', type: 'url', label: 'SD sub-stream URL (optional)', placeholder: 'rtsp://192.168.1.50:554/stream2', required: false },
      { name: 'username', type: 'text', label: 'Username (optional)', required: false },
      { name: 'password', type: 'password', label: 'Password (optional)', required: false, secret: true }
    ]
  }

  async connect(): Promise<ConnectResult> {
    return { status: 'connected' }
  }

  async listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<Camera[]> {
    const record = this.sourceVault.get(instanceId)
    const items = parseStoredRtspCameras(record)
    const sourceName = label || record?.label || 'RTSP Cameras'
    return items.map(cam => {
      const username = secrets.get(`cam:${cam.id}:user`) ?? ''
      const password = secrets.get(`cam:${cam.id}:pass`) ?? ''
      const streams: Stream[] = [
        { label: 'HD', transport: cam.transport, address: cam.hdUrl, username, password }
      ]
      if (cam.sdUrl) {
        streams.push({ label: 'SD', transport: cam.sdTransport ?? cam.transport, address: cam.sdUrl, username, password })
      }
      const ffmpegFriendly = cam.transport !== 'webrtc' && cam.transport !== 'mjpeg'
      return {
        key: makeCameraKey('rtsp', instanceId, cam.id),
        sourceId: instanceId,
        sourceName,
        providerId: 'rtsp',
        name: cam.name,
        streams,
        capabilities: defaultCapabilities({
          continuousStream: cam.transport !== 'mjpeg',
          localAiSupported: ffmpegFriendly,
          dvrSupported: ffmpegFriendly,
          audio: cam.hasAudio,
          cloudHistory: false,
          pushEvents: false
        })
      }
    })
  }

  private async probeAnyStream(stream: Stream): Promise<StreamProbeResult> {
    if (stream.transport !== 'webrtc') return probeStream(stream)
    // WebRTC/WHEP signaling endpoints cannot be probed by FFmpeg; verify URL reachability via HTTP instead.
    const started = performance.now()
    const whepUrl = resolveWhepUrl(stream.address)
    try {
      const parsed = new URL(whepUrl)
      const headers: Record<string, string> = {}
      if (stream.username || stream.password) {
        headers.Authorization = 'Basic ' + Buffer.from(`${stream.username}:${stream.password}`, 'utf8').toString('base64')
      }
      const res = await fetch(parsed.toString(), { method: 'OPTIONS', headers, redirect: 'manual', signal: AbortSignal.timeout(5000) })
      await res.body?.cancel().catch(() => {})
      if (res.status === 401 || res.status === 403) {
        return { ok: false, latencyMs: Math.round(performance.now() - started), detail: 'WebRTC signaling endpoint rejected credentials (HTTP ' + res.status + ').' }
      }
      return {
        ok: true,
        codec: 'WebRTC',
        latencyMs: Math.round(performance.now() - started),
        detail: `WebRTC/WHEP server reachable (HTTP ${res.status}).`
      }
    } catch {
      return { ok: false, latencyMs: Math.round(performance.now() - started), detail: 'Could not reach WebRTC/WHEP signaling server.' }
    }
  }

  async testConnection(input: RtspCameraInput): Promise<StreamProbeResult> {
    const hdStream = buildRtspStreamFromInput(input, false)
    const hdRes = await this.probeAnyStream(hdStream)
    if (!hdRes.ok) return hdRes
    if (input.sdUrl?.trim()) {
      const sdStream = buildRtspStreamFromInput(input, true)
      const sdRes = await this.probeAnyStream(sdStream)
      if (!sdRes.ok) {
        return {
          ...hdRes,
          ok: false,
          detail: `HD stream connected, but SD sub-stream failed: ${sdRes.detail}`
        }
      }
      return {
        ...hdRes,
        detail: `HD (${hdRes.resolution ?? hdRes.codec ?? 'OK'}) & SD (${sdRes.resolution ?? sdRes.codec ?? 'OK'}) connected.`
      }
    }
    return hdRes
  }

  async addCamera(input: RtspCameraInput): Promise<SourceRecord> {
    const name = input.name.trim()
    if (!name) throw new SafeError('Enter a camera name.')
    const hd = validateStreamUrl(input.hdUrl)
    const sd = input.sdUrl?.trim() ? validateStreamUrl(input.sdUrl) : null

    const hasExplicitAuth = Boolean(input.username?.trim() || input.password)
    const username = (hasExplicitAuth ? (input.username?.trim() ?? '') : (hd.embeddedUser || sd?.embeddedUser || '')).slice(0, 256)
    const password = (hasExplicitAuth ? (input.password ?? '') : (hd.embeddedPass || sd?.embeddedPass || '')).slice(0, 512)
    const groupLabel = (input.groupLabel?.trim() || 'RTSP Cameras').slice(0, 64)
    const hasAudio = input.audio !== false

    // Group cameras sharing the same RTSP site/group label into one source record.
    const existing = this.sourceVault.byProvider('rtsp').find(s => s.label.toLowerCase() === groupLabel.toLowerCase()) ?? null
    const now = Date.now()
    const camId = `cam-${randomBytes(4).toString('hex')}`
    const newEntry: StoredRtspCamera = {
      id: camId,
      name: name.slice(0, 80),
      hdUrl: hd.address,
      ...(sd ? { sdUrl: sd.address } : {}),
      transport: hd.transport,
      ...(sd && sd.transport !== hd.transport ? { sdTransport: sd.transport } : {}),
      hasAudio
    }

    if (existing) {
      const updated = await this.sourceVault.update(existing.instanceId, rec => {
        const list = parseStoredRtspCameras(rec)
        if (list.some(c => c.hdUrl.toLowerCase() === hd.address.toLowerCase())) {
          throw new SafeError(`This camera stream URL is already in ${rec.label}. Edit it in Settings → Camera sources instead.`)
        }
        list.push(newEntry)
        rec.metadata.cameras = JSON.stringify(list)
        rec.metadata.status = 'connected'
        rec.metadata.error = ''
        if (username) rec.secrets[`cam:${camId}:user`] = username
        if (password) rec.secrets[`cam:${camId}:pass`] = password
      })
      if (!updated) throw new SafeError('Could not update RTSP source.')
      return updated
    }

    const instanceId = `rtsp-${randomBytes(6).toString('hex')}`
    const secrets: Record<string, string> = {}
    if (username) secrets[`cam:${camId}:user`] = username
    if (password) secrets[`cam:${camId}:pass`] = password

    return this.sourceVault.upsert({
      instanceId,
      providerId: 'rtsp',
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
    const cam = parseStoredRtspCameras(existing).find(c => c.id === cameraId)
    if (!cam) throw new SafeError('Camera not found.')
    const username = existing.secrets[`cam:${cam.id}:user`] ?? ''
    const hasPassword = Boolean(existing.secrets[`cam:${cam.id}:pass`])
    return {
      instanceId,
      cameraKey: makeCameraKey('rtsp', instanceId, cam.id),
      providerId: 'rtsp',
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

    const username = (input.username?.trim() || hd.embeddedUser || sd?.embeddedUser || '').slice(0, 256)
    const newPassword = (input.password || hd.embeddedPass || sd?.embeddedPass || '').slice(0, 512)

    const updated = await this.sourceVault.update(instanceId, rec => {
      const list = parseStoredRtspCameras(rec)
      const idx = list.findIndex(c => c.id === cameraId)
      if (idx < 0) throw new SafeError('Camera not found.')
      const hasAudio = input.audio !== undefined ? input.audio : list[idx].hasAudio
      list[idx] = {
        id: cameraId,
        name: name.slice(0, 80),
        hdUrl: hd.address,
        ...(sd ? { sdUrl: sd.address } : {}),
        transport: hd.transport,
        ...(sd && sd.transport !== hd.transport ? { sdTransport: sd.transport } : {}),
        hasAudio
      }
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
      const list = parseStoredRtspCameras(rec)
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
