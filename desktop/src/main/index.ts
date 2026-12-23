import { rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BrowserWindow, Menu, Notification, Tray, app, globalShortcut, ipcMain, nativeImage, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session as electronSession } from 'electron'
import { Updates } from './updates'
import { AccessController, cameraView } from './access'
import { AlertExtras, AlertPreferences } from './alertPrefs'
import { AlertService } from './alertService'
import { registerIpc } from './ipc'
import { LiveStreamHub } from './media/liveStreams'
import { MediaRegistry, SCHEME } from './media/registry'
import { SnapshotService } from './media/snapshot'
import { TimeShiftRecorder } from './media/timeShift'
import { HttpRelay } from './media/httpRelay'
import { RtspRelay } from './media/rtspRelay'
import { WebRtcSessionHub } from './media/webrtcSignaling'
import { detectHardwareEncoder, killAllFfmpeg, setHttpRelay, setRelay, setStreamFixStore, type StreamFix } from './media/ffmpeg'
import { LocalEventStore } from './motion/localEvents'
import { detectAiHardware } from './motion/hardware'
import { hasAccurateModel } from './motion/personDetector'
import { PopupManager } from './popup'
import { AppSession } from './session'
import { extractPluginIntentFromArgv, parsePluginIntent } from './plugins/deepLink'
import { PluginManager } from './plugins/manager'
import { SourceManager } from './sources'
import { openStores } from './store'
import { AppLockVault, SessionVault, SourceVault, WebhookSecretVault } from './vault'
import { loadWindowBounds, nextPopoutBounds } from './windowBounds'
import type { PendingPluginInstall } from '../shared/types'

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }])

// Camera video has no audio track; keep Chromium from suspending it in occluded windows.
app.commandLine.appendSwitch('disable-background-media-suspend')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,BackgroundVideoPauseOptimization')
let pendingPluginInstall: PendingPluginInstall | null = extractPluginIntentFromArgv(process.argv)
let onPluginInstallQueued: ((intent: PendingPluginInstall) => void) | null = null
let onSecondInstanceFocus: (() => void) | null = null
const queuePluginInstall = (intent: PendingPluginInstall | null): void => {
  if (!intent) return
  pendingPluginInstall = intent
  onPluginInstallQueued?.(intent)
}

const startHidden = process.argv.includes('--background') && !pendingPluginInstall
const smoke = !app.isPackaged ? process.env.ARGUSVIEW_SMOKE : undefined
if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', (_event, argv) => {
  const intent = extractPluginIntentFromArgv(argv)
  if (intent) queuePluginInstall(intent)
  else onSecondInstanceFocus?.()
})
app.setAppUserModelId('com.gathin.argusview')
if (!app.isPackaged && process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient('argusview', process.execPath, [resolve(process.argv[1])])
} else {
  app.setAsDefaultProtocolClient('argusview')
}
app.on('open-url', (event, url) => {
  event.preventDefault()
  queuePluginInstall(parsePluginIntent(url))
})
app.on('open-file', (event, filePath) => {
  const intent = parsePluginIntent(filePath)
  if (!intent) return
  event.preventDefault()
  queuePluginInstall(intent)
})

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let awake = true

const resources = (): string => (app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'))

function load(win: BrowserWindow, page: 'index' | 'popup', hash = ''): void {
  const dev = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && dev) void win.loadURL(`${dev}/${page}.html${hash ? '#' + hash : ''}`)
  else void win.loadFile(join(__dirname, `../renderer/${page}.html`), hash ? { hash } : undefined)
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null)
  const userData = app.getPath('userData')
  const cacheRoot = join(userData, 'private-cache')
  TimeShiftRecorder.clearStale(cacheRoot)
  try { rmSync(join(cacheRoot, 'event-clips'), { recursive: true, force: true }) } catch { /* best effort */ }
  const stores = openStores(join(userData, 'preferences'))
  const box = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain: string) => safeStorage.encryptString(plain),
    decrypt: (data: Buffer) => safeStorage.decryptString(data)
  }
  const webhookVault = new WebhookSecretVault(join(userData, 'webhook_vault.bin'), box)
  const options = new AlertPreferences(stores.alerts, webhookVault)
  const extras = new AlertExtras(stores.alertHistory)
  const localEvents = new LocalEventStore(cacheRoot, stores.app.str('localEventsDir', ''))
  const appLock = new AppLockVault(join(userData, 'app_lock_vault.bin'), box)
  const sourceVault = new SourceVault(join(userData, 'sources_vault.bin'), box)
  const vault = new SessionVault(appLock, sourceVault)
  const appSession = new AppSession(join(cacheRoot, 'thumbs'))
  // Camera credentials are applied by the local relays instead of FFmpeg command lines.
  const relay = new RtspRelay()
  try { await relay.start(); setRelay(relay) } catch { setRelay(null) }
  const httpRelay = new HttpRelay()
  try { await httpRelay.start(); setHttpRelay(httpRelay) } catch { setHttpRelay(null) }
  // Per-camera stream workarounds (longer probe, conversion) learned from earlier failures.
  let savedFixes: Record<string, StreamFix> = {}
  try { savedFixes = JSON.parse(stores.app.str('streamFixes', '{}')) as Record<string, StreamFix> } catch { /* start fresh */ }
  setStreamFixStore(savedFixes, value => stores.app.set('streamFixes', JSON.stringify(value)))
  // Finds a working hardware H.264 encoder for compatibility conversion (background, once).
  void detectHardwareEncoder().catch(() => null)
  let aiHardwareProfile: Awaited<ReturnType<typeof detectAiHardware>> | null = null
  const loadAiHardware = async (): Promise<Awaited<ReturnType<typeof detectAiHardware>>> => {
    const profile = await detectAiHardware(hasAccurateModel(), () => app.getGPUInfo('complete').catch(() => app.getGPUInfo('basic')))
    aiHardwareProfile = profile
    return profile
  }
  void loadAiHardware().catch(() => null)
  const live = new LiveStreamHub()
  const webrtc = new WebRtcSessionHub()
  const snapshots = new SnapshotService()
  const media = new MediaRegistry(live)
  const icon = nativeImage.createFromPath(join(resources(), 'icon.png'))
  const preload = join(__dirname, '../preload/index.js')
  const popups = new PopupManager(preload, load)
  popups.setContentProtection(stores.security.bool('contentProtection', true))
  const updates = new Updates()

  electronSession.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  electronSession.defaultSession.setPermissionCheckHandler(() => false)
  // Dev-only Vite HMR WebSocket allowance via onHeadersReceived; packaged production HTML has zero ws://localhost:*.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const devCsp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: vlmedia:; connect-src 'self' vlmedia: ws://localhost:* ws://127.0.0.1:*; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'"
    electronSession.defaultSession.webRequest.onHeadersReceived({ urls: ['http://localhost:*/*', 'http://127.0.0.1:*/*'] }, (details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [devCsp] } })
    })
  }
  protocol.handle(SCHEME, request => media.handle(request))

  const send = (channel: string, payload?: unknown): void => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
  }
  const windowShown = (): boolean => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()

  let alerts!: AlertService
  let mainWindowReady = false
  let releaseMainMedia: (owner?: number | 'all') => void = () => {}
  const contentProtection = (): boolean => stores.security.bool('contentProtection', true)
  const applyContentProtection = (): void => {
    const on = contentProtection()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setContentProtection(on)
    for (const { win } of popouts.values()) if (!win.isDestroyed()) win.setContentProtection(on)
    popups.setContentProtection(on)
  }
  const applyLoginItem = (): void => {
    if (!app.isPackaged) return
    const enabled = appLock.exists() && options.enabled() && options.get('startWithWindows', true)
    app.setLoginItemSettings({ openAtLogin: enabled, args: ['--background'] })
  }
  const applyGlobalHotkeys = (): void => {
    globalShortcut.unregisterAll()
    if (!appLock.exists() || !options.globalHotkeys()) return
    try {
      globalShortcut.register('CommandOrControl+Alt+V', () => {
        if (windowShown()) hideMain()
        else showMain()
      })
      globalShortcut.register('CommandOrControl+Alt+D', () => alerts.dismissPopup('Global shortcut'))
      globalShortcut.register('CommandOrControl+Alt+M', () => {
        const next = !options.get('dnd', false)
        stores.alerts.set('dnd', next)
        if (windowShown()) send('toast', next ? 'Do Not Disturb turned on.' : 'Do Not Disturb turned off.')
      })
    } catch { /* shortcut may already be claimed by another app */ }
  }
  let pendingRenewSource: { instanceId: string; label: string } | null = null
  const sources = new SourceManager(vault, {
    onCamerasLoaded: cameras => {
      appSession.setCameras(cameras)
      send('cameras:updated', cameras.map(cameraView))
    },
    onSourcesChanged: list => send('sources:updated', list),
    startAlerts: () => alerts.start(),
    stopAlerts: () => alerts.stop(),
    alertsEnabled: () => options.enabled()
  })
  const plugins = new PluginManager(join(userData, 'plugins'), sourceVault, {
    onPluginLoaded: host => {
      sources.registerProvider(host)
      send('plugins:updated', plugins.list())
    },
    onPluginUnloaded: pluginId => {
      sources.unregisterProvider(pluginId)
      send('plugins:updated', plugins.list())
    }
  })
  await plugins.loadInstalled()
  const access = new AccessController(appLock, stores.security, stores.alerts, {
    loadCameras: force => sources.listAllCameras(force),
    startAlerts: () => { if (sources.hasAnyEnabledSource()) alerts.start() },
    stopAlerts: () => alerts.stop(),
    alertsEnabled: () => options.enabled(),
    clearSources: () => {
      sources.cancelAuth()
      plugins.stopAllWorkers()
      snapshots.clear()
      options.clearWebhookSecrets()
      sourceVault.clearSync()
      sources.invalidateInventory()
    },
    clearAlertHistory: () => extras.clear(),
    disableAlerts: () => stores.alerts.set('enabled', false),
    onCamerasLoaded: cameras => appSession.setCameras(cameras),
    send: (channel, payload) => {
      if (channel === 'access:expired' || channel === 'access:suspended') { releaseMainMedia(); closePopouts() }
      send(channel, payload)
    },
    hideWindow: () => hideMain()
  }, () => windowShown() || popouts.size > 0)

  // ---- Pop-out camera windows (always on top, survive minimizing the main window) ----
  interface SavedPopout { key: string; hd: boolean; bounds?: { x: number; y: number; width: number; height: number } }
  const popouts = new Map<number, { win: BrowserWindow; key: string; hd: boolean }>()
  const loadSavedPopouts = (): SavedPopout[] => {
    try {
      const parsed = JSON.parse(stores.app.str('savedPopouts', '[]'))
      return Array.isArray(parsed) ? parsed.filter((p): p is SavedPopout => p && typeof p.key === 'string').slice(0, 4) : []
    } catch { return [] }
  }
  const persistPopouts = (): void => {
    const active = [...popouts.values()].filter(p => !p.win.isDestroyed()).map(p => ({ key: p.key, hd: p.hd, bounds: p.win.getNormalBounds() }))
    if (active.length) stores.app.set('savedPopouts', JSON.stringify(active))
  }
  function closePopouts(): void { for (const { win } of [...popouts.values()]) if (!win.isDestroyed()) win.destroy() }
  function closePopoutsForCameras(keys: ReadonlySet<string>): void {
    for (const { win, key } of [...popouts.values()]) {
      if (keys.has(key) && !win.isDestroyed()) win.destroy()
    }
  }
  function openPopout(key: string, hd: boolean, savedBounds?: { x: number; y: number; width: number; height: number }): void {
    if (popouts.size >= 4) { [...popouts.values()][0].win.destroy() }
    const displays = screen.getAllDisplays().map(d => d.workArea)
    const area = mainWindow && !mainWindow.isDestroyed() ? screen.getDisplayMatching(mainWindow.getBounds()).workArea : screen.getPrimaryDisplay().workArea
    const existing = [...popouts.values()].filter(p => !p.win.isDestroyed()).map(p => p.win.getBounds())
    const bounds = savedBounds
      ? (() => {
          const restored = loadWindowBounds(JSON.stringify(savedBounds), displays, { width: 520, height: 340 }, { width: 320, height: 220 })
          return restored.x !== undefined && restored.y !== undefined ? { x: restored.x, y: restored.y, width: restored.width, height: restored.height } : nextPopoutBounds(existing, area)
        })()
      : nextPopoutBounds(existing, area)
    const win = new BrowserWindow({
      ...bounds, minWidth: 320, minHeight: 220, alwaysOnTop: true,
      backgroundColor: '#000000', title: 'ArgusView camera', icon, autoHideMenuBar: true, show: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false, backgroundThrottling: false }
    })
    win.setAlwaysOnTop(true, 'floating')
    win.setContentProtection(contentProtection())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', event => event.preventDefault())
    const id = win.webContents.id
    popouts.set(id, { win, key, hd })
    let saveTimer: NodeJS.Timeout | null = null
    const scheduleSave = (): void => {
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => { saveTimer = null; persistPopouts() }, 300)
    }
    win.on('move', scheduleSave)
    win.on('resize', scheduleSave)
    win.once('ready-to-show', () => { win.show(); persistPopouts() })
    win.on('closed', () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
      popouts.delete(id)
      live.closeOwner(id)
      webrtc.closeOwner(id)
      media.releaseOwner(id)
      // The camera view ends with the last visible ArgusView window.
      if (!popouts.size && !windowShown()) access.suspend('hidden')
    })
    load(win, 'index', 'popout')
  }
  function restorePopouts(): number {
    const saved = loadSavedPopouts().filter(p => !!appSession.camera(p.key))
    if (!saved.length) return 0
    const openKeys = new Set([...popouts.values()].map(p => p.key))
    let opened = 0
    for (const item of saved) {
      if (openKeys.has(item.key)) continue
      openPopout(item.key, item.hd, item.bounds)
      opened++
    }
    return opened
  }

  const showMain = (): void => {
    updates.checkIfStale()
    if (!mainWindow || mainWindow.isDestroyed()) createMain(false)
    else {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  }
  const hideMain = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (options.enabled() && appLock.exists()) mainWindow.hide()
    else { quitting = true; app.quit() }
  }

  alerts = new AlertService({
    vault, sources, options, extras, localEvents, diagnostics: stores.diagnostics, security: stores.security, access, popups, live, media, cacheRoot, icon,
    awake: () => awake,
    transcode: () => stores.app.bool('transcodeVideo', false),
    keepWarmKey: () => (stores.app.bool('keepConnectedBackground', false) ? stores.app.str('keepConnected', '') : ''),
    aiHardware: () => aiHardwareProfile,
    openCamera: (camera, lifetime) => {
      access.requestCamera(camera, lifetime)
      const wasShown = windowShown()
      showMain()
      if (wasShown) send('access:notification-entry')
    },
    foregroundToast: text => { if (!windowShown()) return false; send('toast', text); return true },
    notifyDashboard: payload => { if (windowShown()) send('alert:camera', payload) },
    onCamerasChanged: () => send('cameras:updated', appSession.cameras.map(cameraView)),
    trayStatus: text => updateTray(text)
  })

  ;({ releaseMainMedia } = registerIpc({
    access, alerts, options, extras, localEvents, appLock, sources, plugins, vault, stores, session: appSession, live, webrtc, snapshots, media, cacheRoot,
    recordingsDir: join(userData, 'recordings'), licensesDir: join(resources(), 'licenses'),
    mainWindowId: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : -1),
    popupId: () => popups.webContentsId,
    hideMainWindow: () => hideMain(),
    applyLoginItem,
    applyContentProtection,
    applyGlobalHotkeys,
    windowShown: () => windowShown() || (!mainWindowReady && !!mainWindow && !mainWindow.isDestroyed() && !startHidden && !mainWindow.isMinimized()),
    onScreen: name => {
      keepAwake(stores.security.bool('keepAwake', true) && ['grid', 'single', 'recorded'].includes(name))
      if (pendingRenewSource && access.canView() && !access.notificationOnly && ['grid', 'list', 'settings'].includes(name)) {
        const target = pendingRenewSource
        pendingRenewSource = null
        send('access:renew-prompt', target)
      }
      if (pendingPluginInstall && access.canView() && !access.notificationOnly && ['grid', 'list', 'settings'].includes(name)) {
        send('plugins:pending-install', pendingPluginInstall)
      }
    },
    getPendingPluginInstall: () => pendingPluginInstall,
    clearPendingPluginInstall: () => { pendingPluginInstall = null },
    popoutIds: () => [...popouts.keys()],
    openPopout,
    closePopouts,
    closePopoutsForCameras,
    clearSavedPopouts: () => stores.app.set('savedPopouts', '[]'),
    restorePopouts,
    savedPopoutCount: () => loadSavedPopouts().length,
    popoutCamera: id => { const p = popouts.get(id); return p ? { key: p.key, hd: p.hd } : null },
    setPopoutHd: (id, hd) => { const p = popouts.get(id); if (p) { p.hd = hd; persistPopouts() } },
    updates,
    installUpdate: () => { if (updates.status().state === 'ready') { quitting = true; updates.install() } },
    getAiHardware: () => loadAiHardware()
  }))

  let updateNotifiedKey = ''
  updates.onChange = status => {
    updateTray(trayText)
    if (status.state === 'available' || status.state === 'ready') {
      const notifyKey = `${status.state}:${status.version}`
      if (status.version && notifyKey !== updateNotifiedKey && Notification.isSupported() && !windowShown()) {
        updateNotifiedKey = notifyKey
        const n = new Notification({
          title: status.state === 'ready' ? `ArgusView ${status.version} is ready` : `ArgusView ${status.version} is available`,
          body: status.state === 'ready' ? 'Click to open ArgusView and restart to install.' : 'Click to open ArgusView and download the update.',
          icon
        })
        n.on('click', () => showMain())
        n.show()
      }
    }
    send('update:status', status)
  }
  updates.start()

  // ---- Per-source 30-day sign-in reminder (last three days, at most once a day) ----
  const checkRenewal = (): void => {
    if (!appLock.exists()) return
    const expiring = sources.expiringSources()
    if (!expiring.length) return
    const soonest = expiring.sort((a, b) => (a.expiresAt ?? 0) - (b.expiresAt ?? 0))[0]
    const days = soonest.daysRemaining ?? 1
    if (!options.enabled() || Date.now() - stores.app.num('renewNoticeAt', 0) < 20 * 3600000 || !Notification.isSupported()) return
    stores.app.set('renewNoticeAt', Date.now())
    const n = new Notification({
      title: `ArgusView: renew ${soonest.label} soon`,
      body: `Sign in to ${soonest.label} again within ${days} day${days === 1 ? '' : 's'} to keep its cameras and notifications active.`,
      icon
    })
    n.on('click', () => {
      pendingRenewSource = { instanceId: soonest.instanceId, label: soonest.label }
      showMain()
      if (access.canView() && !access.notificationOnly && ['grid', 'list', 'settings'].includes(access.screen)) {
        const target = pendingRenewSource
        pendingRenewSource = null
        send('access:renew-prompt', target)
      }
    })
    n.show()
  }
  setTimeout(checkRenewal, 60000)
  setInterval(checkRenewal, 3600000)

  let awakeBlocker: number | null = null
  function keepAwake(on: boolean): void {
    if (on && awakeBlocker === null) awakeBlocker = powerSaveBlocker.start('prevent-display-sleep')
    else if (!on && awakeBlocker !== null) { powerSaveBlocker.stop(awakeBlocker); awakeBlocker = null }
  }
  ipcMain.on('popup:height', (event, height: unknown) => {
    if (event.sender.id === popups.webContentsId && typeof height === 'number' && Number.isFinite(height)) popups.resize(height)
  })

  let trayText: string | null = null
  function updateTray(status: string | null): void {
    trayText = status
    if (!tray) return
    tray.setToolTip(status ? `ArgusView · ${status}` : 'ArgusView')
    const updateState = updates.status()
    const alertsOn = appLock.exists() && options.enabled()
    const snoozed = options.snoozedNow()
    const dnd = options.get('dnd', false)
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open ArgusView', click: () => showMain() },
      { label: status ?? 'Notifications off', enabled: false },
      { label: 'Dismiss active popup', click: () => alerts.dismissPopup('Dismiss from tray') },
      ...(alertsOn ? [
        { type: 'separator' as const },
        ...(snoozed
          ? [{ label: 'Resume alerts now', click: () => alerts.snooze(0) }]
          : [{
              label: 'Snooze alerts',
              submenu: [
                { label: '30 minutes', click: () => alerts.snooze(30) },
                { label: '1 hour', click: () => alerts.snooze(60) },
                { label: '2 hours', click: () => alerts.snooze(120) }
              ]
            }]),
        { label: dnd ? 'Disable Do Not Disturb' : 'Do Not Disturb', type: 'checkbox' as const, checked: dnd, click: () => stores.alerts.set('dnd', !dnd) }
      ] : []),
      ...(updateState.state === 'available' ? [{ label: `Download update (${updateState.version})`, click: () => { showMain(); void updates.download() } }] : []),
      ...(updateState.state === 'ready' ? [{ label: `Restart to update to ${updateState.version}`, click: () => { quitting = true; updates.install() } }] : []),
      { type: 'separator' },
      { label: 'Quit ArgusView', click: () => { quitting = true; app.quit() } }
    ]))
  }

  function createMain(hidden: boolean): void {
    const saved = loadWindowBounds(stores.app.str('windowBounds', ''), screen.getAllDisplays().map(d => d.workArea))
    const win = new BrowserWindow({
      width: saved.width, height: saved.height,
      ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
      minWidth: 960, minHeight: 600, show: false, backgroundColor: '#0b1420', title: 'ArgusView', icon,
      autoHideMenuBar: true,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false, backgroundThrottling: false }
    })
    mainWindow = win
    mainWindowReady = false
    const mainId = win.webContents.id
    win.setContentProtection(contentProtection())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event, url) => {
      const dev = process.env.ELECTRON_RENDERER_URL
      if (!app.isPackaged && dev) {
        try { if (new URL(url).origin === new URL(dev).origin) return } catch { /* deny */ }
      }
      event.preventDefault()
    })
    let pendingMaximize = !!saved.maximized
    let boundsTimer: NodeJS.Timeout | null = null
    const persistBounds = (): void => {
      if (win.isDestroyed() || win.isFullScreen()) return
      const b = win.getNormalBounds()
      stores.app.set('windowBounds', JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() }))
    }
    const scheduleBounds = (): void => {
      if (boundsTimer) clearTimeout(boundsTimer)
      boundsTimer = setTimeout(() => { boundsTimer = null; persistBounds() }, 300)
    }
    win.on('resize', scheduleBounds)
    win.on('move', scheduleBounds)
    win.on('maximize', scheduleBounds)
    win.on('unmaximize', scheduleBounds)
    win.on('leave-full-screen', () => send('window:fullscreen', false))
    win.on('enter-full-screen', () => send('window:fullscreen', true))
    win.once('ready-to-show', () => {
      mainWindowReady = true
      if (!hidden) {
        if (pendingMaximize) { pendingMaximize = false; win.maximize() }
        win.show()
      }
    })
    win.on('close', event => {
      persistBounds()
      if (quitting) return
      event.preventDefault()
      hideMain()
    })
    // Minimizing keeps camera access only while a pop-out camera window is open.
    // Even when a pop-out keeps access alive, stop the main window's own background streams.
    const suspend = (): void => {
      keepAwake(false)
      if (!popouts.size) access.suspend('hidden')
      else {
        send('window:visibility', false)
        releaseMainMedia(mainId)
      }
    }
    win.on('hide', suspend)
    win.on('minimize', suspend)
    win.on('show', () => {
      if (pendingMaximize) { pendingMaximize = false; win.maximize() }
      updates.checkIfStale()
      send('window:visibility', true)
      send('access:resume')
    })
    win.on('restore', () => { updates.checkIfStale(); send('window:visibility', true); send('access:resume') })
    win.webContents.on('render-process-gone', () => { keepAwake(false); releaseMainMedia(mainId); access.suspend('hidden') })
    win.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => { if (isMainFrame && !isInPlace) releaseMainMedia(mainId) })
    win.on('closed', () => {
      if (boundsTimer) { clearTimeout(boundsTimer); boundsTimer = null }
      keepAwake(false)
      mainWindowReady = false
      releaseMainMedia(mainId)
      if (mainWindow === win) mainWindow = null
    })
    if (smoke) attachSmoke(win)
    load(win, 'index')
  }

  // Development-only smoke run: ARGUSVIEW_SMOKE=<png path> captures the first screen and exits.
  function attachSmoke(win: BrowserWindow): void {
    win.webContents.on('console-message', event => { process.stdout.write(`[renderer:${event.level}] ${event.message}\n`) })
    win.webContents.on('preload-error', (_e, path, error) => process.stdout.write(`[preload-error] ${path} ${error.message}\n`))
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const image = await win.webContents.capturePage()
        const { writeFileSync } = await import('node:fs')
        writeFileSync(smoke!, image.toPNG())
        process.stdout.write(`[smoke] captured ${smoke}\n`)
        quitting = true
        app.quit()
      }, 4000)
    })
  }

  tray = new Tray(nativeImage.createFromPath(join(resources(), 'tray.png')))
  tray.on('click', () => showMain())
  updateTray(null)

  const sleep = (): void => {
    awake = false
    keepAwake(false)
    closePopouts()
    access.suspend('sleep')
    alerts.power(false)
  }
  const wake = (): void => {
    awake = true
    alerts.power(true)
    if (windowShown()) send('access:resume')
  }
  powerMonitor.on('lock-screen', sleep)
  powerMonitor.on('suspend', sleep)
  powerMonitor.on('unlock-screen', wake)
  powerMonitor.on('resume', () => { if (powerMonitor.getSystemIdleState(1) !== 'locked') wake() })

  onPluginInstallQueued = intent => {
    showMain()
    if (access.canView() && !access.notificationOnly) {
      send('plugins:pending-install', intent)
    }
  }
  onSecondInstanceFocus = () => showMain()
  // before-quit can be cancelled (a window may keep the app in the tray), so shutdown cleanup
  // runs in will-quit, which only fires when the app really exits.
  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', () => {
    keepAwake(false)
    globalShortcut.unregisterAll()
    alerts.dispose()
    plugins.disposeAll()
    releaseMainMedia('all')
    live.closeAll()
    webrtc.closeAll()
    snapshots.clear()
    killAllFfmpeg()
    relay.stop()
    httpRelay.stop()
    updates.stop()
    closePopouts()
    if (tray) { try { tray.destroy() } catch { /* ignore */ } tray = null }
    for (const store of Object.values(stores)) store.commit()
  })
  app.on('window-all-closed', () => { /* stays in the tray while notifications are enabled */ })

  createMain(startHidden)
  if (appLock.exists() && sources.hasAnyEnabledSource() && options.enabled()) alerts.start()
  applyLoginItem()
  applyGlobalHotkeys()
}).catch(() => app.exit(1))
