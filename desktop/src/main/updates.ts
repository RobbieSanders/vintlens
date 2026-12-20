// Automatic updates (electron-updater). Active only in packaged builds that were published
// with a release source (electron-builder writes resources/app-update.yml); otherwise inert.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater from 'electron-updater'

export interface UpdateStatus { state: 'not-configured' | 'idle' | 'checking' | 'downloading' | 'ready' | 'current' | 'error'; version: string; detail: string }

export class Updates {
  private current: UpdateStatus = { state: 'not-configured', version: '', detail: 'Automatic updates are not configured for this build.' }
  private timer: NodeJS.Timeout | null = null
  private lastCheck = 0
  onChange: ((status: UpdateStatus) => void) | null = null

  get configured(): boolean { return app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')) }

  start(): void {
    if (!this.configured) return
    const updater = electronUpdater.autoUpdater
    updater.autoDownload = true
    updater.autoInstallOnAppQuit = true
    const set = (status: UpdateStatus): void => { this.current = status; this.onChange?.(status) }
    updater.on('checking-for-update', () => set({ state: 'checking', version: '', detail: 'Checking for updates…' }))
    updater.on('update-available', info => set({ state: 'downloading', version: info.version, detail: `Downloading VintLens ${info.version}…` }))
    updater.on('update-not-available', () => set({ state: 'current', version: app.getVersion(), detail: 'VintLens is up to date.' }))
    updater.on('update-downloaded', info => set({ state: 'ready', version: info.version, detail: `VintLens ${info.version} is ready. Restart to update.` }))
    updater.on('error', () => set({ state: 'error', version: '', detail: 'Update check failed. It will be retried later.' }))
    this.current = { state: 'idle', version: '', detail: 'Automatic updates are on.' }
    void this.check()
    this.timer = setInterval(() => void this.check(), 60 * 60 * 1000)
  }

  status(): UpdateStatus { return this.current }

  checkIfStale(): void {
    if (!this.configured || this.current.state === 'checking' || this.current.state === 'downloading' || this.current.state === 'ready') return
    if (Date.now() - this.lastCheck >= 30 * 60 * 1000) void this.check()
  }

  async check(): Promise<UpdateStatus> {
    if (!this.configured) return this.current
    this.lastCheck = Date.now()
    try { await electronUpdater.autoUpdater.checkForUpdates() } catch { /* reported through the error event */ }
    return this.current
  }

  install(): void {
    if (this.current.state === 'ready') electronUpdater.autoUpdater.quitAndInstall(false, true)
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null }
}
