import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, message, type UpdateStatus } from './api'
import { Ctx, bool, num, orderCameras, type AppContext, type Screen } from './state'
import type { CameraView, EntryResult, OverviewView, PrefScope, PrefValue, PrefsSnapshot, SourceSummary } from '../../shared/types'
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
  const [toastText, setToastText] = useState('')
  const toastTimer = useRef<number | null>(null)
  const showToast = useCallback((text: string) => {
    setToastText(text)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => { toastTimer.current = null; setToastText('') }, 6000)
  }, [])
  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current) }, [])
  const [status, setStatus] = useState('')
  const [gridPage, setGridPage] = useState(0)
  const [selected, setSelected] = useState('')
  const [settingsCategory, setSettingsCategory] = useState('Cameras')
  const [settingsTab, setSettingsTab] = useState('')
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

  const go = useCallback((next: Screen) => { setStatus(''); setScreen(next) }, [])
  useEffect(() => { api.screen(screen.name); if (['grid', 'settings'].includes(screen.name)) refreshAccess() }, [screen, refreshAccess])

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
  const capacity = useCallback(() => {
    const layout = num(prefs.layout, 'layout', 5)
    if (bool(prefs.alerts, 'lowMemory', false) || layout === 1) return 1
    if (layout === 5) return 4 // Spotlight: 1 big + up to 3 side strip
    if (layout === 4 || layout === 6 || layout === 9) return layout
    // Auto (0): fit all visible cameras cleanly up to 9 per page without empty placeholder tiles.
    return Math.min(9, Math.max(1, cameras.length))
  }, [prefs, cameras.length])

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
        const hd = bool(p.app, `singleHD:${camera.key}`, false) && camera.qualities.includes('HD')
        go({ name: 'single', camera, hd, audio: false, dvr: false, returnTo: result.fromNotification ? 'exit' : 'grid' })
        return
      }
    }
    go({ name: 'grid' })
  }, [go, refreshPrefs, refreshSources])

  const entry = useCallback((text: string) => {
    const gen = ++generation.current
    clearStills()
    setOverview(null); setOverviewAt(0); setNotificationOnly(false)
    go({ name: 'loading', message: 'Opening your cameras…' })
    const ensurePrefs = prefsLoadedRef.current ? Promise.resolve(prefsRef.current) : refreshPrefs()
    Promise.all([api.entry(text), ensurePrefs]).then(([result, loadedPrefs]) => { if (gen === generation.current) applyEntry(result, loadedPrefs) },
      e => { if (gen === generation.current) go({ name: 'pin', message: message(e) }) })
  }, [applyEntry, go, refreshPrefs])

  // The main process answers with access:expired, which re-enters the PIN flow.
  const lock = useCallback((text: string) => {
    generation.current++
    clearStills()
    go({ name: 'loading', message: '' })
    api.lock(text).catch(() => entry(text))
  }, [entry, go])

  // A window started in the background stays blank until it is shown (access:resume).
  useEffect(() => { void api.shown().then(shown => (shown ? entry('') : go({ name: 'blank' })), () => entry('')) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const off = [
      api.on('access:expired', payload => {
        const p = payload as { message: string; exit: boolean }
        generation.current++
        clearStills()
        setNotificationOnly(false)
        if (p.exit) go({ name: 'blank' })
        else entry(p.message)
      }),
      api.on('access:suspended', () => { generation.current++; clearStills(); setNotificationOnly(false); setWindowVisible(true); go({ name: 'blank' }) }),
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
    if (!force && overview && Date.now() - overviewAt < 60000) return overview
    const gen = generation.current
    const task = api.overview().then(value => {
      if (gen !== generation.current) return null
      setOverview(value); setOverviewAt(Date.now())
      return value
    }, () => null).finally(() => { overviewLoading.current = null })
    overviewLoading.current = task
    return task
  }, [overview, overviewAt])

  // "Keep connected" camera (e.g. a slow-starting doorbell) stays warm while cameras can be viewed.
  const keepKey = typeof prefs.app.keepConnected === 'string' ? prefs.app.keepConnected : ''
  const keepCamera = allCameras.find(c => c.key === keepKey)
  const viewing = !notificationOnly && !['blank', 'loading', 'setupPin', 'pin', 'settingsPin', 'renew'].includes(screen.name)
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
    if (notificationOnly || !cameras.length) return
    const cap = capacity()
    const pages = Math.max(1, Math.ceil(cameras.length / cap))
    const page = Math.max(0, Math.min(gridPage, pages - 1))
    const visible = cameras.slice(page * cap, page * cap + cap).slice(0, 4)
    const transcode = bool(prefsRef.current.app, 'transcodeVideo', false)
    for (const c of visible) void api.prewarm(c.key, false, transcode).catch(() => {})
  }, [cameras, capacity, gridPage, notificationOnly])

  useEffect(() => {
    if (screen.name !== 'grid' || notificationOnly || popoutsRestoredRef.current) return
    if (bool(prefs.app, 'reopenPopouts', false) && allCameras.length) {
      popoutsRestoredRef.current = true
      void api.restorePopouts().catch(() => {})
    }
  }, [screen.name, notificationOnly, prefs.app, allCameras.length])

  const context: AppContext = {
    screen, go, entry, apply: applyEntry, lock, allCameras, cameras, setAllCameras, prefs, setPrefs, setPref, setPrefsMany, windowVisible, recentAlert, prewarmDashboard, notificationOnly, overview, overviewAt, loadOverview,
    toast: showToast,
    status, setStatus, gridPage, setGridPage, selected, setSelected, settingsCategory, setSettingsCategory, settingsTab, setSettingsTab, capacity,
    openSettings: (category, tab) => {
      if (notificationOnly) { void api.hide(); return }
      if (category) setSettingsCategory(category)
      setSettingsTab(tab ?? '')
      void api.accessState().then(state => go(state.settingsUntil > Date.now() ? { name: 'settings' } : { name: 'settingsPin', then: 'settings' }))
    },
    // HD only when chosen for this camera and the camera's HD works (SD otherwise).
    preferredHd: camera => bool(prefs.app, `singleHD:${camera.key}`, false) && (allCameras.find(c => c.key === camera.key) ?? camera).qualities.includes('HD'),
    rememberQuality: (camera, hd) => { void setPref('app', `singleHD:${camera.key}`, hd) },
    showSingle: (camera, hd, returnTo, fullscreen) => go({ name: 'single', camera, hd, audio: false, dvr: false, returnTo, fullscreen }),
    leaveSingle: returnTo => {
      if (returnTo === 'exit' || notificationOnly) { go({ name: 'blank' }); void api.hide(); return }
      go({ name: returnTo === 'list' ? 'list' : 'grid' })
    },
    transcode: bool(prefs.app, 'transcodeVideo', false),
    sources,
    setSources,
    refreshSources,
    refreshAccess,
    update,
    updateDismissed,
    dismissUpdate: () => setUpdateDismissed(true),
    isFullscreen,
    setIsFullscreen,
    patrolPaused,
    setPatrolPaused
  }
  const header = !isFullscreen && !notificationOnly && showsAppHeader(screen)
  // Single-camera full screen also hides chrome via `.page.fullscreen`, so the drawer follows the header.
  const fullscreenSingle = screen.name === 'single' && !!screen.fullscreen
  const feed = header && !fullscreenSingle && bool(prefs.layout, 'alertFeedOpen', false)

  return (
    <Ctx.Provider value={context}>
      <div className={`app${header ? ' has-app-header' : ''}`}>
        {screen.name !== 'blank' && <UpdateBanner global />}
        {header && <AppHeader />}
        <div className={`app-body${feed ? ' with-feed' : ''}`}>
          <ScreenView screen={screen} />
          {feed && <AlertFeed />}
        </div>
        {toastText && <div key={toastText} className="toast" role="status">{toastText}</div>}
      </div>
    </Ctx.Provider>
  )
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
    case 'event': return <EventLoading key={screen.event.id + screen.download} event={screen.event} download={screen.download} />
    case 'recorded': return <Recorded key={screen.token} {...screen} />
    case 'recordings': return <Recordings from={screen.from} />
    case 'settings': return <Settings />
    case 'renew': return <Renew key={screen.instanceId + ':' + screen.step} {...screen} />
    case 'setup': return <NotificationSetup returnTo={screen.returnTo} />
  }
}
