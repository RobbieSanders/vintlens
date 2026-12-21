// Updates (electron-updater). Disabled on the multi-camera development branch so dev builds
// never check for updates against RobbieSanders/vintlens or prompt to downgrade back to VintLens.
import { app } from 'electron'
import electronUpdater from 'electron-updater'

export interface UpdateStatus {
  state: 'not-configured' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'current' | 'error'
  version: string
  detail: string
  percent?: number
}

const APP_NAME = 'ArgusView'

export class Updates {
  private current: UpdateStatus = { state: 'not-configured', version: '', detail: `Automatic update checks are disabled in this ${APP_NAME} development build.` }
  private timer: NodeJS.Timeout | null = null
  private lastCheck = 0
  onChange: ((status: UpdateStatus) => void) | null = null

  get configured(): boolean { return false }

  start(): void {
    if (!this.configured) return
    const updater = electronUpdater.autoUpdater
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    const set = (status: UpdateStatus): void => { this.current = status; this.onChange?.(status) }
    updater.on('checking-for-update', () => set({ state: 'checking', version: '', detail: 'Checking for updates…' }))
    updater.on('update-available', info => set({ state: 'available', version: info.version, detail: `${APP_NAME} ${info.version} is available.` }))
    updater.on('download-progress', progress => {
      const pct = Math.max(0, Math.min(100, Math.round(progress.percent)))
      set({ state: 'downloading', version: this.current.version, percent: pct, detail: `Downloading ${APP_NAME} ${this.current.version}… ${pct}%` })
    })
    updater.on('update-not-available', () => set({ state: 'current', version: app.getVersion(), detail: `${APP_NAME} is up to date.` }))
    updater.on('update-downloaded', info => set({ state: 'ready', version: info.version, percent: 100, detail: `${APP_NAME} ${info.version} is ready. Restart to update.` }))
    updater.on('error', () => set({ state: 'error', version: '', detail: 'Update check failed. Try again later.' }))
    this.current = { state: 'idle', version: '', detail: 'Update checks are on.' }
    void this.check()
    this.timer = setInterval(() => void this.check(), 60 * 60 * 1000)
  }

  status(): UpdateStatus { return this.current }

  checkIfStale(): void {
    if (!this.configured || ['checking', 'available', 'downloading', 'ready'].includes(this.current.state)) return
    if (Date.now() - this.lastCheck >= 2 * 60 * 1000) void this.check()
  }

  async check(): Promise<UpdateStatus> {
    if (!this.configured) return this.current
    this.lastCheck = Date.now()
    try { await electronUpdater.autoUpdater.checkForUpdates() } catch { /* reported through the error event */ }
    return this.current
  }

  async download(): Promise<UpdateStatus> {
    if (!this.configured || this.current.state !== 'available') return this.current
    const version = this.current.version
    this.current = { state: 'downloading', version, percent: 0, detail: `Downloading ${APP_NAME} ${version}…` }
    this.onChange?.(this.current)
    try { await electronUpdater.autoUpdater.downloadUpdate() } catch { /* reported through the error event */ }
    return this.current
  }

  install(): void {
    if (this.current.state === 'ready') electronUpdater.autoUpdater.quitAndInstall(false, true)
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null }
}
