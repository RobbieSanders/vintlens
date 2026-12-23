// Data shapes shared by the main process and renderer windows. No credentials,
// RTSP addresses or signed media URLs ever cross into the renderer.

export type Quality = 'SD' | 'HD'

export interface CameraCapabilities {
  /** False for sleeping battery cams or rate-limited cloud streams that cannot run 24/7. */
  continuousStream: boolean
  /** True when continuous local frame pulling for offline AI is safe. */
  localAiSupported: boolean
  /** True when continuous local TimeShift DVR recording is supported. */
  dvrSupported: boolean
  /** True when the stream can provide audio. */
  audio: boolean
  /** True when the provider exposes cloud event history / recorded clips. */
  cloudHistory: boolean
  /** True when the provider can push real-time motion/doorbell events. */
  pushEvents: boolean
}

export interface CameraView {
  name: string
  key: string
  qualities: Quality[]
  sourceId: string
  sourceName: string
  providerId: string
  capabilities: CameraCapabilities
}

export interface HistoryView {
  id: string
  kind: string
  camera: string
  cameraKey?: string
  sourceId?: string
  sourceName?: string
  providerId?: string
  time: number
  panel: string
  device: string
  system: boolean
  playable: boolean
  hasThumbnail: boolean
}

export interface SourceArmStatus {
  sourceId: string
  sourceName: string
  arm: string
}

export interface OverviewView {
  arm: string
  sourceArms?: SourceArmStatus[]
  dvr: boolean
  historyAvailable: boolean
  events: HistoryView[]
  signature: string
}

export type EntryResult =
  | { state: 'setup-pin'; message: string }
  | { state: 'pin'; message: string }
  | { state: 'open'; cameras: CameraView[]; target: string | null; notificationOnly: boolean; fromNotification: boolean }

export type SourceStatus = 'connected' | 'expiring' | 'expired' | 'error'

export interface SourceSummary {
  instanceId: string
  providerId: string
  label: string
  enabled: boolean
  status: SourceStatus
  expiresAt?: number
  daysRemaining?: number
  cameraCount?: number
  detail?: string
}

export type SourceAuthResult =
  | { status: 'mfa_required'; prompt: string }
  | { status: 'connected'; source: SourceSummary; cameras: CameraView[] }

export interface StreamProbeResult {
  ok: boolean
  codec?: string
  resolution?: string
  hasAudio?: boolean
  latencyMs?: number
  detail: string
}

export interface RtspCameraInput {
  name: string
  hdUrl: string
  sdUrl?: string
  username?: string
  password?: string
  groupLabel?: string
  audio?: boolean
}

export interface EditableCameraInfo {
  instanceId: string
  cameraKey: string
  providerId: 'rtsp' | 'onvif'
  name: string
  hdUrl: string
  sdUrl?: string
  username?: string
  hasPassword: boolean
  groupLabel: string
  audio: boolean
}

export interface CameraUpdateInput {
  instanceId: string
  cameraKey: string
  name: string
  hdUrl: string
  sdUrl?: string
  username?: string
  password?: string
  clearPassword?: boolean
  audio?: boolean
}

export interface OnvifDiscoveredDevice {
  xaddr: string
  host: string
  port: number
  name: string
  hardware?: string
}

export interface OnvifProfileSummary {
  token: string
  name: string
  width: number
  height: number
  encoding: string
  hasAudio: boolean
}

export interface OnvifInspectResult {
  xaddr: string
  name: string
  manufacturer?: string
  model?: string
  profiles: OnvifProfileSummary[]
  hasHd: boolean
  hasSd: boolean
  hasAudio: boolean
}

export interface OnvifAddInput {
  xaddr: string
  name?: string
  username?: string
  password?: string
  groupLabel?: string
}

export type PluginCapability = 'rtsp' | 'hls' | 'webrtc' | 'mjpeg' | 'history' | 'pushEvents' | 'panelLess'

export interface PluginSetupField {
  name: string
  type: 'text' | 'email' | 'password' | 'url' | 'number'
  label: string
  placeholder?: string
  required?: boolean
  secret?: boolean
}

export interface InstalledPluginInfo {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  homepage?: string
  capabilities: PluginCapability[]
  setupSchema: PluginSetupField[]
  status: 'running' | 'stopped' | 'crashed'
  error?: string
}

export type PendingPluginInstall =
  | { kind: 'url'; url: string; host: string; filename: string; sha256?: string }
  | { kind: 'file'; path: string; filename: string }

export interface CommunityPluginEntry {
  id: string
  name: string
  brand?: string
  version: string
  author: string
  summary: string
  tags: string[]
  downloadUrl: string
  sha256?: string
  repoUrl?: string
  unofficial: boolean
}

export interface CommunityCatalogResult {
  sourceUrl: string
  plugins: CommunityPluginEntry[]
}

export type BridgeKind = 'go2rtc' | 'frigate' | 'homeassistant'

export interface BridgeInspectResult {
  kind: BridgeKind
  baseUrl: string
  serverName: string
  cameras: Array<{ id: string; name: string; entityId?: string }>
}

export interface BridgeAddInput {
  kind: BridgeKind
  baseUrl: string
  label?: string
  username?: string
  password?: string
  token?: string
  rtspPort?: number
  preferWebRtc?: boolean
}

export interface EditableBridgeInfo {
  instanceId: string
  kind: BridgeKind
  baseUrl: string
  label: string
  username?: string
  hasPassword: boolean
  hasToken: boolean
  rtspPort: number
  preferWebRtc: boolean
}

export interface BridgeUpdateInput {
  instanceId: string
  baseUrl: string
  label?: string
  username?: string
  password?: string
  clearPassword?: boolean
  token?: string
  rtspPort?: number
  preferWebRtc?: boolean
}

export interface AccessState {
  sessionUntil: number
  viewUntil: number
  settingsUntil: number
  notificationOnly: boolean
}

export interface StreamRequest {
  cameraKey: string
  hd: boolean
  audio: boolean
  transcode: boolean
  lowLatency: boolean
  deepProbe?: boolean
  purpose: 'grid' | 'single' | 'popup'
}

export interface StreamHandle {
  id: string
  url: string
  quality: Quality
  label: string
  /** Transport used by LiveVideo ('mse' fragmented MP4, 'raw' FFmpeg decoded canvas, or 'webrtc' RTCPeerConnection). */
  transport?: 'mse' | 'raw' | 'webrtc'
  /** True when this camera stream is converted to standard H.264 (remembered compatibility fix). */
  converted?: boolean
  /** True when FFmpeg decodes this stream and sends raw pictures (TV-style fallback). */
  decoded?: boolean
}

export interface WebRtcOfferResponse {
  sessionId: string
  sdpAnswer: string
}

export interface CameraSnapshotResponse {
  image: string | null
  capturedAt: number
  cached: boolean
}

export interface DvrStatus {
  healthy: boolean
  ready: boolean
  availableMs: number
  windowStart: number
  failure: string
  report: string
  playlistUrl: string
  retentionMinutes: number
}

export interface ClipResult {
  url: string
  token: string
}

export interface ImportedRecording {
  name: string
  size: number
  modified: number
}

export interface MotionSample {
  width: number
  height: number
  pixels: Uint8Array
  boxes: DetectionBox[]
}

export interface DetectionBox {
  left: number
  top: number
  right: number
  bottom: number
  confidence: number
  label?: 'person' | 'vehicle' | 'animal'
}

export type PrefValue = string | number | boolean
export type PrefScope = 'alerts' | 'security' | 'layout' | 'app'

export interface PrefsSnapshot {
  alerts: Record<string, PrefValue>
  security: Record<string, PrefValue>
  layout: Record<string, PrefValue>
  app: Record<string, PrefValue>
}

export interface PopupPayload {
  key: string
  camera: string
  kind: string
  title: string
  arm: string
  time: number
  test: boolean
  interactive: boolean
  durationMs: number
  chime: boolean
  speakAlert?: boolean
  fastPreviewBuffer?: boolean
  previewMode: string
  previewAllowed: boolean
  local: null | {
    pixels: Uint8Array
    width: number
    height: number
    boxes: DetectionBox[]
    status: string
    clipUrl: string | null
    deferred: boolean
  }
  hasHistory: boolean
}

export interface CameraAiStatus {
  cameraKey: string
  state: 'idle' | 'connecting' | 'monitoring' | 'paused' | 'error'
  mode: string
  engine: string
  fps: number
  inferenceMs: number
  lastFrameAt: number
  lastDetectionAt: number
  status: string
  error: string
}

export interface AiHardwareProfile {
  cpuModel: string
  cpuThreads: number
  totalRamGb: number
  gpuName: string
  hasCapableGpu: boolean
  hasAccurateModel: boolean
  recommendedModel: 'accurate' | 'fast'
  recommendedGpu: boolean
  summary: string
  reason: string
}

export interface LocalAiEvent {
  id: string
  time: number
  camera: string
  cameraKey: string
  sourceName?: string
  providerId?: string
  kind: string
  confidence: number
  arm: string
  hasClip: boolean
  hasSnapshot: boolean
  boxes: DetectionBox[]
}

export interface SnoozeState {
  until: number
}

export interface DiagnosticsSnapshot {
  values: Record<string, PrefValue>
  monitoring: boolean
  quietNow: boolean
  pollSeconds: number
  durationSeconds: number
  testDurationSeconds: number
  historyLocalTime: boolean
}
