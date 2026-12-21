// IPC surface for renderer windows. Every camera, recording and settings operation is gated
// by the AccessController; popups get a separate, narrower set of handlers.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { BrowserWindow, app, clipboard, dialog, ipcMain, shell, webContents, type IpcMainInvokeEvent } from 'electron'
import { buildSafeReport } from './safeReport'
import type { Updates } from './updates'
import type { AccessController } from './access'
import { cameraView } from './access'
import type { AlertExtras, AlertPreferences } from './alertPrefs'
import type { AlertService } from './alertService'
import { cameraKey, panel } from './core/alertLogic'
import { SafeError, safe } from './core/errors'
import { safeError, thumbnailUrl } from './core/eventClip'
import { validId } from './core/historyClipApi'
import { trusted } from './core/eventClip'
import { selectStream } from './core/provider'
import type { LiveStreamHub } from './media/liveStreams'
import { clearStreamFixes, hdStatus, markConversion, needsConversion, setHdStatus } from './media/ffmpeg'
import { checkHdStream, type HdCheck } from './media/hdCheck'
import type { MediaRegistry } from './media/registry'
import type { SnapshotService } from './media/snapshot'
import { FRAME_HEIGHT, FRAME_WIDTH, TimeShiftRecorder } from './media/timeShift'
import type { WebRtcSessionHub } from './media/webrtcSignaling'
import type { LocalEventStore } from './motion/localEvents'
import { clearTestSample, grabCameraFrame, testSample } from './motion/monitor'
import * as Recordings from './recordings'
import type { AppSession } from './session'
import type { PluginManager } from './plugins/manager'
import type { SourceManager } from './sources'
import type { Stores } from './store'
import type { AppLockVault, SessionVault } from './vault'
import type { AiHardwareProfile, DiagnosticsSnapshot, DvrStatus, ImportedRecording, PrefScope, PrefValue, PrefsSnapshot, StreamHandle, StreamRequest } from '../shared/types'

export interface IpcDeps {
  access: AccessController
  alerts: AlertService
  options: AlertPreferences
  extras: AlertExtras
  localEvents: LocalEventStore
  appLock: AppLockVault
  sources: SourceManager
  plugins: PluginManager
  vault: SessionVault
  stores: Stores
  session: AppSession
  live: LiveStreamHub
  webrtc: WebRtcSessionHub
  snapshots: SnapshotService
  media: MediaRegistry
  cacheRoot: string
  recordingsDir: string
  licensesDir: string
  mainWindowId: () => number
  popupId: () => number
  hideMainWindow: (exit: boolean) => void
  applyLoginItem: () => void
  applyContentProtection: () => void
  applyGlobalHotkeys: () => void
  onScreen: (name: string) => void
  windowShown: () => boolean
  popoutIds: () => number[]
  openPopout: (cameraKey: string, hd: boolean) => void
  restorePopouts: () => number
  savedPopoutCount: () => number
  popoutCamera: (webContentsId: number) => { key: string; hd: boolean } | null
  updates: Updates
  installUpdate: () => void
  getAiHardware: () => Promise<AiHardwareProfile>
}

const VIEW_LAYOUT_KEYS = /^(lastCamera|layout|spotlightCamera|patrolSeconds|alertFeedOpen)$/
const VIEW_APP_KEYS = /^(singleHD:[A-Za-z0-9._:-]+|transcodeVideo)$/

export { selectStream }

export function registerIpc(deps: IpcDeps): { releaseMainMedia: () => void } {
  const { access, alerts, options, appLock, sources, plugins, vault, stores, session, live, webrtc, snapshots, media } = deps
  const recorders = new Map<string, { recorder: TimeShiftRecorder; token: string; owner: number; camera: string }>()
  const files = new Map<string, { path: string; temporary: boolean }>()
  let clipRequest = 0
  let thumbnailRequest = 0

  const fromMain = (event: IpcMainInvokeEvent | Electron.IpcMainEvent): boolean => event.sender.id === deps.mainWindowId()
  const fromPopup = (event: IpcMainInvokeEvent | Electron.IpcMainEvent): boolean => event.sender.id === deps.popupId()
  const fromPopout = (event: IpcMainInvokeEvent | Electron.IpcMainEvent): boolean => deps.popoutIds().includes(event.sender.id)

  // Handlers wrap errors so only display-safe messages reach the renderer.
  const handle = <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => Promise<R> | R, scope: 'main' | 'popup' | 'viewer' = 'main'): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      const allowed = scope === 'popup' ? fromPopup(event) : scope === 'viewer' ? fromMain(event) || fromPopout(event) : fromMain(event)
      if (!allowed) throw new Error('Unauthorized sender')
      try {
        return await fn(event, ...(args as A))
      } catch (e) {
        throw new Error(e instanceof SafeError ? e.message : safe(e))
      }
    })
  }
  const str = (v: unknown, max = 512): string => { if (typeof v !== 'string' || v.length > max) throw new SafeError('Invalid request.'); return v }

  const releaseMainMedia = (): void => {
    const owner = deps.mainWindowId()
    live.closeOwner(owner)
    live.dropIdle()
    webrtc.closeOwner(owner)
    media.releaseOwner(owner)
    for (const [id, entry] of recorders) if (entry.owner === owner) { entry.recorder.close(); recorders.delete(id) }
    for (const [token, file] of files) { if (file.temporary) rmSync(file.path, { force: true }); files.delete(token) }
    clipRequest++; thumbnailRequest++
  }

  // ---- Access (local App PIN lock, decoupled from camera sources) ----
  handle('access:entry', (_e, message: unknown) => access.entry(typeof message === 'string' ? message.slice(0, 300) : ''))
  handle('access:setup-pin', (_e, pin: unknown) => access.setupPin(str(pin, 6)))
  handle('access:unlock', (_e, pin: unknown) => access.unlock(str(pin, 6)))
  handle('access:verify-settings', (_e, pin: unknown) => access.verifySettings(str(pin, 6)))
  handle('access:change-pin', (_e, oldPin: unknown, newPin: unknown) => access.changePin(str(oldPin, 6), str(newPin, 6)))
  handle('access:lock', (_e, message: unknown) => { releaseMainMedia(); sources.cancelAuth(); access.lock(typeof message === 'string' ? message.slice(0, 200) : '') })
  handle('access:sign-out', () => { releaseMainMedia(); sources.cancelAuth(); access.signOut(); session.clear(); deps.localEvents.clear(); deps.applyLoginItem(); deps.applyGlobalHotkeys() })
  handle('access:state', () => access.state())
  handle('access:regrant', () => { access.requireSettings(); access.regrant(); return access.state() })
  ipcMain.on('access:screen', (event, name: unknown) => {
    if (!fromMain(event) || typeof name !== 'string' || name.length >= 32) return
    access.setScreen(name)
    deps.onScreen(name)
  })
  ipcMain.on('access:touch', event => { if (fromMain(event) || fromPopout(event)) access.touch() })
  handle('app:hide', () => deps.hideMainWindow(true))
  handle('app:shown', () => deps.windowShown())

  // ---- Camera sources (per-source connect, MFA, renewal, removal) ----
  handle('sources:list', () => {
    access.requireView()
    return sources.listSummaries()
  })
  handle('sources:vivint-login', (_e, email: unknown, password: unknown, label?: unknown) => {
    access.requireSettings()
    const u = str(email, 320).trim(), p = str(password, 1024)
    const cleanLabel = typeof label === 'string' ? str(label, 64).trim() : ''
    if (!u || !p) throw new SafeError('Enter your email and password.')
    return sources.vivintLogin(u, p, cleanLabel || 'Vivint')
  })
  handle('sources:vivint-verify', (_e, code: unknown) => {
    access.requireSettings()
    return sources.vivintVerify(str(code, 16).trim())
  })
  handle('sources:vivint-renew-login', (_e, instanceId: unknown, email: unknown, password: unknown) => {
    access.requireView()
    const id = str(instanceId, 128).trim()
    const u = str(email, 320).trim(), p = str(password, 1024)
    if (!id) throw new SafeError('Select a source to renew.')
    if (!u || !p) throw new SafeError('Enter your email and password.')
    return sources.vivintRenewLogin(id, u, p)
  })
  handle('sources:vivint-renew-verify', (_e, instanceId: unknown, code: unknown) => {
    access.requireView()
    return sources.vivintRenewVerify(str(instanceId, 128).trim(), str(code, 16).trim())
  })
  handle('sources:cancel-auth', () => sources.cancelAuth())
  handle('sources:remove', (_e, instanceId: unknown) => {
    access.requireSettings()
    return sources.remove(str(instanceId, 128).trim())
  })
  const parseRtspInput = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') throw new SafeError('Invalid camera settings.')
    const obj = raw as Record<string, unknown>
    return {
      name: typeof obj.name === 'string' ? str(obj.name, 120) : '',
      hdUrl: str(obj.hdUrl, 1024),
      sdUrl: typeof obj.sdUrl === 'string' && obj.sdUrl.trim() ? str(obj.sdUrl, 1024) : undefined,
      username: typeof obj.username === 'string' ? str(obj.username, 256) : undefined,
      password: typeof obj.password === 'string' ? str(obj.password, 512) : undefined,
      groupLabel: typeof obj.groupLabel === 'string' ? str(obj.groupLabel, 64) : undefined,
      audio: typeof obj.audio === 'boolean' ? obj.audio : true
    }
  }
  handle('sources:rtsp-test', (_e, input: unknown) => {
    access.requireSettings()
    return sources.testRtspStream(parseRtspInput(input))
  })
  handle('sources:rtsp-add', (_e, input: unknown) => {
    access.requireSettings()
    return sources.addRtspCamera(parseRtspInput(input))
  })
  handle('sources:onvif-discover', () => {
    access.requireSettings()
    return sources.discoverOnvif()
  })
  handle('sources:onvif-inspect', (_e, xaddr: unknown, username?: unknown, password?: unknown) => {
    access.requireSettings()
    return sources.inspectOnvif(
      str(xaddr, 512),
      typeof username === 'string' ? str(username, 256) : '',
      typeof password === 'string' ? str(password, 512) : ''
    )
  })
  handle('sources:onvif-add', (_e, raw: unknown) => {
    access.requireSettings()
    if (!raw || typeof raw !== 'object') throw new SafeError('Invalid ONVIF camera settings.')
    const obj = raw as Record<string, unknown>
    return sources.addOnvifCamera({
      xaddr: str(obj.xaddr, 512),
      name: typeof obj.name === 'string' ? str(obj.name, 120) : undefined,
      username: typeof obj.username === 'string' ? str(obj.username, 256) : undefined,
      password: typeof obj.password === 'string' ? str(obj.password, 512) : undefined,
      groupLabel: typeof obj.groupLabel === 'string' ? str(obj.groupLabel, 64) : undefined
    })
  })
  handle('sources:plugin-connect', (_e, pluginId: unknown, rawConfig: unknown, label?: unknown) => {
    access.requireSettings()
    const id = str(pluginId, 64).trim().toLowerCase()
    if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) throw new SafeError('Invalid plugin settings.')
    const config: Record<string, string> = {}
    for (const [k, v] of Object.entries(rawConfig as Record<string, unknown>).slice(0, 32)) {
      if (typeof v === 'string') config[str(k, 64)] = str(v, 2048)
    }
    const cleanLabel = typeof label === 'string' ? str(label, 64).trim() : undefined
    return sources.connectPluginSource(id, config, cleanLabel)
  })
  handle('sources:plugin-verify', (_e, pluginId: unknown, code: unknown) => {
    access.requireSettings()
    return sources.verifyPluginSource(str(pluginId, 64).trim().toLowerCase(), str(code, 32).trim())
  })
  const parseBridgeKind = (v: unknown): 'go2rtc' | 'frigate' | 'homeassistant' => {
    if (v === 'go2rtc' || v === 'frigate' || v === 'homeassistant') return v
    throw new SafeError('Unsupported bridge type.')
  }
  handle('sources:bridge-inspect', (_e, raw: unknown) => {
    access.requireSettings()
    if (!raw || typeof raw !== 'object') throw new SafeError('Invalid bridge settings.')
    const obj = raw as Record<string, unknown>
    return sources.inspectBridge(parseBridgeKind(obj.kind), str(obj.baseUrl, 512), {
      username: typeof obj.username === 'string' ? str(obj.username, 256) : undefined,
      password: typeof obj.password === 'string' ? str(obj.password, 512) : undefined,
      token: typeof obj.token === 'string' ? str(obj.token, 1024) : undefined,
      rtspPort: typeof obj.rtspPort === 'number' && Number.isFinite(obj.rtspPort) ? obj.rtspPort : undefined
    })
  })
  handle('sources:bridge-add', (_e, raw: unknown) => {
    access.requireSettings()
    if (!raw || typeof raw !== 'object') throw new SafeError('Invalid bridge settings.')
    const obj = raw as Record<string, unknown>
    return sources.addBridge({
      kind: parseBridgeKind(obj.kind),
      baseUrl: str(obj.baseUrl, 512),
      label: typeof obj.label === 'string' ? str(obj.label, 64) : undefined,
      username: typeof obj.username === 'string' ? str(obj.username, 256) : undefined,
      password: typeof obj.password === 'string' ? str(obj.password, 512) : undefined,
      token: typeof obj.token === 'string' ? str(obj.token, 1024) : undefined,
      rtspPort: typeof obj.rtspPort === 'number' && Number.isFinite(obj.rtspPort) ? obj.rtspPort : undefined,
      preferWebRtc: typeof obj.preferWebRtc === 'boolean' ? obj.preferWebRtc : false
    })
  })

  // ---- External camera plugins ----
  handle('plugins:list', () => {
    access.requireView()
    return plugins.list()
  })
  handle('plugins:install-zip', async (event, maybePath?: unknown) => {
    access.requireSettings()
    let targetPath = typeof maybePath === 'string' && maybePath.trim() ? str(maybePath, 1024) : ''
    if (!targetPath) {
      const win = BrowserWindow.fromWebContents(event.sender)
      const opts: Electron.OpenDialogOptions = {
        title: 'Import camera plugin (.zip)',
        filters: [{ name: 'Plugin package (.zip)', extensions: ['zip'] }],
        properties: ['openFile']
      }
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (res.canceled || !res.filePaths.length) return null
      targetPath = res.filePaths[0]
    }
    const installed = await plugins.installFromZip(targetPath)
    return { installed, plugins: plugins.list() }
  })
  handle('plugins:install-folder', async (event, maybePath?: unknown) => {
    access.requireSettings()
    let targetPath = typeof maybePath === 'string' && maybePath.trim() ? str(maybePath, 1024) : ''
    if (!targetPath) {
      const win = BrowserWindow.fromWebContents(event.sender)
      const opts: Electron.OpenDialogOptions = {
        title: 'Import camera plugin folder',
        properties: ['openDirectory']
      }
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (res.canceled || !res.filePaths.length) return null
      targetPath = res.filePaths[0]
    }
    const installed = await plugins.installFromFolder(targetPath)
    return { installed, plugins: plugins.list() }
  })
  handle('plugins:install-url', async (_e, rawUrl: unknown) => {
    access.requireSettings()
    const installed = await plugins.installFromUrl(str(rawUrl, 1024))
    return { installed, plugins: plugins.list() }
  })
  handle('plugins:uninstall', async (_e, pluginId: unknown) => {
    access.requireSettings()
    const id = str(pluginId, 64).trim().toLowerCase()
    const removed = await plugins.uninstall(id)
    if (!removed) throw new SafeError('Plugin not found.')
    const cameras = await sources.listAllCameras(true)
    session.setCameras(cameras)
    return { plugins: plugins.list(), sources: sources.listSummaries(), cameras: cameras.map(cameraView) }
  })

  // ---- Cameras and live streams ----
  handle('cameras:refresh', async () => {
    access.requireView()
    const cameras = await sources.listAllCameras(true)
    session.setCameras(cameras)
    return cameras.map(cameraView)
  })
  handle('stream:open', (event, request: StreamRequest) => {
    access.requireView()
    const camera = session.camera(str(request?.cameraKey, 128))
    if (!camera) throw new SafeError('Camera unavailable.')
    const stream = selectStream(camera.streams, !!request.hd)
    if (!stream) throw new SafeError('Unavailable')
    if (stream.transport === 'webrtc') {
      const handleOut: StreamHandle = {
        id: `webrtc:${camera.key}:${stream.label}`,
        url: '',
        quality: stream.label.startsWith('HD') ? 'HD' : 'SD',
        label: stream.label,
        transport: 'webrtc'
      }
      return handleOut
    }
    // Streams this computer's player could not show are decoded TV-style (as VLC does).
    const decoded = needsConversion(stream)
    const converted = !decoded && !!request.transcode
    const id = live.open(stream, { audio: !decoded && !!request.audio && camera.capabilities.audio, transcode: converted, decode: decoded, lowLatency: !!request.lowLatency, deepProbe: !!request.deepProbe, hardware: true }, event.sender.id, camera.key)
    const handleOut: StreamHandle = { id, url: media.liveUrl(id), quality: stream.label.startsWith('HD') ? 'HD' : 'SD', label: stream.label, transport: decoded ? 'raw' : 'mse', converted, decoded }
    return handleOut
  }, 'viewer')
  handle('stream:webrtc-offer', async (event, cameraKey: unknown, hd: unknown, sdpOffer: unknown) => {
    access.requireView()
    const camera = session.camera(str(cameraKey, 128))
    if (!camera) throw new SafeError('Camera unavailable.')
    const stream = camera.streams.find(s => s.transport === 'webrtc' && s.label.startsWith(hd ? 'HD' : 'SD'))
      ?? camera.streams.find(s => s.transport === 'webrtc')
      ?? selectStream(camera.streams, !!hd)
    if (!stream) throw new SafeError('WebRTC stream unavailable.')
    const offer = str(sdpOffer, 64 * 1024)
    const provider = sources.getProvider(camera.providerId)
    const customOffer = provider?.offerWebRtc
      ? async (sdp: string): Promise<string> => {
          const ans = await sources.providerOfferWebRtc(camera, sdp)
          if (!ans) throw new SafeError('Camera plugin returned an empty WebRTC answer.')
          return ans
        }
      : undefined
    return webrtc.offer(stream, offer, event.sender.id, customOffer)
  }, 'viewer')
  handle('stream:webrtc-close', (_e, sessionId: unknown) => {
    webrtc.close(str(sessionId, 128))
  }, 'viewer')
  handle('stream:snapshot', (_e, cameraKey: unknown, force?: unknown) => {
    access.requireView()
    const camera = session.camera(str(cameraKey, 128))
    if (!camera) throw new SafeError('Camera unavailable.')
    const provider = sources.getProvider(camera.providerId)
    return snapshots.getSnapshot(camera, {
      force: !!force,
      providerSnapshot: provider?.fetchSnapshot ? () => sources.providerFetchSnapshot(camera) : undefined
    })
  }, 'viewer')
  handle('stream:prewarm', (event, cameraKey: unknown, hd: unknown, transcode: unknown, keep: unknown) => {
    if (!access.canView()) return
    // "Keep connected" only applies while the main window is on screen.
    if (keep && (!fromMain(event) || !access.visible())) return
    const camera = session.camera(str(cameraKey, 128))
    const stream = camera && camera.capabilities.continuousStream ? selectStream(camera.streams, !!hd) : null
    const decoded = !!stream && needsConversion(stream)
    if (stream && live.count() < 8) live.prewarm(stream, { audio: false, transcode: !decoded && !!transcode, decode: decoded, lowLatency: true, hardware: true }, event.sender.id, camera!.key, !!keep)
  }, 'viewer')
  ipcMain.handle('stream:close', (event, id: unknown) => {
    if (typeof id !== 'string' || !(fromMain(event) || fromPopup(event) || fromPopout(event))) return
    live.close(id)
  })
  handle('stream:error', (_e, id: unknown) => live.lastError(str(id, 64)), 'viewer')
  handle('stream:timing', (_e, id: unknown) => live.timing(str(id, 64)), 'viewer')
  // The renderer received this stream but could not show it: convert it from now on.
  handle('stream:needs-conversion', (_e, cameraKey: unknown, hd: unknown) => {
    const camera = session.camera(str(cameraKey, 128))
    const stream = camera && selectStream(camera.streams, !!hd)
    if (stream) markConversion(stream)
  }, 'viewer')
  handle('stream:clear-fixes', () => { access.requireSettings(); clearStreamFixes(); hdTried.clear(); notifyCameras() })
  // HD failed in the normal player and TV-style: hide HD for this camera (remembered 30 days).
  handle('stream:hd-unavailable', (_e, cameraKey: unknown) => {
    const camera = session.camera(str(cameraKey, 128))
    const hd = camera ? selectStream(camera.streams, true) : null
    if (!camera || !hd || !hd.label.startsWith('HD')) return null
    setHdStatus(hd, 'unavailable')
    return cameraView(camera)
  }, 'viewer')
  // True when this camera's stream is already connected (the camera page can start on it instantly).
  handle('stream:is-open', (_e, cameraKey: unknown, hd: unknown, transcode: unknown) => {
    if (!access.canView()) return false
    const camera = session.camera(str(cameraKey, 128))
    const stream = camera && selectStream(camera.streams, !!hd)
    const decoded = !!stream && needsConversion(stream)
    return !!stream && live.isOpen(stream, { audio: false, transcode: !decoded && !!transcode, decode: decoded, lowLatency: true, hardware: true })
  }, 'viewer')

  // ---- Desktop extras: snapshots, DVR clips, full screen, pop-out cameras ----
  const safeName = (text: string): string => text.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 60) || 'Camera'
  const stamp = (): string => new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '-')
  handle('media:save-snapshot', async (event, dataUrl: unknown, cameraName: unknown) => {
    access.requireView()
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(str(dataUrl, 40 * 1024 * 1024))
    if (!m) throw new SafeError('Snapshot unavailable.')
    const folder = join(app.getPath('pictures'), 'VintLens')
    mkdirSync(folder, { recursive: true })
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = { title: 'Save snapshot', defaultPath: join(folder, `${safeName(String(cameraName))} ${stamp()}.png`), filters: [{ name: 'PNG image', extensions: ['png'] }] }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    writeFileSync(result.filePath, Buffer.from(m[1], 'base64'))
    return basename(result.filePath)
  }, 'viewer')
  handle('dvr:save-clip', async (event, id: unknown, seconds: unknown, cameraName: unknown) => {
    access.requireView()
    const entry = recorders.get(str(id, 64))
    if (!entry) throw new SafeError('DVR is not running.')
    const folder = join(app.getPath('videos'), 'VintLens')
    mkdirSync(folder, { recursive: true })
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = { title: 'Save DVR clip', defaultPath: join(folder, `${safeName(String(cameraName))} ${stamp()}.mp4`), filters: [{ name: 'MP4 video', extensions: ['mp4'] }] }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    const limit = Number(seconds)
    await entry.recorder.exportClip(Number.isFinite(limit) && limit > 0 ? limit * 1000 : Number.MAX_SAFE_INTEGER, result.filePath)
    return basename(result.filePath)
  })
  handle('app:fullscreen', (event, on: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return false
    win.setFullScreen(typeof on === 'boolean' ? on : !win.isFullScreen())
    return win.isFullScreen()
  }, 'viewer')
  handle('popout:open', (_e, cameraKey: unknown, hd: unknown) => {
    access.requireView()
    if (access.notificationOnly) throw new SafeError('Unlock to pop out cameras.')
    const key = str(cameraKey, 128)
    if (!session.camera(key)) throw new SafeError('Camera unavailable.')
    deps.openPopout(key, !!hd)
  })
  handle('popout:restore', () => {
    access.requireView()
    if (access.notificationOnly) throw new SafeError('Unlock to pop out cameras.')
    return deps.restorePopouts()
  })
  handle('popout:saved-count', () => {
    access.requireView()
    return deps.savedPopoutCount()
  })
  handle('popout:on-top', (event, on: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return false
    win.setAlwaysOnTop(!!on, 'floating')
    return win.isAlwaysOnTop()
  }, 'viewer')
  handle('popout:camera', event => {
    access.requireView()
    const info = deps.popoutCamera(event.sender.id)
    const camera = info && session.camera(info.key)
    return camera ? { camera: cameraView(camera), hd: info!.hd } : null
  }, 'viewer')

  // ---- Safe report and updates ----
  handle('diag:safe-report', async (_e, renderer: unknown) => {
    access.requireSettings()
    const text = await buildSafeReport({ ...deps, renderer: typeof renderer === 'object' && renderer ? renderer as Record<string, unknown> : {}, liveSummary: () => live.summary() })
    clipboard.writeText(text)
    return text
  })
  handle('update:status', () => deps.updates.status())
  handle('update:check', () => deps.updates.check())
  handle('update:download', () => deps.updates.download())
  handle('update:install', () => deps.installUpdate())

  // ---- Local DVR ----
  // ---- Background HD check ----
  // Finds out whether each camera's HD plays normally, needs TV-style playback or does not work,
  // before anyone presses HD. One camera at a time, only while nobody watches that camera, and it
  // steps aside as soon as the camera is opened. Results are remembered for 30 days.
  let hdCheck: { camera: string; check: HdCheck } | null = null
  const hdTried = new Set<string>()
  const notifyCameras = (): void => {
    webContents.fromId(deps.mainWindowId())?.send('cameras:updated', session.cameras.map(cameraView))
  }
  const runHdChecks = (): void => {
    if (hdCheck || !access.canView() || access.notificationOnly) return
    for (const camera of session.cameras) {
      const hd = selectStream(camera.streams, true)
      if (!hd || !hd.label.startsWith('HD') || hdStatus(hd) || hdTried.has(camera.key) || live.watched(camera.key) || live.cameraBusy(camera.key)) continue
      hdTried.add(camera.key)
      const key = camera.key
      void live.releaseCamera(key, -1).then(() => {
        if (hdCheck || !access.canView() || live.watched(key)) { hdTried.delete(key); return }
        const check = checkHdStream(hd)
        hdCheck = { camera: key, check }
        void check.result.then(status => {
          hdCheck = null
          if (status) { setHdStatus(hd, status); if (status === 'unavailable') notifyCameras() }
          else hdTried.delete(key)
          setTimeout(runHdChecks, 3000)
        })
      })
      return
    }
  }
  live.onCameraWanted = camera => { if (hdCheck?.camera === camera) { hdCheck.check.cancel(); hdCheck = null } }
  setInterval(runHdChecks, 20000).unref()

  // Prewarming must not reopen a camera whose DVR recorder (or HD check) holds its stream.
  live.cameraBusy = key => [...recorders.values()].some(entry => entry.camera === key) || hdCheck?.camera === key
  handle('dvr:start', async (event, cameraKey: unknown, hd: unknown, transcode: unknown) => {
    access.requireView()
    if (access.notificationOnly) throw new SafeError('DVR unavailable in notification view.')
    const camera = session.camera(str(cameraKey, 128))
    if (!camera) throw new SafeError('No compatible camera stream')
    if (!camera.capabilities.dvrSupported) throw new SafeError('Local DVR is not supported for this camera.')
    const stream = selectStream(camera.streams, !!hd)
    if (!stream) throw new SafeError('No compatible camera stream')
    for (const [id, entry] of recorders) if (entry.owner === event.sender.id) { entry.recorder.close(); media.unregisterDir(entry.token); recorders.delete(id) }
    let recorder: TimeShiftRecorder
    // Vivint cameras allow one stream at a time per camera: the page's live connection (and any
    // warm connection to this camera) must be fully closed before the recorder connects.
    await live.releaseCamera(camera.key, event.sender.id)
    access.requireView()
    try {
      recorder = new TimeShiftRecorder(stream, { minutes: bufferMinutes(), motion: false, live: false, record: true, sampleInterval: 1000, transcode: !!transcode || needsConversion(stream), cacheRoot: deps.cacheRoot })
    } catch (e) {
      throw new SafeError(e instanceof Error && e.message === 'Not enough free storage' ? 'Not enough free storage' : 'Could not start local recorder')
    }
    const token = media.registerDir(recorder.dir, TimeShiftRecorder.servable, event.sender.id, undefined,
      name => (name === 'playback.m3u8' ? recorder.manifestText() || null : null))
    recorders.set(recorder.id, { recorder, token, owner: event.sender.id, camera: camera.key })
    return recorder.id
  })
  handle('dvr:status', (_e, id: unknown): DvrStatus => {
    const entry = recorders.get(str(id, 64))
    if (!entry) return { healthy: false, ready: false, availableMs: 0, windowStart: 0, failure: 'Recorder stopped', report: '', playlistUrl: '', retentionMinutes: bufferMinutes() }
    if (!access.canView()) { entry.recorder.close(); media.unregisterDir(entry.token); recorders.delete(str(id, 64)); throw new SafeError('PIN authorization expired.') }
    const r = entry.recorder
    let healthy: boolean
    try { healthy = r.healthy() } catch { healthy = false }
    return { healthy, ready: r.ready(), availableMs: r.availableMs(), windowStart: r.windowStart(), failure: r.failureReason(), report: r.report(),
      playlistUrl: media.dirUrl(entry.token, 'playback.m3u8'), retentionMinutes: bufferMinutes() }
  })
  handle('dvr:stop', (_e, id: unknown) => {
    const key = str(id, 64), entry = recorders.get(key)
    if (!entry) return
    entry.recorder.close()
    media.unregisterDir(entry.token)
    recorders.delete(key)
  })
  const bufferMinutes = (): number => { const v = stores.security.num('dvrRetentionMinutes', 5); return [5, 10, 15, 30, 60].includes(v) ? v : 5 }

  // ---- History, thumbnails and recordings ----
  handle('history:overview', async () => {
    access.requireView()
    if (!sources.activeVivintSourceIds().length) return { arm: 'Unknown', dvr: false, historyAvailable: false, events: [], signature: 'no-sources' }
    const value = await sources.fetchAllOverviews(options.get('historyLocalTime', false))
    return session.overview(value, vault.sessionMarker())
  })
  handle('history:thumbnails', async (_e, ids: unknown) => {
    access.requireView()
    if (!Array.isArray(ids)) throw new SafeError('Invalid request.')
    const request = ++thumbnailRequest
    const sessionMarker = vault.sessionMarker()
    const active = (): boolean => request === thumbnailRequest && sessionMarker !== '' && sessionMarker === vault.sessionMarker() && access.canView()
    const events = ids.slice(0, 8).map(id => [id, session.event(String(id))] as const).filter(([, e]) => e && thumbnailUrl(e.storageProvider, e.thumbnail))
    if (!events.length) return {}
    const out: Record<string, string> = {}
    const missing: (readonly [unknown, NonNullable<(typeof events)[number][1]>])[] = []
    for (const [id, e] of events) {
      const cached = session.cachedThumb(e!, sessionMarker)
      if (cached) out[String(id)] = cached
      else missing.push([id, e!])
    }
    if (!missing.length) return active() ? out : {}
    const bySource = new Map<string, (readonly [unknown, NonNullable<(typeof events)[number][1]>])[]>()
    for (const entry of missing) {
      const sid = entry[1].sourceId ?? ''
      const list = bySource.get(sid) ?? []
      list.push(entry)
      bySource.set(sid, list)
    }
    await Promise.all([...bySource.entries()].map(async ([sid, group]) => {
      let allowed: Set<string>
      try {
        allowed = await vault.use(c => c.recordingCamerasAllowed(group.map(([, e]) => e)), sid || undefined)
      } catch {
        return
      }
      await Promise.all(group.map(async ([id, e]) => {
        if (!active() || !allowed.has(`${e.panel}:${e.device}`)) return
        try {
          const data = await Recordings.thumbnail(e, active, true)
          if (active()) { session.storeThumb(e, sessionMarker, data); out[String(id)] = data }
        } catch { /* thumbnail is optional */ }
      }))
    }))
    return active() ? out : {}
  })
  const clipEvent = (id: unknown) => {
    access.requireView()
    const event = session.event(str(id, 64))
    if (!event) throw new SafeError('Recording unavailable')
    if (trusted(event.clip) === null && !validId(event.historyId)) throw new SafeError('No supported recording reference')
    return event
  }
  handle('history:stream', async (event, id: unknown) => {
    const history = clipEvent(id)
    const request = ++clipRequest
    const d = stores.diagnostics
    const timings: string[] = []
    try {
      const url = await Recordings.link(vault, history, () => request === clipRequest && access.canView(),
        label => { d.set('clipRequestState', label); event.sender.send('clip:status', label) },
        line => { timings.push(line); d.set('clipTiming', timings.join('\n')) })
      if (request !== clipRequest || !access.canView()) throw new Error('Playback canceled')
      const token = media.registerRemote(url, event.sender.id)
      return { url: media.remoteUrl(token), token, timings: timings.join('\n') }
    } catch (e) {
      d.set('clipRequestState', safeError(e))
      throw new SafeError(safeError(e))
    }
  })
  handle('history:download', async (event, id: unknown) => {
    const history = clipEvent(id)
    const request = ++clipRequest
    const d = stores.diagnostics
    const timings: string[] = []
    const began = performance.now()
    try {
      const file = await Recordings.load(vault, history, join(deps.cacheRoot, 'event-clips'), () => request === clipRequest && access.canView(),
        label => { d.set('clipRequestState', label); event.sender.send('clip:status', label) },
        line => { timings.push(line); d.set('clipTiming', timings.join('\n')) })
      if (request !== clipRequest || !access.canView()) { rmSync(file, { force: true }); throw new Error('Playback canceled') }
      d.set('clipRequestState', `Recording retrieved in ${Math.round(performance.now() - began)} ms`)
      const token = media.registerFile(file, event.sender.id)
      files.set(token, { path: file, temporary: true })
      return { url: media.fileUrl(token), token }
    } catch (e) {
      d.set('clipRequestState', safeError(e))
      throw new SafeError(safeError(e))
    }
  })
  handle('history:save-clip', async (event, id: unknown, token: unknown) => {
    const history = clipEvent(id)
    const folder = join(app.getPath('videos'), 'VintLens')
    mkdirSync(folder, { recursive: true })
    const win = BrowserWindow.fromWebContents(event.sender)
    const label = safeName(`${history.camera} ${history.kind}`)
    const options = { title: 'Save event clip', defaultPath: join(folder, `${label} ${stamp()}.mp4`), filters: [{ name: 'MP4 video', extensions: ['mp4'] }] }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    access.requireView()
    const existing = typeof token === 'string' ? files.get(token) : undefined
    if (existing && statSync(existing.path, { throwIfNoEntry: false })?.isFile()) {
      copyFileSync(existing.path, result.filePath)
      return basename(result.filePath)
    }
    let temp: string | null = null
    try {
      temp = await Recordings.load(vault, history, join(deps.cacheRoot, 'event-clips'), () => access.canView(), () => {}, () => {})
      copyFileSync(temp, result.filePath)
      return basename(result.filePath)
    } catch (e) {
      throw new SafeError(safeError(e))
    } finally {
      if (temp) rmSync(temp, { force: true })
    }
  })
  handle('history:stream-failed', (_e, message: unknown) => { stores.diagnostics.set('clipRequestState', typeof message === 'string' ? message.slice(0, 160) : 'Streaming failed') })
  handle('history:stream-started', (_e, timings: unknown, totalMs: unknown) => {
    stores.diagnostics.setMany({ clipRequestState: 'Streaming playback started', clipTiming: `${typeof timings === 'string' ? timings.slice(0, 2000) : ''}\nFirst rendered frame (total): ${Number(totalMs) || 0} ms` })
  })
  handle('history:cancel', () => { clipRequest++ })
  handle('media:remote-status', (_e, token: unknown) => media.remoteStatus(str(token, 64)))
  handle('media:release', (_e, token: unknown) => {
    const key = str(token, 64)
    const file = files.get(key)
    if (file) { if (file.temporary) rmSync(file.path, { force: true }); files.delete(key) }
    media.unregisterFile(key)
    media.unregisterRemote(key)
  })

  handle('recordings:list', (): { folder: string; items: ImportedRecording[] } => {
    access.requireView()
    mkdirSync(deps.recordingsDir, { recursive: true })
    const items: ImportedRecording[] = []
    for (const name of readdirSync(deps.recordingsDir)) {
      if (!/\.(mp4|m4v)$/i.test(name)) continue
      try { const s = statSync(join(deps.recordingsDir, name)); if (s.isFile() && s.size > 0) items.push({ name, size: s.size, modified: s.mtimeMs }) } catch { /* skip */ }
    }
    items.sort((a, b) => b.modified - a.modified)
    return { folder: deps.recordingsDir, items: items.slice(0, 100) }
  })
  handle('recordings:open-folder', async () => { access.requireView(); mkdirSync(deps.recordingsDir, { recursive: true }); await shell.openPath(deps.recordingsDir) })
  handle('recordings:play', (event, name: unknown) => {
    access.requireView()
    const file = str(name, 255)
    if (file !== basename(file) || !/\.(mp4|m4v)$/i.test(file)) throw new SafeError('Recording unavailable')
    const path = join(deps.recordingsDir, file)
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new SafeError('Recording unavailable')
    const token = media.registerFile(path, event.sender.id)
    files.set(token, { path, temporary: false })
    return { url: media.fileUrl(token), token }
  })

  // ---- Preferences ----
  const snapshot = (): PrefsSnapshot => ({ alerts: stores.alerts.all(), security: stores.security.all(), layout: stores.layout.all(), app: stores.app.all() })
  handle('prefs:get', () => snapshot(), 'viewer')
  handle('prefs:set', (_e, scope: PrefScope, key: unknown, value: PrefValue) => {
    const k = str(key, 128)
    if (!['string', 'number', 'boolean'].includes(typeof value) || (typeof value === 'string' && value.length > 1024)) throw new SafeError('Invalid request.')
    if (scope === 'layout' && VIEW_LAYOUT_KEYS.test(k)) access.requireView()
    else if (scope === 'app' && VIEW_APP_KEYS.test(k)) access.requireView()
    else if (['alerts', 'security', 'layout', 'app'].includes(scope)) access.requireSettings()
    else throw new SafeError('Invalid request.')
    if (scope === 'alerts' && k === 'enabled' && value === true && !appLock.exists()) throw new SafeError('Set up your PIN first.')
    stores[scope].set(k, value)
    if (scope === 'alerts' && (k === 'enabled' || k === 'startWithWindows')) deps.applyLoginItem()
    if (scope === 'alerts' && k === 'globalHotkeys') deps.applyGlobalHotkeys()
    if (scope === 'security' && (k === 'mode' || k === 'hours')) access.regrant()
    if (scope === 'security' && k === 'contentProtection') deps.applyContentProtection()
    return snapshot()
  })
  handle('prefs:set-many', (_e, scope: PrefScope, values: unknown) => {
    if (!['alerts', 'security', 'layout', 'app'].includes(scope) || !values || typeof values !== 'object' || Array.isArray(values)) throw new SafeError('Invalid request.')
    access.requireSettings()
    const clean: Record<string, PrefValue> = {}
    const entries = Object.entries(values as Record<string, unknown>).slice(0, 128)
    for (const [key, value] of entries) {
      const k = str(key, 128)
      if (!['string', 'number', 'boolean'].includes(typeof value) || (typeof value === 'string' && value.length > 1024)) throw new SafeError('Invalid request.')
      if (scope === 'alerts' && k === 'enabled' && value === true && !appLock.exists()) throw new SafeError('Set up your PIN first.')
      clean[k] = value as PrefValue
    }
    stores[scope].setMany(clean)
    if (scope === 'alerts' && ('enabled' in clean || 'startWithWindows' in clean)) deps.applyLoginItem()
    if (scope === 'alerts' && 'globalHotkeys' in clean) deps.applyGlobalHotkeys()
    if (scope === 'security' && ('mode' in clean || 'hours' in clean)) access.regrant()
    if (scope === 'security' && 'contentProtection' in clean) deps.applyContentProtection()
    return snapshot()
  })
  handle('prefs:profile', (_e, name: unknown) => { access.requireSettings(); options.applyProfile(str(name, 32)); return snapshot() })
  handle('prefs:preview-mode', (_e, mode: unknown) => { access.requireSettings(); options.setPreviewMode(str(mode, 80)); return snapshot() })
  handle('prefs:duration', (_e, seconds: unknown) => { access.requireSettings(); options.setDurationSeconds(Number(seconds)); return snapshot() })
  handle('prefs:local-camera', (_e, key: unknown) => {
    access.requireSettings()
    const k = str(key, 128)
    const cam = k ? session.camera(k) : undefined
    if (k && (!cam || !cam.capabilities.localAiSupported)) throw new SafeError('Camera unavailable for local AI.')
    options.setLocalMotionCamera(k, vault.sessionMarker())
    return snapshot()
  })
  handle('prefs:local-camera-get', () => { access.requireView(); return options.localMotionCamera(vault.sessionMarker()) })
  handle('prefs:local-cameras-get', () => { access.requireView(); return options.effectiveLocalCameras(vault.sessionMarker(), session.cameras) })
  handle('prefs:local-cameras-set', (_e, keys: unknown) => {
    access.requireSettings()
    if (!Array.isArray(keys)) throw new SafeError('Invalid request.')
    const valid = keys.map(k => str(k, 128)).filter(k => !!session.camera(k)?.capabilities.localAiSupported).slice(0, 6)
    options.setLocalMotionCameras(valid, vault.sessionMarker())
    return snapshot()
  })
  handle('prefs:alert-cameras', () => {
    access.requireSettings()
    return session.cameras.map(c => ({ key: c.key, name: c.name, enabled: options.cameraEnabled(panel(c.key), c.name) }))
  })
  handle('prefs:set-alert-cameras', (_e, values: unknown) => {
    access.requireSettings()
    if (!values || typeof values !== 'object') throw new SafeError('Invalid request.')
    for (const c of session.cameras) {
      const v = (values as Record<string, unknown>)[c.key]
      if (typeof v === 'boolean') options.put(cameraKey(panel(c.key), c.name), v)
    }
    return snapshot()
  })

  // ---- Alerts, motion test and diagnostics ----
  handle('alerts:test', (_e, delayed: unknown, cameraKey?: unknown) => {
    access.requireSettings()
    const picked = typeof cameraKey === 'string' && cameraKey ? session.camera(str(cameraKey, 128)) : null
    const camera = picked ?? session.cameras[0] ?? null
    if (!camera) throw new SafeError('No available cameras.')
    return alerts.test(camera.name, !!delayed, camera.key)
  })
  handle('alerts:test-result', () => stores.diagnostics.str('test', 'No result.'))
  handle('alerts:dismiss', () => alerts.dismissPopup('Dismiss from settings'))
  handle('alerts:snooze', (_e, minutes: unknown) => {
    access.requireView()
    const mins = Number(minutes)
    alerts.snooze(Number.isFinite(mins) && mins > 0 ? Math.min(480, Math.round(mins)) : 0)
    return { until: options.snoozeUntil() }
  })
  handle('alerts:snooze-camera', (_e, cameraKey: unknown, minutes: unknown) => {
    access.requireView()
    const key = str(cameraKey, 128)
    if (!key) throw new SafeError('Invalid camera.')
    const mins = Number(minutes)
    alerts.snoozeCamera(key, Number.isFinite(mins) && mins > 0 ? Math.min(480, Math.round(mins)) : 0)
    return snapshot()
  })
  handle('alerts:dnd', (_e, on: unknown) => {
    access.requireView()
    stores.alerts.set('dnd', !!on)
    return snapshot()
  })
  handle('alerts:test-webhook', () => {
    access.requireSettings()
    const cam = session.cameras[0]
    return alerts.testWebhook(cam?.name ?? 'Front Door', cam?.key ?? '0:0')
  })
  handle('motion:statuses', () => { access.requireSettings(); return alerts.aiStatuses() })
  handle('motion:hardware', () => { access.requireSettings(); return deps.getAiHardware() })
  handle('local-events:list', () => {
    access.requireView()
    return { items: deps.localEvents.list(), bytes: deps.localEvents.storageBytes() }
  })
  handle('local-events:dir', () => {
    access.requireSettings()
    return { dir: deps.localEvents.directory(), custom: deps.localEvents.isCustomDirectory() }
  })
  handle('local-events:choose-dir', async event => {
    access.requireSettings()
    const win = BrowserWindow.fromWebContents(event.sender)
    const opts: Electron.OpenDialogOptions = { title: 'Choose Local AI archive folder', defaultPath: deps.localEvents.directory(), properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths.length) return null
    const chosen = res.filePaths[0]
    stores.app.set('localEventsDir', chosen)
    deps.localEvents.setDirectory(chosen)
    return { dir: deps.localEvents.directory(), custom: deps.localEvents.isCustomDirectory() }
  })
  handle('local-events:reset-dir', () => {
    access.requireSettings()
    stores.app.set('localEventsDir', '')
    deps.localEvents.setDirectory('')
    return { dir: deps.localEvents.directory(), custom: deps.localEvents.isCustomDirectory() }
  })
  handle('local-events:snapshot', (_e, id: unknown) => {
    access.requireView()
    return deps.localEvents.snapshotDataUrl(str(id, 64))
  })
  handle('local-events:play', (event, id: unknown) => {
    access.requireView()
    const item = deps.localEvents.get(str(id, 64))
    if (!item || !item.hasClip) throw new SafeError('Local clip unavailable.')
    const path = deps.localEvents.clipPath(item.id)
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new SafeError('Local clip unavailable.')
    const token = media.registerFile(path, event.sender.id)
    files.set(token, { path, temporary: false })
    return { url: media.fileUrl(token), token }
  })
  handle('local-events:save-clip', async (event, id: unknown) => {
    access.requireView()
    const item = deps.localEvents.get(str(id, 64))
    if (!item || !item.hasClip) throw new SafeError('Local clip unavailable.')
    const path = deps.localEvents.clipPath(item.id)
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new SafeError('Local clip unavailable.')
    const folder = join(app.getPath('videos'), 'VintLens')
    mkdirSync(folder, { recursive: true })
    const win = BrowserWindow.fromWebContents(event.sender)
    const label = safeName(`${item.camera} ${item.kind}`)
    const opts = { title: 'Save local AI clip', defaultPath: join(folder, `${label} ${stamp()}.mp4`), filters: [{ name: 'MP4 video', extensions: ['mp4'] }] }
    const result = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (result.canceled || !result.filePath) return null
    copyFileSync(path, result.filePath)
    return basename(result.filePath)
  })
  handle('local-events:delete', (_e, id: unknown) => { access.requireView(); deps.localEvents.remove(str(id, 64)) })
  handle('local-events:clear', () => { access.requireSettings(); deps.localEvents.clear() })
  handle('motion:test', (_e, open: unknown, cameraKey?: unknown) => {
    if (open) {
      access.requireSettings()
      const selected = options.effectiveLocalCameras(vault.sessionMarker(), session.cameras)
      const target = typeof cameraKey === 'string' && cameraKey && session.camera(str(cameraKey, 128))?.capabilities.localAiSupported ? str(cameraKey, 128) : (selected[0] ?? '')
      if (!options.enabled() || !target) throw new SafeError('Enable camera notifications and select at least one local AI camera first.')
      access.motionTestCamera = target
      access.motionTestOpen = true
      alerts.start()
    } else { access.motionTestOpen = false; access.motionTestCamera = ''; clearTestSample() }
  })
  handle('motion:sample', () => {
    if (!access.motionTestActive()) return null
    const sample = testSample(vault.sessionMarker(), access.motionTestActive())
    return sample ? { width: FRAME_WIDTH, height: FRAME_HEIGHT, pixels: sample.data, boxes: sample.boxes } : null
  })
  handle('motion:grab-frame', async (_e, cameraKey: unknown) => {
    access.requireSettings()
    const camera = session.camera(str(cameraKey, 128))
    const stream = camera && selectStream(camera.streams, false)
    if (!camera || !stream) throw new SafeError('Camera unavailable.')
    // Release any lingering/warm connection so single-session Vivint cameras accept the frame grab.
    await live.releaseCamera(camera.key, -1)
    const pixels = await grabCameraFrame(stream)
    return pixels ? { width: FRAME_WIDTH, height: FRAME_HEIGHT, pixels } : null
  })
  handle('diag:snapshot', (): DiagnosticsSnapshot => {
    access.requireSettings()
    return { values: stores.diagnostics.all(), monitoring: alerts.monitoring(), quietNow: options.quietNow(), pollSeconds: options.pollSeconds(),
      durationSeconds: options.durationSeconds(), testDurationSeconds: options.testDurationSeconds(), historyLocalTime: options.get('historyLocalTime', false) }
  })
  handle('diag:alert-history', () => { access.requireSettings(); return deps.extras.report() })
  handle('diag:report', async (_e, kind: unknown) => {
    access.requireSettings()
    const localTime = options.get('historyLocalTime', false)
    switch (kind) {
      case 'recording-health': return vault.use(c => c.recordingDiagnostics())
      case 'event-capability': return (await vault.use(c => c.overview(localTime))).stats.recordingFields.report()
      case 'retrieval': return (await vault.use(c => c.overview(localTime))).stats.recordingFields.retrievalReport()
      case 'smart-drive': return (await vault.use(c => c.overview(localTime))).dvr
        ? 'Smart Drive service found. Secure recorded playback still requires implementation.'
        : 'No compatible Smart Drive service reported by Vivint. Live video is available.'
      default: throw new SafeError('Invalid request.')
    }
  })
  handle('diag:licenses', () => {
    access.requireSettings()
    let out = ''
    // The trimmed LGPL FFmpeg ships its own notices in resources/ffmpeg.
    for (const dir of [deps.licensesDir, join(deps.licensesDir, '..', 'ffmpeg')]) {
      try {
        for (const name of readdirSync(dir).sort()) {
          if (!name.endsWith('.txt')) continue
          out += `${name}\n${readFileSync(join(dir, name), 'utf8')}\n\n`
        }
      } catch { /* optional directory */ }
    }
    if (!out) out = 'See the source repository for license notices.'
    return out
  })
  handle('diag:put', (_e, key: unknown, value: unknown) => {
    if (!['liveTiming', 'gridTiming', 'shiftTiming', 'shiftBuffer'].includes(String(key)) || typeof value !== 'string') return
    stores.diagnostics.set(String(key), value.slice(0, 2000))
    // Camera-page history survives opening the next camera (last 16 distinct lines).
    if (key === 'liveTiming') {
      const history = stores.diagnostics.str('liveHistory', '').split('\n').filter(Boolean)
      const stamp = new Date().toLocaleTimeString('en-US', { hour12: false })
      for (const line of value.split('\n').filter(Boolean)) {
        if (history.length && history[history.length - 1].slice(9) === line.slice(0, 300)) continue
        history.push(`${stamp} ${line.slice(0, 300)}`)
      }
      stores.diagnostics.set('liveHistory', history.slice(-16).join('\n'))
    }
  })
  handle('app:version', () => app.getVersion(), 'viewer')

  // ---- Popup window ----
  handle('popup:live', event => alerts.popupLiveStream(event.sender.id), 'popup')
  handle('popup:stream-failed', () => alerts.popupStreamFailed(), 'popup')
  handle('popup:recorded', event => alerts.popupRecordedLink(event.sender.id), 'popup')
  handle('popup:remote-status', (_e, token: unknown) => alerts.remoteStatus(str(token, 64)), 'popup')
  handle('popup:snapshot', event => alerts.popupSnapshot(event.sender.id), 'popup')
  handle('popup:action', (event, action: unknown) => alerts.popupAction(event.sender.id, action === 'view' ? 'view' : action === 'escape' ? 'escape' : action === 'mask' ? 'mask' : action === 'snooze30' ? 'snooze30' : 'dismiss'), 'popup')
  handle('popup:diag', (event, key: unknown, value: unknown) => alerts.popupDiagnostic(event.sender.id, str(key, 64), typeof value === 'number' ? value : str(value, 200)), 'popup')

  return { releaseMainMedia }
}
