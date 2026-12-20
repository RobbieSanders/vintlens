// Updates (electron-updater). Active only in packaged builds published with app-update.yml.
// Checks automatically and notifies the user, but never downloads until the user clicks Download.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater from 'electron-updater'

export interface UpdateStatus {
  state: 'not-configured' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'current' | 'error'
  version: string
  detail: string
  percent?: number
}

export class Updates {
  private current: UpdateStatus = { state: 'not-configured', version: '', detail: 'Automatic update checks are not configured for this build.' }
  private timer: NodeJS.Timeout | null = null
  private lastCheck = 0
  onChange: ((status: UpdateStatus) => void) | null = null

  get configured(): boolean { return app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')) }

  start(): void {
    if (!this.configured) return
    const updater = electronUpdater.autoUpdater
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    const set = (status: UpdateStatus): void => { this.current = status; this.onChange?.(status) }
    updater.on('checking-for-update', () => set({ state: 'checking', version: '', detail: 'Checking for updates…' }))
    updater.on('update-available', info => set({ state: 'available', version: info.version, detail: `VintLens ${info.version} is available.` }))
    updater.on('download-progress', progress => {
      const pct = Math.max(0, Math.min(100, Math.round(progress.percent)))
      set({ state: 'downloading', version: this.current.version, percent: pct, detail: `Downloading VintLens ${this.current.version}… ${pct}%` })
    })
    updater.on('update-not-available', () => set({ state: 'current', version: app.getVersion(), detail: 'VintLens is up to date.' }))
    updater.on('update-downloaded', info => set({ state: 'ready', version: info.version, percent: 100, detail: `VintLens ${info.version} is ready. Restart to update.` }))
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
    this.current = { state: 'downloading', version, percent: 0, detail: `Downloading VintLens ${version}…` }
    this.onChange?.(this.current)
    try { await electronUpdater.autoUpdater.downloadUpdate() } catch { /* reported through the error event */ }
    return this.current
  }

  install(): void {
    if (this.current.state === 'ready') electronUpdater.autoUpdater.quitAndInstall(false, true)
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null }
}
