// Alert popup window (replaces the Android TYPE_APPLICATION_OVERLAY window).
import { BrowserWindow, screen } from 'electron'
import type { PopupPayload } from '../shared/types'
import { choosePopupDisplay, type WorkArea } from './windowBounds'

export interface PopupLayout { position: string; size: string; display?: string; interactive: boolean }

export class PopupManager {
  private window: BrowserWindow | null = null
  private layout: PopupLayout | null = null
  private area: WorkArea | null = null
  private targetWidth = 320
  private height = 140
  private protectedContent = true
  onClosed: ((owner: number, unexpected: boolean) => void) | null = null
  onVisibility: ((state: string) => void) | null = null

  constructor(private readonly preload: string, private readonly load: (win: BrowserWindow, page: 'popup') => void) {}

  setContentProtection(on: boolean): void {
    this.protectedContent = on
    if (this.window && !this.window.isDestroyed()) this.window.setContentProtection(on)
  }

  get active(): boolean { return !!this.window && !this.window.isDestroyed() }
  get webContentsId(): number { return this.window && !this.window.isDestroyed() ? this.window.webContents.id : -1 }

  private pickArea(display?: string): WorkArea {
    const primary = screen.getPrimaryDisplay()
    if (display === 'Display with cursor') {
      return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    }
    if (display === 'Secondary display') {
      const other = screen.getAllDisplays().find(d => d.id !== primary.id)
      return (other ?? primary).workArea
    }
    return choosePopupDisplay(screen.getAllDisplays().map(d => d.workArea), primary.workArea, screen.getCursorScreenPoint(), display ?? 'Primary display')
  }

  private width(size: string, area: WorkArea): number {
    const fraction = size === 'Small' ? 0.2 : size === 'Large' ? 0.32 : 0.26
    return Math.min(400, Math.max(220, Math.round(area.width * fraction)))
  }

  private bounds(width: number, height: number, position: string, area: WorkArea): Electron.Rectangle {
    const margin = 24
    const h = Math.min(height, area.height - margin * 2)
    const x = position.endsWith('left') ? area.x + margin : area.x + area.width - width - margin
    const y = position.startsWith('Bottom') ? area.y + area.height - h - margin : area.y + margin
    return { x, y, width, height: h }
  }

  show(payload: PopupPayload, layout: PopupLayout): boolean {
    this.close()
    try {
      const area = this.pickArea(layout.display)
      const width = this.width(layout.size, area)
      this.layout = layout
      this.area = area
      this.targetWidth = width
      this.height = 140
      const win = new BrowserWindow({
        ...this.bounds(width, this.height, layout.position, area), frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
        fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, focusable: layout.interactive, show: false, backgroundColor: '#172130',
        title: 'ArgusView alert', roundedCorners: true,
        webPreferences: { preload: this.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false, backgroundThrottling: false }
      })
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setContentProtection(this.protectedContent)
      win.setVisibleOnAllWorkspaces(true)
      if (!layout.interactive) win.setIgnoreMouseEvents(true)
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', event => event.preventDefault())
      const owner = win.webContents.id
      win.webContents.on('render-process-gone', () => { if (this.window === win && !win.isDestroyed()) win.destroy() })
      win.once('ready-to-show', () => {
        if (win.isDestroyed() || this.window !== win) return
        // Re-apply bounds after window creation so Windows multi-monitor DPI scaling places it on the chosen display.
        if (this.area && this.layout) win.setBounds(this.bounds(this.targetWidth, this.height, this.layout.position, this.area))
        win.showInactive()
        this.onVisibility?.('Window reports visible')
      })
      win.webContents.once('did-finish-load', () => { if (!win.isDestroyed() && this.window === win) win.webContents.send('popup:payload', payload) })
      win.on('closed', () => {
        const wasCurrent = this.window === win
        if (wasCurrent) {
          this.window = null
          this.onVisibility?.('Window reports gone')
        }
        this.onClosed?.(owner, wasCurrent)
      })
      this.window = win
      this.load(win, 'popup')
      return true
    } catch {
      this.window = null
      return false
    }
  }

  resize(height: number): void {
    const win = this.window
    if (!win || win.isDestroyed() || !this.layout) return
    const area = this.area ?? screen.getPrimaryDisplay().workArea
    this.height = Math.max(80, Math.min(900, Math.round(height)))
    win.setBounds(this.bounds(this.targetWidth, this.height, this.layout.position, area))
  }

  send(channel: string, payload?: unknown): void {
    const win = this.window
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  close(): void {
    const win = this.window
    this.window = null
    this.area = null
    if (win && !win.isDestroyed()) win.destroy()
  }
}
