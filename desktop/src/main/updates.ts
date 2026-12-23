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

const APP_NAME = 'ArgusView'

export class Updates {
  private current: UpdateStatus = { state: 'not-configured', version: '', detail: 'Automatic update checks are not configured for this build.' }
  private timer: NodeJS.Timeout | null = null
  private lastCheck = 0
  private unsubs: Array<() => void> = []
  onChange: ((status: UpdateStatus) => void) | null = null

  get configured(): boolean { return app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')) }

  start(): void {
    if (!this.configured) return
    this.stop()
    const updater = electronUpdater.autoUpdater
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    const set = (status: UpdateStatus): void => {
      this.current = status
      try { this.onChange?.(status) } catch { /* listener error should never trip updater error state */ }
    }
    const bind = <T extends unknown[]>(event: string, fn: (...args: T) => void): void => {
      updater.on(event as 'error', fn as (...args: unknown[]) => void)
      this.unsubs.push(() => updater.off(event as 'error', fn as (...args: unknown[]) => void))
    }
    bind('checking-for-update', () => set({ state: 'checking', version: '', detail: 'Checking for updates…' }))
    bind('update-available', (info: { version: string }) => set({ state: 'available', version: info.version, detail: `${APP_NAME} ${info.version} is available.` }))
    bind('download-progress', (progress: { percent: number }) => {
      const pct = Math.max(0, Math.min(100, Math.round(progress.percent)))
      set({ state: 'downloading', version: this.current.version, percent: pct, detail: `Downloading ${APP_NAME} ${this.current.version}… ${pct}%` })
    })
    bind('update-not-available', () => set({ state: 'current', version: app.getVersion(), detail: `${APP_NAME} is up to date.` }))
    bind('update-downloaded', (info: { version: string }) => set({ state: 'ready', version: info.version, percent: 100, detail: `${APP_NAME} ${info.version} is ready. Restart to update.` }))
    bind('error', () => set({ state: 'error', version: '', detail: 'Update check failed. Try again later.' }))
    this.current = { state: 'idle', version: '', detail: 'Update checks are on.' }
    void this.check()
    this.timer = setInterval(() => this.checkIfStale(), 60 * 60 * 1000)
  }

  status(): UpdateStatus { return this.current }

  checkIfStale(): void {
    if (!this.configured || ['checking', 'available', 'downloading', 'ready'].includes(this.current.state)) return
    if (Date.now() - this.lastCheck >= 2 * 60 * 1000) void this.check()
  }

  async check(): Promise<UpdateStatus> {
    if (!this.configured || this.current.state === 'downloading' || this.current.state === 'ready') return this.current
    this.lastCheck = Date.now()
    try { await electronUpdater.autoUpdater.checkForUpdates() } catch { /* reported through the error event */ }
    return this.current
  }

  async download(): Promise<UpdateStatus> {
    if (!this.configured || this.current.state !== 'available') return this.current
    const version = this.current.version
    this.current = { state: 'downloading', version, percent: 0, detail: `Downloading ${APP_NAME} ${version}…` }
    try { this.onChange?.(this.current) } catch { /* ignore listener errors */ }
    try { await electronUpdater.autoUpdater.downloadUpdate() } catch { /* reported through the error event */ }
    return this.current
  }

  install(): void {
    if (this.current.state === 'ready') electronUpdater.autoUpdater.quitAndInstall(false, true)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const off of this.unsubs.splice(0)) off()
  }
}
