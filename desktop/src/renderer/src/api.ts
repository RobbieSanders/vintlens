import type {
  AccessState, AiHardwareProfile, BridgeAddInput, BridgeInspectResult, CameraAiStatus, CameraSnapshotResponse, CameraView, ClipResult, DiagnosticsSnapshot, DvrStatus, EntryResult, ImportedRecording, InstalledPluginInfo, LocalAiEvent, MotionSample, OnvifAddInput, OnvifDiscoveredDevice, OnvifInspectResult, OverviewView,
  PopupPayload, PrefScope, PrefValue, PrefsSnapshot, RtspCameraInput, SnoozeState, SourceAuthResult, SourceSummary, StreamHandle, StreamProbeResult, StreamRequest, WebRtcOfferResponse
} from '../../shared/types'

const bridge = window.vintlens
const call = <T>(channel: string, ...args: unknown[]): Promise<T> => bridge.invoke(channel, ...args) as Promise<T>

export const api = {
  entry: (message = '') => call<EntryResult>('access:entry', message),
  setupPin: (pin: string) => call<EntryResult>('access:setup-pin', pin),
  unlock: (pin: string) => call<EntryResult>('access:unlock', pin),
  verifySettings: (pin: string) => call<AccessState>('access:verify-settings', pin),
  changePin: (oldPin: string, newPin: string) => call<AccessState>('access:change-pin', oldPin, newPin),
  lock: (message: string) => call<void>('access:lock', message),
  signOut: () => call<void>('access:sign-out'),
  accessState: () => call<AccessState>('access:state'),
  regrant: () => call<AccessState>('access:regrant'),
  screen: (name: string) => bridge.send('access:screen', name),
  touch: () => bridge.send('access:touch'),
  hide: () => call<void>('app:hide'),
  shown: () => call<boolean>('app:shown'),
  version: () => call<string>('app:version'),

  sources: () => call<SourceSummary[]>('sources:list'),
  cancelSourceAuth: () => call<void>('sources:cancel-auth'),
  removeSource: (instanceId: string) => call<{ sources: SourceSummary[]; cameras: CameraView[] }>('sources:remove', instanceId),
  testRtspStream: (input: RtspCameraInput) => call<StreamProbeResult>('sources:rtsp-test', input),
  addRtspCamera: (input: RtspCameraInput) => call<{ source: SourceSummary; cameras: CameraView[] }>('sources:rtsp-add', input),
  discoverOnvif: () => call<OnvifDiscoveredDevice[]>('sources:onvif-discover'),
  inspectOnvif: (xaddr: string, username = '', password = '') => call<OnvifInspectResult>('sources:onvif-inspect', xaddr, username, password),
  addOnvifCamera: (input: OnvifAddInput) => call<{ source: SourceSummary; cameras: CameraView[] }>('sources:onvif-add', input),
  connectPluginSource: (pluginId: string, config: Record<string, string>, label?: string) => call<SourceAuthResult>('sources:plugin-connect', pluginId, config, label ?? ''),
  verifyPluginSource: (pluginId: string, code: string) => call<SourceAuthResult>('sources:plugin-verify', pluginId, code),
  renewPluginSource: (instanceId: string, config: Record<string, string>) => call<SourceAuthResult>('sources:plugin-renew', instanceId, config),
  renewVerifyPluginSource: (instanceId: string, code: string) => call<SourceAuthResult>('sources:plugin-renew-verify', instanceId, code),
  inspectBridge: (input: BridgeAddInput) => call<BridgeInspectResult>('sources:bridge-inspect', input),
  addBridge: (input: BridgeAddInput) => call<{ source: SourceSummary; cameras: CameraView[] }>('sources:bridge-add', input),
  plugins: () => call<InstalledPluginInfo[]>('plugins:list'),
  installPluginZip: () => call<{ installed: InstalledPluginInfo; plugins: InstalledPluginInfo[] } | null>('plugins:install-zip'),
  installPluginFolder: () => call<{ installed: InstalledPluginInfo; plugins: InstalledPluginInfo[] } | null>('plugins:install-folder'),
  installPluginUrl: (url: string) => call<{ installed: InstalledPluginInfo; plugins: InstalledPluginInfo[] }>('plugins:install-url', url),
  uninstallPlugin: (pluginId: string) => call<{ plugins: InstalledPluginInfo[]; sources: SourceSummary[]; cameras: CameraView[] }>('plugins:uninstall', pluginId),

  refreshCameras: () => call<CameraView[]>('cameras:refresh'),
  openStream: (request: StreamRequest) => call<StreamHandle>('stream:open', request),
  closeStream: (id: string) => call<void>('stream:close', id),
  streamError: (id: string) => call<string>('stream:error', id),
  webrtcOffer: (cameraKey: string, hd: boolean, sdpOffer: string) => call<WebRtcOfferResponse>('stream:webrtc-offer', cameraKey, hd, sdpOffer),
  webrtcClose: (sessionId: string) => call<void>('stream:webrtc-close', sessionId),
  cameraSnapshot: (cameraKey: string, force = false) => call<CameraSnapshotResponse>('stream:snapshot', cameraKey, force),
  dvrStart: (cameraKey: string, hd: boolean, transcode: boolean) => call<string>('dvr:start', cameraKey, hd, transcode),
  dvrStatus: (id: string) => call<DvrStatus>('dvr:status', id),
  dvrStop: (id: string) => call<void>('dvr:stop', id),

  overview: () => call<OverviewView>('history:overview'),
  thumbnails: (ids: string[]) => call<Record<string, string>>('history:thumbnails', ids),
  streamClip: (id: string) => call<ClipResult & { timings: string }>('history:stream', id),
  downloadClip: (id: string) => call<ClipResult>('history:download', id),
  saveEventClip: (id: string, token: string) => call<string | null>('history:save-clip', id, token),
  streamFailed: (message: string) => call<void>('history:stream-failed', message),
  streamStarted: (timings: string, totalMs: number) => call<void>('history:stream-started', timings, totalMs),
  cancelClip: () => call<void>('history:cancel'),
  remoteStatus: (token: string) => call<{ status: number; blocked: boolean }>('media:remote-status', token),
  release: (token: string) => call<void>('media:release', token),
  recordings: () => call<{ folder: string; items: ImportedRecording[] }>('recordings:list'),
  openRecordingsFolder: () => call<void>('recordings:open-folder'),
  playRecording: (name: string) => call<ClipResult>('recordings:play', name),

  prefs: () => call<PrefsSnapshot>('prefs:get'),
  setPref: (scope: PrefScope, key: string, value: PrefValue) => call<PrefsSnapshot>('prefs:set', scope, key, value),
  setPrefs: (scope: PrefScope, values: Record<string, PrefValue>) => call<PrefsSnapshot>('prefs:set-many', scope, values),
  applyProfile: (name: string) => call<PrefsSnapshot>('prefs:profile', name),
  setPreviewMode: (mode: string) => call<PrefsSnapshot>('prefs:preview-mode', mode),
  setPopupDuration: (seconds: number) => call<PrefsSnapshot>('prefs:duration', seconds),
  setLocalCamera: (key: string) => call<PrefsSnapshot>('prefs:local-camera', key),
  localCamera: () => call<string>('prefs:local-camera-get'),
  localCameras: () => call<string[]>('prefs:local-cameras-get'),
  setLocalCameras: (keys: string[]) => call<PrefsSnapshot>('prefs:local-cameras-set', keys),
  alertCameras: () => call<{ key: string; name: string; enabled: boolean }[]>('prefs:alert-cameras'),
  setAlertCameras: (values: Record<string, boolean>) => call<PrefsSnapshot>('prefs:set-alert-cameras', values),

  testAlert: (delayed: boolean, cameraKey?: string) => call<string>('alerts:test', delayed, cameraKey),
  testResult: () => call<string>('alerts:test-result'),
  dismissAlert: () => call<void>('alerts:dismiss'),
  snoozeAlerts: (minutes: number) => call<SnoozeState>('alerts:snooze', minutes),
  snoozeCamera: (cameraKey: string, minutes: number) => call<PrefsSnapshot>('alerts:snooze-camera', cameraKey, minutes),
  setDnd: (on: boolean) => call<PrefsSnapshot>('alerts:dnd', on),
  ignoreDetectionSpot: (cameraKey: string, box: { left: number; top: number; right: number; bottom: number }) =>
    call<{ added: boolean; reason?: string; prefs: PrefsSnapshot }>('alerts:ignore-spot', cameraKey, box),
  testWebhook: () => call<string>('alerts:test-webhook'),
  motionTest: (open: boolean, cameraKey?: string) => call<void>('motion:test', open, cameraKey),
  motionSample: () => call<MotionSample | null>('motion:sample'),
  motionStatuses: () => call<CameraAiStatus[]>('motion:statuses'),
  aiHardware: () => call<AiHardwareProfile>('motion:hardware'),
  grabMotionFrame: (cameraKey: string) => call<{ width: number; height: number; pixels: Uint8Array } | null>('motion:grab-frame', cameraKey),
  localEvents: () => call<{ items: LocalAiEvent[]; bytes: number }>('local-events:list'),
  localEventsDir: () => call<{ dir: string; custom: boolean }>('local-events:dir'),
  chooseLocalEventsDir: () => call<{ dir: string; custom: boolean } | null>('local-events:choose-dir'),
  resetLocalEventsDir: () => call<{ dir: string; custom: boolean }>('local-events:reset-dir'),
  localEventSnapshot: (id: string) => call<string | null>('local-events:snapshot', id),
  playLocalEvent: (id: string) => call<ClipResult>('local-events:play', id),
  saveLocalEventClip: (id: string) => call<string | null>('local-events:save-clip', id),
  deleteLocalEvent: (id: string) => call<void>('local-events:delete', id),
  clearLocalEvents: () => call<void>('local-events:clear'),
  diagnostics: () => call<DiagnosticsSnapshot>('diag:snapshot'),
  alertHistory: () => call<string>('diag:alert-history'),
  report: (kind: 'recording-health' | 'event-capability' | 'retrieval' | 'smart-drive') => call<string>('diag:report', kind),
  licenses: () => call<string>('diag:licenses'),
  putDiagnostic: (key: string, value: string) => call<void>('diag:put', key, value),

  prewarm: (cameraKey: string, hd: boolean, transcode: boolean, keep = false) => call<void>('stream:prewarm', cameraKey, hd, transcode, keep),
  streamTiming: (id: string) => call<string>('stream:timing', id),
  streamNeedsConversion: (cameraKey: string, hd: boolean) => call<void>('stream:needs-conversion', cameraKey, hd),
  clearStreamFixes: () => call<void>('stream:clear-fixes'),
  streamHdUnavailable: (cameraKey: string) => call<CameraView | null>('stream:hd-unavailable', cameraKey),
  streamIsOpen: (cameraKey: string, hd: boolean, transcode: boolean) => call<boolean>('stream:is-open', cameraKey, hd, transcode),
  saveSnapshot: (dataUrl: string, cameraName: string) => call<string | null>('media:save-snapshot', dataUrl, cameraName),
  saveDvrClip: (id: string, seconds: number, cameraName: string) => call<string | null>('dvr:save-clip', id, seconds, cameraName),
  fullscreen: (on?: boolean) => call<boolean>('app:fullscreen', on),
  popout: (cameraKey: string, hd: boolean) => call<void>('popout:open', cameraKey, hd),
  restorePopouts: () => call<number>('popout:restore'),
  savedPopoutCount: () => call<number>('popout:saved-count'),
  popoutOnTop: (on: boolean) => call<boolean>('popout:on-top', on),
  popoutCamera: () => call<{ camera: CameraView; hd: boolean } | null>('popout:camera'),
  popoutSetHd: (hd: boolean) => call<void>('popout:set-hd', hd),
  safeReport: (renderer: Record<string, unknown>) => call<string>('diag:safe-report', renderer),
  updateStatus: () => call<UpdateStatus>('update:status'),
  checkUpdates: () => call<UpdateStatus>('update:check'),
  downloadUpdate: () => call<UpdateStatus>('update:download'),
  installUpdate: () => call<void>('update:install'),

  popupLive: () => call<StreamHandle & { cached: boolean; lookupMs: number }>('popup:live'),
  popupStreamFailed: () => call<void>('popup:stream-failed'),
  popupRecorded: () => call<ClipResult>('popup:recorded'),
  popupRemoteStatus: (token: string) => call<{ status: number; blocked: boolean }>('popup:remote-status', token),
  popupSnapshot: () => call<{ image: string | null; allowed: boolean }>('popup:snapshot'),
  popupAction: (action: 'dismiss' | 'view' | 'escape' | 'mask' | 'snooze30') => call<void>('popup:action', action),
  popupDiag: (key: string, value: string | number) => call<void>('popup:diag', key, value),
  popupHeight: (height: number) => bridge.send('popup:height', height),

  on: (channel: string, listener: (payload: unknown) => void) => bridge.on(channel, listener)
}

export type { PopupPayload }
export interface UpdateStatus {
  state: 'not-configured' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'current' | 'error'
  version: string
  detail: string
  percent?: number
}

export function message(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Network or device error.'
}
