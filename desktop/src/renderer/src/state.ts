import { createContext, useContext } from 'react'
import type { UpdateStatus } from './api'
import type { CameraView, EntryResult, HistoryView, InstalledPluginInfo, OverviewView, PrefScope, PrefValue, PrefsSnapshot, SourceSummary } from '../../shared/types'

export type Screen =
  | { name: 'blank' }
  | { name: 'loading'; message: string }
  | { name: 'setupPin'; first: string | null; message: string }
  | { name: 'pin'; message: string }
  | { name: 'grid' }
  | { name: 'list' }
  | { name: 'single'; camera: CameraView; hd: boolean; audio: boolean; dvr: boolean; returnTo: 'grid' | 'list' | 'exit'; fullscreen?: boolean }
  | { name: 'manage'; from?: 'settings' }
  | { name: 'refresh'; from?: 'settings' }
  | { name: 'activity'; tab?: 'cloud' | 'local' }
  | { name: 'event'; event: HistoryView; download: boolean; fullscreen?: boolean }
  | { name: 'recorded'; title: string; detail: string; url: string; token: string; streaming: boolean; event: HistoryView | null; localEventId?: string; timings: string; began: number; fullscreen?: boolean }
  | { name: 'recordings'; from?: 'settings' }
  | { name: 'settingsPin'; then: 'settings' | 'manage' | 'changePin' }
  | { name: 'settings' }
  | { name: 'changePin'; old: string | null; next: string | null; message: string }
  | { name: 'renew'; instanceId: string; label: string; step: 'login' | 'mfa'; message: string; returnTo: 'grid' | 'settings' }
  | { name: 'setup'; returnTo: 'settings' | 'grid' }

export interface SettingsIntent {
  /** Show the centered first-run wizard instead of the full Settings sidebar. */
  focused?: boolean
  /** Jump straight into this freshly installed plugin's sign-in form. */
  plugin?: InstalledPluginInfo
  plugins?: InstalledPluginInfo[]
  banner?: string
}
export interface SourcesStart { plugin: InstalledPluginInfo; plugins: InstalledPluginInfo[]; banner?: string; nonce: number }

export interface AppContext {
  screen: Screen
  go(screen: Screen, status?: string): void
  entry(message: string): void
  apply(result: EntryResult): void
  lock(message: string): void
  allCameras: CameraView[]
  cameras: CameraView[]
  setAllCameras(cameras: CameraView[]): void
  prefs: PrefsSnapshot
  setPrefs(prefs: PrefsSnapshot): void
  setPref(scope: PrefScope, key: string, value: PrefValue): Promise<void>
  setPrefsMany(scope: PrefScope, values: Record<string, PrefValue>): Promise<void>
  windowVisible: boolean
  recentAlert: { camera: string; cameraKey: string; kind: string; time: number } | null
  prewarmDashboard(): void
  notificationOnly: boolean
  overview: OverviewView | null
  overviewAt: number
  loadOverview(force: boolean): Promise<OverviewView | null>
  toast(text: string): void
  status: string
  setStatus(text: string): void
  gridPage: number
  setGridPage(page: number): void
  selected: string
  setSelected(key: string): void
  /** Opens Settings (asking for the settings PIN first when needed). `intent` can request the focused first-run layout. */
  openSettings(category?: string, tab?: string, intent?: SettingsIntent): void
  /** True while Settings shows only the centered Add-a-camera wizard (first run), without the category sidebar. */
  settingsFocused: boolean
  setSettingsFocused(on: boolean): void
  /** A one-shot request for Camera sources to open the Add Camera flow at a specific plugin's sign-in. */
  sourcesStart: SourcesStart | null
  consumeSourcesStart(): void
  settingsCategory: string
  setSettingsCategory(category: string): void
  settingsTab: string
  setSettingsTab(tab: string): void
  capacity(): number
  preferredHd(camera: CameraView): boolean
  rememberQuality(camera: CameraView, hd: boolean): void
  showSingle(camera: CameraView, hd: boolean, returnTo: 'grid' | 'list' | 'exit', fullscreen?: boolean): void
  leaveSingle(returnTo: 'grid' | 'list' | 'exit'): void
  transcode: boolean
  /** Every saved camera source (RTSP, ONVIF, stream bridges and connector plugins). */
  sources: SourceSummary[]
  setSources(sources: SourceSummary[]): void
  refreshSources(): Promise<void>
  refreshAccess(): void
  update: UpdateStatus | null
  updateDismissed: boolean
  dismissUpdate(): void
  /** True while a camera or recording is in full screen (hides the global command bar). */
  isFullscreen: boolean
  setIsFullscreen(on: boolean): void
  /** Camera Patrol pause state, shared by the dashboard and the header's Quick controls. */
  patrolPaused: boolean
  setPatrolPaused(paused: boolean | ((prev: boolean) => boolean)): void
  /** Dashboard source-group filter (`providerId:instanceId` or a bare `instanceId`), or null for every camera. */
  sourceFilter: string | null
  setSourceFilter(key: string | null): void
}

export const Ctx = createContext<AppContext | null>(null)

export function useApp(): AppContext {
  const value = useContext(Ctx)
  if (!value) throw new Error('App context unavailable')
  return value
}

export const bool = (map: Record<string, PrefValue>, key: string, fallback: boolean): boolean => (typeof map[key] === 'boolean' ? (map[key] as boolean) : fallback)
export const num = (map: Record<string, PrefValue>, key: string, fallback: number): number => (typeof map[key] === 'number' ? (map[key] as number) : fallback)
export const str = (map: Record<string, PrefValue>, key: string, fallback: string): string => (typeof map[key] === 'string' ? (map[key] as string) : fallback)

export function orderCameras(all: CameraView[], layout: Record<string, PrefValue>): CameraView[] {
  const favorite = (c: CameraView): boolean => bool(layout, 'favorite:' + c.key, false)
  return [...all].sort((a, b) => (favorite(a) ? 0 : 1) - (favorite(b) ? 0 : 1) || num(layout, 'order:' + a.key, Number.MAX_SAFE_INTEGER) - num(layout, 'order:' + b.key, Number.MAX_SAFE_INTEGER))
}

/** True when cameras come from more than one source, so source badges add useful context. */
export function hasMultipleSources(app: Pick<AppContext, 'allCameras' | 'sources'>): boolean {
  return app.sources.length > 1 || new Set(app.allCameras.map(c => c.sourceId)).size > 1
}

/** The instance portion of a source id (`providerId:instanceId` → `instanceId`; bare ids are returned unchanged). */
export const sourceInstance = (id: string): string => id.slice(id.indexOf(':') + 1)

/** True when a camera belongs to a source-group key (full `providerId:instanceId` or bare `instanceId`). */
export function cameraInSource(camera: CameraView, key: string): boolean {
  return camera.sourceId === key || sourceInstance(key) === camera.sourceId || sourceInstance(camera.sourceId) === sourceInstance(key)
}

/** Dashboard cameras after the shared source-group filter is applied. */
export function filteredCameras(cameras: CameraView[], key: string | null): CameraView[] {
  return key ? cameras.filter(c => cameraInSource(c, key)) : cameras
}

/** Human label for a source-group key (saved source label, then a camera's reported source name). */
export function sourceFilterLabel(app: Pick<AppContext, 'sources' | 'allCameras'>, key: string): string {
  const s = app.sources.find(x => `${x.providerId}:${x.instanceId}` === key || x.instanceId === key || x.instanceId === sourceInstance(key))
  return s?.label || app.allCameras.find(c => cameraInSource(c, key))?.sourceName || 'Camera source'
}

/** Resolves a history event to its camera (namespaced key first, legacy panel:device fallback). */
export function cameraForEvent(all: CameraView[], event: HistoryView): CameraView | undefined {
  return all.find(c => (event.cameraKey && c.key === event.cameraKey) || c.key === `${event.panel}:${event.device}`)
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const shortTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const fullFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
export const wallClock = (time: number): string => (time > 0 ? timeFormat.format(time) : '--:--')
export const eventTime = (time: number): string => `${dayFormat.format(time)}  ·  ${shortTime.format(time)}`
export const display = (time: number): string => (time > 0 ? fullFormat.format(time).replace(',', '') : 'None')
export const hourMinute = (time: number): string => shortTime.format(time)
export const playbackClock = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
/** Minutes since midnight (0..1439) → friendly 12-hour time, e.g. 0 → "12:00 AM", 1320 → "10:00 PM". */
export const minuteLabel = (minute: number): string => {
  const normalized = ((Math.round(minute) % 1440) + 1440) % 1440
  const h24 = Math.floor(normalized / 60)
  const m = normalized % 60
  const period = h24 >= 12 ? 'PM' : 'AM'
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h12}:${String(m).padStart(2, '0')} ${period}`
}
export const durationLabel = (seconds: number): string => (seconds < 60 ? `${seconds} seconds` : seconds === 60 ? '1 minute' : `${seconds / 60} minutes`)
