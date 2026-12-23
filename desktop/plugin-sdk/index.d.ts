// ArgusView Connector Plugin SDK — TypeScript definitions (apiVersion: 1).
// Plugins run inside an isolated background process, render NO UI of their own,
// and persist all tokens/secrets through the core app's encrypted DPAPI SecretStore.

export type StreamTransport = 'rtsp' | 'hls' | 'webrtc' | 'mjpeg'
export type PluginCapability = 'rtsp' | 'hls' | 'webrtc' | 'mjpeg' | 'history' | 'pushEvents' | 'panelLess'

export interface PluginManifest {
  /** Lowercase letters, numbers, and hyphens (2-41 chars). Cannot be 'rtsp', 'onvif', or 'bridge'. */
  id: string
  name: string
  version: string
  apiVersion: 1
  /** Relative path to CommonJS (.cjs/.js) or ESM (.mjs) entry module. */
  entry: string
  description?: string
  author?: string
  homepage?: string
  capabilities: PluginCapability[]
}

export interface CameraCapabilities {
  continuousStream: boolean
  localAiSupported: boolean
  dvrSupported: boolean
  audio: boolean
  cloudHistory: boolean
  pushEvents: boolean
}

export interface ProviderStream {
  label: string
  transport?: StreamTransport
  address: string
  username: string
  password: string
  headers?: Record<string, string>
}

export interface ProviderCamera {
  key: string
  sourceId?: string
  sourceName?: string
  providerId?: string
  name: string
  streams: ProviderStream[]
  capabilities?: Partial<CameraCapabilities>
}

export interface SetupField {
  name: string
  type: 'text' | 'email' | 'password' | 'url' | 'number'
  label: string
  placeholder?: string
  required?: boolean
  secret?: boolean
}

export type ConnectResult =
  | { status: 'connected'; expiresAt?: number; metadata?: Record<string, string> }
  | { status: 'mfa_required'; prompt: string }
  | { status: 'error'; message: string }

export interface SecretStore {
  get(key: string): string | undefined
  getAll(): Record<string, string>
  set(key: string, value: string): Promise<void>
  setMany(values: Record<string, string>): Promise<void>
  delete(key: string): Promise<void>
  clear(): Promise<void>
}

export interface ArgusPlugin {
  /** Declarative fields rendered natively by ArgusView in Settings -> Camera sources. */
  setupSchema?(): SetupField[] | Promise<SetupField[]>
  /** Authenticate with the camera service/account and store renewable tokens in `secrets`. */
  connect(instanceId: string, config: Record<string, string>, secrets: SecretStore): Promise<ConnectResult>
  /** Optional two-step verification (SMS / TOTP / email code). */
  verify?(instanceId: string, code: string, secrets: SecretStore): Promise<ConnectResult>
  /** Return cameras and stream descriptors for a connected source instance. */
  listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<ProviderCamera[]>
  /** Optional custom WebRTC SDP offer -> SDP answer exchange (for Ring, Nest, etc.). */
  offerWebRtc?(instanceId: string, cameraKey: string, sdpOffer: string, secrets: SecretStore): Promise<string>
  /** Optional JPEG/PNG/WebP data URL (`data:image/jpeg;base64,...`) for sleeping battery cameras. */
  fetchSnapshot?(instanceId: string, cameraKey: string, secrets: SecretStore): Promise<string | null>
  /** Optional cleanup hook when a source is disconnected or uninstalled. */
  disconnect?(instanceId: string): Promise<void>
}
