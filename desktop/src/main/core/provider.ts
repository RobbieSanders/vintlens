// Provider-agnostic camera, stream, capability, and plugin contract.
// Built-in sources (RTSP/ONVIF) and external connector plugins (Vivint, Ring, etc.)
// all expose cameras and events through these interfaces.
import type { CameraCapabilities } from '../../shared/types'

export type { CameraCapabilities }
export type StreamTransport = 'rtsp' | 'hls' | 'webrtc' | 'mjpeg'

export interface ProviderStream {
  label: string
  /** Defaults to `'rtsp'` when omitted. */
  transport?: StreamTransport
  /** Never sent to renderer windows. */
  address: string
  username: string
  password: string
  headers?: Record<string, string>
}

export interface ProviderCamera {
  /** Globally unique key: `<providerId>:<instanceId>:<cameraId>`. */
  key: string
  /** Source account / group instanceId that owns this camera. */
  sourceId: string
  /** Display label for the owning source (e.g. "Work Vivint", "Home RTSP"). */
  sourceName: string
  /** Provider type identifier (e.g. "vivint", "rtsp", "onvif", "ring"). */
  providerId: string
  name: string
  streams: ProviderStream[]
  capabilities: CameraCapabilities
}

/** Neutral aliases for media/motion pipelines (provider-agnostic). */
export type Stream = ProviderStream
export type Camera = ProviderCamera

export interface SetupField {
  name: string
  type: 'text' | 'email' | 'password' | 'url' | 'number'
  label: string
  placeholder?: string
  required?: boolean
  /** When true, the core app stores this field in the encrypted SecretStore. */
  secret?: boolean
}

export type ConnectResult =
  | { status: 'connected'; expiresAt?: number; metadata?: Record<string, string> }
  | { status: 'mfa_required'; prompt: string }
  | { status: 'error'; message: string }

export interface ProviderEvent {
  id: string
  sourceId: string
  cameraKey: string
  cameraName: string
  kind: string
  time: number
  arm?: string
  system?: boolean
  playable?: boolean
  hasThumbnail?: boolean
}

/**
 * Per-source encrypted secret store owned by the core app (backed by Windows DPAPI / safeStorage).
 * Each source instance receives a SecretStore scoped strictly to its own instanceId.
 */
export interface SecretStore {
  get(key: string): string | undefined
  getAll(): Record<string, string>
  set(key: string, value: string): Promise<void>
  setMany(values: Record<string, string>): Promise<void>
  delete(key: string): Promise<void>
  clear(): Promise<void>
}

export interface CameraProvider {
  readonly id: string
  readonly name: string
  setupSchema(): SetupField[]
  connect(instanceId: string, config: Record<string, string>, secrets: SecretStore): Promise<ConnectResult>
  verify?(instanceId: string, code: string, secrets: SecretStore): Promise<ConnectResult>
  listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<ProviderCamera[]>
  resolveStream?(cameraKey: string, quality: 'SD' | 'HD'): Promise<ProviderStream>
  /** Optional custom WebRTC SDP offer -> answer exchange for cloud camera plugins (Ring, Nest, etc.). */
  offerWebRtc?(instanceId: string, cameraKey: string, sdpOffer: string, secrets: SecretStore): Promise<string>
  /** Optional snapshot fetcher (`data:image/jpeg;base64,...`) for sleeping battery/cloud cameras. */
  fetchSnapshot?(instanceId: string, cameraKey: string, secrets: SecretStore): Promise<string | null>
  fetchHistory?(instanceId: string, secrets: SecretStore): Promise<ProviderEvent[]>
  subscribeEvents?(instanceId: string, secrets: SecretStore, onEvent: (e: ProviderEvent) => void): () => void
  disconnect(instanceId: string): Promise<void>
}

export function defaultCapabilities(overrides: Partial<CameraCapabilities> = {}): CameraCapabilities {
  return {
    continuousStream: true,
    localAiSupported: true,
    dvrSupported: true,
    audio: true,
    cloudHistory: false,
    pushEvents: false,
    ...overrides
  }
}

function cleanSegment(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9._-]/g, '_') || 'default'
}

/** Builds a globally unique, source-scoped camera key (`<provider>:<instance>:<camera>`). */
export function makeCameraKey(providerId: string, instanceId: string, cameraId: string): string {
  return `${cleanSegment(providerId)}:${cleanSegment(instanceId)}:${cameraId.trim()}`
}

/** Parses a namespaced `<providerId>:<instanceId>:<cameraId>` key (returns null for legacy un-namespaced keys). */
export function parseCameraKey(key: string): { providerId: string; instanceId: string; cameraId: string } | null {
  const first = key.indexOf(':')
  if (first <= 0) return null
  const providerId = key.slice(0, first)
  if (/^[0-9]+$/.test(providerId)) return null
  const second = key.indexOf(':', first + 1)
  if (second <= first + 1 || second >= key.length - 1) return null
  return {
    providerId,
    instanceId: key.slice(first + 1, second),
    cameraId: key.slice(second + 1)
  }
}

/** Picks the best matching HD or SD stream, preferring non-workaround labels first. */
export function selectStream<T extends { label: string }>(streams: T[], hd: boolean): T | null {
  const wanted = hd ? 'HD' : 'SD'
  return streams.find(s => s.label.startsWith(wanted) && !s.label.includes('without Opus'))
    ?? streams.find(s => s.label.startsWith(wanted))
    ?? streams[0]
    ?? null
}
