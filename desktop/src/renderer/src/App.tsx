import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, message, type UpdateStatus } from './api'
import { Ctx, bool, filteredCameras, num, orderCameras, type AppContext, type Screen, type SourcesStart } from './state'
import type { CameraView, EntryResult, InstalledPluginInfo, OverviewView, PendingPluginInstall, PrefScope, PrefValue, PrefsSnapshot, SourceSummary } from '../../shared/types'
import { SetupPin, PinScreen, SettingsPin, ChangePin } from './screens/Auth'
import { Grid, List, Manage, Refresh, UpdateBanner } from './screens/Cameras'
import { Single } from './screens/Single'
import { Activity, EventLoading, Recorded, Recordings } from './screens/Activity'
import { Settings } from './screens/settings/Settings'
import { NotificationSetup } from './screens/settings/NotificationSetup'
import { Renew } from './screens/Renew'
import { Progress, Heading } from './components/ui'
import { AppHeader, showsAppHeader } from './components/AppHeader'
import { AlertFeed } from './components/AlertFeed'
import { clearStills } from './media/LiveVideo'
import { PluginInstallPrompt } from './components/PluginInstallPrompt'
import { installedBanner } from './screens/settings/AddCameraFlow'
import { KeyboardShortcutsDialog, SHORTCUTS_EVENT } from './components/ShortcutsDialog'

const EMPTY_PREFS: PrefsSnapshot = { alerts: {}, security: {}, layout: {}, app: {} }

export function App(): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>({ name: 'loading', message: '' })
  const [allCameras, setAllCameras] = useState<CameraView[]>([])
  const [prefs, setPrefs] = useState<PrefsSnapshot>(EMPTY_PREFS)
  const prefsRef = useRef<PrefsSnapshot>(EMPTY_PREFS)
  const prefsLoadedRef = useRef(false)
  prefsRef.current = prefs
  const [windowVisible, setWindowVisible] = useState(true)
  const [recentAlert, setRecentAlert] = useState<{ camera: string; cameraKey: string; kind: string; time: number } | null>(null)
  const alertClearTimer = useRef<number | null>(null)
  const popoutsRestoredRef = useRef(false)
  const [notificationOnly, setNotificationOnly] = useState(false)
  const [overview, setOverview] = useState<OverviewView | null>(null)
  const [overviewAt, setOverviewAt] = useState(0)
  const overviewRef = useRef<OverviewView | null>(null)
  const overviewAtRef = useRef(0)
  overviewRef.current = overview
  overviewAtRef.current = overviewAt
  const [toastItem, setToastItem] = useState<{ id: number; text: string } | null>(null)
  const toastTimer = useRef<number | null>(null)
  const toastId = useRef(1)
  const showToast = useCallback((text: string) => {
    setToastItem({ id: toastId.current++, text })
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => { toastTimer.current = null; setToastItem(null) }, 6000)
  }, [])
  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    if (alertClearTimer.current) window.clearTimeout(alertClearTimer.current)
  }, [])
  const [status, setStatus] = useState('')
  const [gridPage, setGridPage] = useState(0)
  const [selected, setSelected] = useState('')
  const [settingsCategory, setSettingsCategory] = useState('Cameras')
  const [settingsTab, setSettingsTab] = useState('')
  const [settingsFocused, setSettingsFocused] = useState(false)
  const [sourcesStart, setSourcesStart] = useState<SourcesStart | null>(null)
  const consumeSourcesStart = useCallback(() => setSourcesStart(null), [])
  const [pendingInstall, setPendingInstall] = useState<PendingPluginInstall | null>(null)
  const [sources, setSources] = useState<SourceSummary[]>([])
  const sourcesRef = useRef<SourceSummary[]>([])
  sourcesRef.current = sources
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [updateDismissed, setUpdateDismissed] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [patrolPaused, setPatrolPaused] = useState(false)
  const refreshSources = useCallback(async (): Promise<void> => {
    try { setSources(await api.sources()) } catch { /* keep the last known list */ }
  }, [])
  const refreshAccess = useCallback(() => { void refreshSources() }, [refreshSources])
  const overviewLoading = useRef<Promise<OverviewView | null> | null>(null)
  const screenRef = useRef(screen)
  screenRef.current = screen
  const generation = useRef(0)

  const go = useCallback((next: Screen, nextStatus = '') => { generation.current++; setStatus(nextStatus); setScreen(next) }, [])
  useEffect(() => { api.screen(screen.name); if (['grid', 'settings'].includes(screen.name)) refreshAccess() }, [screen.name, refreshAccess])

  const refreshPrefs = useCallback(async (): Promise<PrefsSnapshot> => {
    try {
      const next = await api.prefs()
      prefsRef.current = next
      prefsLoadedRef.current = true
      setPrefs(next)
      return next
    } catch {
      return prefsRef.current
    }
  }, [])
  useEffect(() => { void refreshPrefs(); api.updateStatus().then(setUpdate, () => {}) }, [refreshPrefs])

  const cameras = useMemo(() => orderCameras(allCameras, prefs.layout).filter(c => !bool(prefs.layout, 'hidden:' + c.key, false)), [allCameras, prefs.layout])
  const [sourceFilter, setSourceFilterState] = useState<string | null>(null)
  const setSourceFilter = useCallback((key: string | null) => { setSourceFilterState(key); setGridPage(0) }, [])
  // The dashboard's working set: visible cameras narrowed to the active source group.
  const dashCameras = useMemo(() => filteredCameras(cameras, sourceFilter), [cameras, sourceFilter])
  // A filter whose source disappeared (or now has no visible cameras) quietly falls back to every camera.
  useEffect(() => { if (sourceFilter && dashCameras.length === 0) setSourceFilter(null) }, [sourceFilter, dashCameras.length, setSourceFilter])
  const capacity = useCallback(() => {
    const layout = num(prefs.layout, 'layout', 5)
    if (bool(prefs.alerts, 'lowMemory', false) || layout === 1) return 1
    if (layout === 5) return 4 // Spotlight: 1 big + up to 3 side strip
    if (layout === 4 || layout === 6 || layout === 9) return layout
    // Auto (0): fit all visible cameras cleanly up to 9 per page without empty placeholder tiles.
    return Math.min(9, Math.max(1, dashCameras.length))
  }, [prefs, dashCameras.length])

  const applyEntry = useCallback((result: EntryResult, currentPrefs?: PrefsSnapshot) => {
    if (result.state === 'setup-pin') { setAllCameras([]); setSources([]); go({ name: 'setupPin', first: null, message: result.message }); return }
    if (result.state === 'pin') { go({ name: 'pin', message: result.message }); return }
    const p = currentPrefs ?? prefsRef.current
    setAllCameras(result.cameras)
    void refreshSources()
    setNotificationOnly(result.notificationOnly)
    void refreshPrefs()
    const last = typeof p.layout.lastCamera === 'string' ? p.layout.lastCamera : ''
    if (last) setSelected(last)
    if (result.target) {
      const camera = result.cameras.find(c => c.key === result.target || c.name === result.target)
        ?? result.cameras.find(c => c.name.toLowerCase() === result.target!.toLowerCase())
      if (camera) {
        const hd = camera.qualities.includes('HD') && (!camera.qualities.includes('SD') || bool(p.app, `singleHD:${camera.key}`, false))
        go({ name: 'single', camera, hd, audio: false, dvr: false, returnTo: result.fromNotification ? 'exit' : 'grid' })
        return
      }
    }
    go({ name: 'grid' })
  }, [go, refreshPrefs, refreshSources])

  const entry = useCallback((text: string) => {
    clearStills()
    setOverview(null); setOverviewAt(0); setNotificationOnly(false)
    go({ name: 'loading', message: 'Opening your cameras…' })
    const gen = generation.current
    const ensurePrefs = prefsLoadedRef.current ? Promise.resolve(prefsRef.current) : refreshPrefs()
    Promise.all([api.entry(text), ensurePrefs]).then(([result, loadedPrefs]) => { if (gen === generation.current) applyEntry(result, loadedPrefs) },
      e => { if (gen === generation.current) go({ name: 'pin', message: message(e) }) })
  }, [applyEntry, go, refreshPrefs])

  // The main process answers with access:expired, which re-enters the PIN flow.
  const lock = useCallback((text: string) => {
    clearStills()
    setRecentAlert(null)
    setPendingInstall(null)
    if (alertClearTimer.current) { window.clearTimeout(alertClearTimer.current); alertClearTimer.current = null }
    go({ name: 'loading', message: '' })
    api.lock(text).catch(() => entry(text))
  }, [entry, go])

  // A window started in the background stays blank until it is shown (access:resume).
  useEffect(() => { void api.shown().then(shown => (shown ? entry('') : go({ name: 'blank' })), () => entry('')) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const off = [
      api.on('access:expired', payload => {
        const p = payload as { message: string; exit: boolean }
        overviewLoading.current = null
        clearStills()
        setNotificationOnly(false)
        setRecentAlert(null)
        setPendingInstall(null)
        if (alertClearTimer.current) { window.clearTimeout(alertClearTimer.current); alertClearTimer.current = null }
        if (p.exit) go({ name: 'blank' })
        else entry(p.message)
      }),
      api.on('access:suspended', () => {
        overviewLoading.current = null
        clearStills()
        setNotificationOnly(false)
        setRecentAlert(null)
        setPendingInstall(null)
        if (alertClearTimer.current) { window.clearTimeout(alertClearTimer.current); alertClearTimer.current = null }
        setWindowVisible(true)
        go({ name: 'blank' })
      }),
      api.on('access:resume', () => { setWindowVisible(true); if (screenRef.current.name === 'blank') entry('') }),
      api.on('window:visibility', visible => setWindowVisible(Boolean(visible))),
      api.on('alert:camera', payload => {
        const p = payload as { camera: string; cameraKey: string; kind: string; time: number }
        if (!p || typeof p.camera !== 'string') return
        setRecentAlert(p)
        if (alertClearTimer.current) window.clearTimeout(alertClearTimer.current)
        alertClearTimer.current = window.setTimeout(() => { alertClearTimer.current = null; setRecentAlert(null) }, 25000)
      }),
      api.on('access:notification-entry', () => entry('')),
      api.on('access:renew-prompt', payload => {
        if (['blank', 'loading', 'setupPin', 'pin', 'settingsPin', 'renew'].includes(screenRef.current.name)) return
        const p = payload as { instanceId?: string; label?: string } | undefined
        const fallback = sourcesRef.current.find(s => s.status === 'expired') ?? sourcesRef.current.find(s => s.status === 'expiring')
        const instanceId = typeof p?.instanceId === 'string' && p.instanceId ? p.instanceId : fallback?.instanceId
        if (!instanceId) return
        const label = (typeof p?.label === 'string' && p.label) || sourcesRef.current.find(s => s.instanceId === instanceId)?.label || 'Camera source'
        go({ name: 'renew', instanceId, label, step: 'login', message: '', returnTo: 'grid' })
      }),
      api.on('sources:updated', payload => { if (Array.isArray(payload)) setSources(payload as SourceSummary[]) }),
      api.on('access:settings-expired', () => {
        if (['settings', 'manage', 'changePin', 'setup'].includes(screenRef.current.name)) go({ name: 'grid' })
      }),
      api.on('toast', text => showToast(String(text))),
      // A plugin link/file was opened (deep link or .avplugin double-click). Never installed silently:
      // it is only queued here and confirmed in a modal once the app is unlocked.
      api.on('plugins:pending-install', payload => {
        if (payload === null) { setPendingInstall(null); return }
        const p = asPendingInstall(payload)
        if (p) setPendingInstall(p)
        else void api.pendingPluginInstall().then(next => setPendingInstall(next ?? null), () => {})
      }),
      // Full camera list across every source (sources added/removed, HD checks, renames).
      api.on('cameras:updated', payload => { if (Array.isArray(payload)) setAllCameras(payload as CameraView[]) }),
      api.on('update:status', payload => {
        const next = payload as UpdateStatus
        setUpdate(prev => {
          if (next.state === 'downloading' || next.state === 'ready' || (next.state === 'available' && prev?.version !== next.version)) setUpdateDismissed(false)
          return next
        })
      })
    ]
    return () => off.forEach(f => f())
  }, [entry, go, showToast])

  // User activity keeps the PIN idle timer alive (onUserInteraction equivalent).
  useEffect(() => {
    let last = 0
    const touch = (): void => { const now = Date.now(); if (now - last > 5000) { last = now; api.touch() } }
    window.addEventListener('mousedown', touch); window.addEventListener('keydown', touch); window.addEventListener('wheel', touch)
    return () => { window.removeEventListener('mousedown', touch); window.removeEventListener('keydown', touch); window.removeEventListener('wheel', touch) }
  }, [])

  const loadOverview = useCallback(async (force: boolean): Promise<OverviewView | null> => {
    if (overviewLoading.current) return overviewLoading.current
    if (!force && overviewRef.current && Date.now() - overviewAtRef.current < 60000) return overviewRef.current
    const gen = generation.current
    const task = api.overview().then(value => {
      if (gen !== generation.current) return null
      setOverview(value); setOverviewAt(Date.now())
      return value
    }, () => null).finally(() => { if (overviewLoading.current === task) overviewLoading.current = null })
    overviewLoading.current = task
    return task
  }, [])

  // "Keep connected" camera (e.g. a slow-starting doorbell) stays warm while cameras can be viewed.
  const keepKey = typeof prefs.app.keepConnected === 'string' ? prefs.app.keepConnected : ''
  const keepCamera = allCameras.find(c => c.key === keepKey)
  const viewing = !notificationOnly && !['blank', 'loading', 'setupPin', 'pin', 'settingsPin', 'renew'].includes(screen.name)
  // The plugin install confirmation only ever appears over an unlocked screen (never over PIN entry).
  const canPrompt = viewing && screen.name !== 'changePin'
  useEffect(() => {
    if (!canPrompt) return
    // Cold start and unlock-after-deep-link: pick up anything the main process queued while locked.
    void api.pendingPluginInstall().then(next => { if (next) setPendingInstall(next) }, () => {})
  }, [canPrompt])
  // `?` opens the keyboard shortcuts cheat sheet on unlocked screens (never while typing or over another modal).
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  useEffect(() => { if (!viewing) setShortcutsOpen(false) }, [viewing])
  useEffect(() => {
    if (!viewing) return
    const open = (): void => setShortcutsOpen(true)
    const key = (e: KeyboardEvent): void => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (document.querySelector('.backdrop')) return
      e.preventDefault()
      setShortcutsOpen(true)
    }
    window.addEventListener(SHORTCUTS_EVENT, open)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener(SHORTCUTS_EVENT, open); window.removeEventListener('keydown', key) }
  }, [viewing])
  // SD (the dashboard quality); an HD camera page starts on it and upgrades.
  const keepHd = false
  const keepTranscode = bool(prefs.app, 'transcodeVideo', false)
  useEffect(() => {
    if (!keepCamera || !viewing) return
    const tick = (): void => { if (document.visibilityState === 'visible') void api.prewarm(keepCamera.key, keepHd, keepTranscode, true).catch(() => {}) }
    // A short delay lets the screen's own cameras connect first.
    const first = window.setTimeout(tick, 1500)
    const timer = window.setInterval(tick, 7000)
    return () => { window.clearTimeout(first); window.clearInterval(timer) }
  }, [keepCamera, viewing, keepHd, keepTranscode])

  const setPref = useCallback(async (scope: PrefScope, key: string, value: PrefValue) => {
    try { setPrefs(await api.setPref(scope, key, value)) } catch (e) { setStatus(message(e)) }
  }, [])
  const setPrefsMany = useCallback(async (scope: PrefScope, values: Record<string, PrefValue>) => {
    try { setPrefs(await api.setPrefs(scope, values)) } catch (e) { setStatus(message(e)) }
  }, [])
  const prewarmDashboard = useCallback(() => {
    if (notificationOnly || !dashCameras.length) return
    const cap = capacity()
    const pages = Math.max(1, Math.ceil(dashCameras.length / cap))
    const page = Math.max(0, Math.min(gridPage, pages - 1))
    const visible = dashCameras.slice(page * cap, page * cap + cap).slice(0, 4)
    const transcode = bool(prefsRef.current.app, 'transcodeVideo', false)
    for (const c of visible) void api.prewarm(c.key, false, transcode).catch(() => {})
  }, [dashCameras, capacity, gridPage, notificationOnly])

  useEffect(() => {
    if (screen.name !== 'grid' || notificationOnly || popoutsRestoredRef.current) return
    if (bool(prefs.app, 'reopenPopouts', false) && allCameras.length) {
      popoutsRestoredRef.current = true
      void api.restorePopouts().catch(() => {})
    }
  }, [screen.name, notificationOnly, prefs.app, allCameras.length])

  const openSettings = useCallback((category?: string, tab?: string, intent?: { focused?: boolean; plugin?: InstalledPluginInfo; plugins?: InstalledPluginInfo[]; banner?: string }) => {
    if (notificationOnly) { void api.hide(); return }
    if (category) setSettingsCategory(category)
    setSettingsTab(tab ?? '')
    setSettingsFocused(!!intent?.focused)
    if (intent?.plugin) setSourcesStart(prev => ({ plugin: intent.plugin!, plugins: intent.plugins ?? [intent.plugin!], banner: intent.banner, nonce: (prev?.nonce ?? 0) + 1 }))
    const gen = generation.current
    void api.accessState().then(state => {
      if (gen !== generation.current) return
      go(state.settingsUntil > Date.now() ? { name: 'settings' } : { name: 'settingsPin', then: 'settings' })
    }, e => setStatus(message(e)))
  }, [notificationOnly, go])

  const preferredHd = useCallback((camera: CameraView) => {
    const live = allCameras.find(c => c.key === camera.key) ?? camera
    return live.qualities.includes('HD') && (!live.qualities.includes('SD') || bool(prefs.app, `singleHD:${camera.key}`, false))
  }, [prefs.app, allCameras])
  const rememberQuality = useCallback((camera: CameraView, hd: boolean) => { void setPref('app', `singleHD:${camera.key}`, hd) }, [setPref])
  const showSingle = useCallback((camera: CameraView, hd: boolean, returnTo: 'grid' | 'list' | 'exit', fullscreen?: boolean) => go({ name: 'single', camera, hd, audio: false, dvr: false, returnTo, fullscreen }), [go])
  const leaveSingle = useCallback((returnTo: 'grid' | 'list' | 'exit') => {
    if (returnTo === 'exit' || notificationOnly) { go({ name: 'blank' }); void api.hide(); return }
    go({ name: returnTo === 'list' ? 'list' : 'grid' })
  }, [go, notificationOnly])
  const dismissUpdate = useCallback(() => setUpdateDismissed(true), [])
  const transcode = bool(prefs.app, 'transcodeVideo', false)

  const context: AppContext = useMemo(() => ({
    screen, go, entry, apply: applyEntry, lock, allCameras, cameras, setAllCameras, prefs, setPrefs, setPref, setPrefsMany, windowVisible, recentAlert, prewarmDashboard, notificationOnly, overview, overviewAt, loadOverview,
    toast: showToast,
    status, setStatus, gridPage, setGridPage, selected, setSelected, settingsCategory, setSettingsCategory, settingsTab, setSettingsTab, capacity,
    settingsFocused, setSettingsFocused, sourcesStart, consumeSourcesStart,
    openSettings,
    preferredHd,
    rememberQuality,
    showSingle,
    leaveSingle,
    transcode,
    sources,
    setSources,
    refreshSources,
    refreshAccess,
    update,
    updateDismissed,
    dismissUpdate,
    isFullscreen,
    setIsFullscreen,
    patrolPaused,
    setPatrolPaused,
    sourceFilter,
    setSourceFilter
  }), [
    screen, go, entry, applyEntry, lock, allCameras, cameras, prefs, setPref, setPrefsMany, windowVisible, recentAlert, prewarmDashboard, notificationOnly, overview, overviewAt, loadOverview,
    showToast, status, gridPage, selected, settingsCategory, settingsTab, capacity,
    settingsFocused, sourcesStart, consumeSourcesStart, openSettings, preferredHd, rememberQuality, showSingle, leaveSingle, transcode,
    sources, refreshSources, refreshAccess, update, updateDismissed, dismissUpdate, isFullscreen, patrolPaused, sourceFilter
  ])
  const header = !isFullscreen && !notificationOnly && showsAppHeader(screen)
  // Fullscreen state (`isFullscreen`) is kept synced by Single and Recorded, so the drawer follows the header cleanly.
  // The Activity page already shows the full event history, so the side Feed drawer is hidden there.
  const feed = header && screen.name !== 'activity' && bool(prefs.layout, 'alertFeedOpen', false)

  return (
    <Ctx.Provider value={context}>
      <div className={`app${header ? ' has-app-header' : ''}`}>
        {screen.name !== 'blank' && <UpdateBanner global />}
        {header && <AppHeader />}
        <div className={`app-body${feed ? ' with-feed' : ''}`}>
          <ScreenView screen={screen} />
          {feed && <AlertFeed />}
        </div>
        {toastItem && <div key={toastItem.id} className="toast" role="status">{toastItem.text}</div>}
        {shortcutsOpen && viewing && <KeyboardShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
        {pendingInstall && canPrompt && (
          <PluginInstallPrompt key={pendingKey(pendingInstall)} pending={pendingInstall}
            onCancel={() => { setPendingInstall(null); void api.clearPendingPluginInstall().catch(() => {}) }}
            onInstalled={(installed: InstalledPluginInfo, plugins: InstalledPluginInfo[]) => {
              setPendingInstall(null)
              void api.clearPendingPluginInstall().catch(() => {})
              showToast(`✓ ${installed.name} installed.`)
              openSettings('Sources', undefined, { focused: allCameras.length === 0, plugin: installed, plugins, banner: installedBanner(installed) })
            }} />
        )}
      </div>
    </Ctx.Provider>
  )
}

const pendingKey = (p: PendingPluginInstall): string => (p.kind === 'url' ? `url:${p.url}` : `file:${p.path}`)

/** Validates a `plugins:pending-install` push payload. */
function asPendingInstall(payload: unknown): PendingPluginInstall | null {
  if (!payload || typeof payload !== 'object') return null
  const p = payload as Record<string, unknown>
  const filename = typeof p.filename === 'string' ? p.filename : ''
  const sha256 = typeof p.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(p.sha256) ? p.sha256.toLowerCase() : undefined
  if (p.kind === 'url' && typeof p.url === 'string' && typeof p.host === 'string') return { kind: 'url', url: p.url, host: p.host, filename, ...(sha256 ? { sha256 } : {}) }
  if (p.kind === 'file' && typeof p.path === 'string') return { kind: 'file', path: p.path, filename }
  return null
}

function ScreenView({ screen }: { screen: Screen }): React.JSX.Element {
  switch (screen.name) {
    case 'blank': return <div className="page" />
    case 'loading': return <div className="page"><Heading title="ArgusView" status={screen.message} />{screen.message && <Progress />}</div>
    case 'setupPin': return <SetupPin key={screen.first === null ? 'choose' : 'confirm'} first={screen.first} message={screen.message} />
    case 'pin': return <PinScreen message={screen.message} />
    case 'settingsPin': return <SettingsPin then={screen.then} />
    case 'changePin': return <ChangePin old={screen.old} next={screen.next} message={screen.message} />
    case 'grid': return <Grid />
    case 'list': return <List />
    case 'manage': return <Manage from={screen.from} />
    case 'refresh': return <Refresh from={screen.from} />
    case 'single': return <Single key={`${screen.camera.key}:${screen.hd}:${screen.audio}:${screen.dvr}`} {...screen} />
    case 'activity': return <Activity initialTab={screen.tab} />
    case 'event': return <EventLoading key={screen.event.id + screen.download} event={screen.event} download={screen.download} fullscreen={screen.fullscreen} />
    case 'recorded': return <Recorded key={screen.token} {...screen} />
    case 'recordings': return <Recordings from={screen.from} />
    case 'settings': return <Settings />
    case 'renew': return <Renew key={screen.instanceId + ':' + screen.step} {...screen} />
    case 'setup': return <NotificationSetup returnTo={screen.returnTo} />
  }
}
