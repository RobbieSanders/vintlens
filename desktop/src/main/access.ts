// Camera-access state machine ported from MainActivity. Grants live in the main process; the
// renderer asks for transitions and is told when access expires.
import { SafeError, safe } from './core/errors'
import * as SecurityPolicy from './core/securityPolicy'
import { VivintClient, selectStream, type Camera } from './core/vivint'
import type { Store } from './store'
import { hdStatus } from './media/ffmpeg'
import type { SessionVault } from './vault'
import type { AccessState, CameraView, EntryResult } from '../shared/types'

const UNLOCKED_SCREENS = new Set(['settingsPin', 'grid', 'single', 'list', 'settings', 'changePin', 'refresh', 'activity', 'manage', 'recordings', 'recorded', 'event', 'setup', 'renew'])
const MAX_TIMER = 2_000_000_000

export interface AccessHooks {
  startAlerts(): void
  stopAlerts(): void
  alertsEnabled(): boolean
  clearAlertHistory(): void
  disableAlerts(): void
  onCamerasLoaded(cameras: Camera[]): void
  send(channel: string, payload?: unknown): void
  hideWindow(): void
}

export function cameraView(camera: Camera): CameraView {
  const qualities = new Set<'SD' | 'HD'>()
  const preferredHd = selectStream(camera.streams, true)
  const hasSd = camera.streams.some(o => !o.label.startsWith('HD'))
  const hdHidden = hasSd && (
    (preferredHd?.label.startsWith('HD') && hdStatus(preferredHd) === 'unavailable')
    || camera.streams.some(s => s.label.startsWith('HD') && hdStatus(s) === 'unavailable')
  )
  for (const s of camera.streams) {
    const hd = s.label.startsWith('HD')
    // HD streams found not to work (checked in the background or after failing) are hidden;
    // a camera always keeps at least one quality.
    if (hd && hdHidden) continue
    qualities.add(hd ? 'HD' : 'SD')
  }
  return { name: camera.name, key: camera.key, qualities: [...qualities] }
}

export class AccessController {
  sessionUntil = 0
  viewUntil = 0
  settingsUntil = 0
  notificationOnly = false
  private notificationEntry = false
  private targetCamera: string | null = null
  private targetExpires = 0
  screen = 'entry'
  stopped = true
  motionTestOpen = false
  motionTestCamera = ''
  private pending: VivintClient | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private settingsTimer: NodeJS.Timeout | null = null
  private generation = 0

  constructor(private readonly vault: SessionVault, private readonly security: Store, private readonly alerts: Store, private readonly hooks: AccessHooks,
    private readonly isVisible: () => boolean) {}

  pinMode(): string { return this.security.str('mode', 'balanced') }
  pinHours(): number { return this.security.num('hours', 168) }
  sleepLock(): boolean { return this.pinMode() === 'strict' || this.security.bool('sleep', false) }
  notificationBypass(): boolean { return this.pinMode() !== 'strict' && this.security.bool('notification', true) }
  normalGrant(): number { return this.vault.rememberedUntil(this.pinMode(), this.pinHours()) }

  state(): AccessState {
    return { sessionUntil: this.sessionUntil, viewUntil: this.viewUntil, settingsUntil: this.settingsUntil, notificationOnly: this.notificationOnly }
  }

  unlockedScreen(): boolean { return this.sessionUntil > 0 && UNLOCKED_SCREENS.has(this.screen) }

  canView(): boolean {
    const now = Date.now()
    return this.sessionUntil > now && this.viewUntil > now && this.vault.exists()
  }

  canSettings(): boolean { return this.canView() && this.settingsUntil > Date.now() && !this.notificationOnly }

  requireView(): void { if (!this.canView()) throw new SafeError('PIN authorization expired.') }
  requireSettings(): void { if (!this.canSettings()) throw new SafeError('Protected settings session expired. Enter your PIN again.') }

  /** A camera chosen from an alert popup or notification (AlertService ticket equivalent). */
  requestCamera(camera: string, lifetimeMs: number): void {
    this.targetCamera = camera
    this.targetExpires = Date.now() + lifetimeMs
    this.notificationEntry = true
  }

  setScreen(name: string): void {
    this.screen = name
    if (!['settings', 'manage', 'changePin', 'setup'].includes(name)) this.clearSettingsTimer()
    else this.scheduleSettingsExpiry()
    if (this.unlockedScreen()) this.resetIdle()
  }

  touch(): void {
    if (this.unlockedScreen()) this.resetIdle()
    if (this.canSettings() && ['settings', 'manage', 'changePin', 'setup'].includes(this.screen)) {
      this.settingsUntil = Date.now() + 300000
      this.scheduleSettingsExpiry()
    }
  }

  private consumeTarget(): string | null {
    const target = this.targetCamera
    this.targetCamera = null
    return target && this.targetExpires >= Date.now() ? target : null
  }

  async entry(message: string): Promise<EntryResult> {
    this.stopped = false
    const gen = this.generation
    if (!this.vault.exists() || !this.vault.usable()) {
      this.notificationEntry = false; this.targetCamera = null
      this.hooks.stopAlerts()
      return { state: 'login', message }
    }
    const normal = this.normalGrant()
    const alert = this.notificationEntry && this.notificationBypass() ? this.vault.notificationUntil() : 0
    if (normal > 0 || alert > 0) {
      this.notificationOnly = normal === 0
      this.viewUntil = normal > 0 ? normal : Math.min(alert, Date.now() + SecurityPolicy.IDLE_MS)
      this.sessionUntil = this.vault.sessionEnd()
      this.screen = 'loading'
      try {
        const cameras = await this.vault.cameraInventory(true)
        if (gen !== this.generation) throw new SafeError('Access changed. Try again.')
        this.hooks.onCamerasLoaded(cameras)
        const fromNotification = this.notificationEntry
        const target = this.consumeTarget()
        if (!target) this.notificationEntry = false
        if (this.notificationOnly && !target) {
          this.notificationOnly = false; this.sessionUntil = 0; this.viewUntil = 0
          return { state: 'pin', message: 'Camera not found. Unlock to view all cameras.' }
        }
        return { state: 'open', cameras: cameras.map(cameraView), target, notificationOnly: this.notificationOnly, fromNotification }
      } catch (e) {
        this.notificationOnly = false; this.sessionUntil = 0; this.viewUntil = 0
        return this.vault.exists() ? { state: 'pin', message: safe(e) } : { state: 'login', message: safe(e) }
      }
    }
    return { state: 'pin', message }
  }

  private grantAfterPin(until: number): void {
    this.sessionUntil = until
    const remembered = this.normalGrant()
    this.viewUntil = remembered > 0 ? remembered : until
    this.notificationOnly = false
  }

  // ---- Sign-in ----
  async login(email: string, password: string): Promise<{ next: 'mfa' | 'enroll' }> {
    this.pending?.clear()
    const client = new VivintClient()
    this.pending = client
    try {
      if (!(await client.login(email, password))) return { next: 'mfa' }
      this.hooks.onCamerasLoaded(await client.cameras())
      return { next: 'enroll' }
    } catch (e) {
      client.clear()
      if (this.pending === client) this.pending = null
      throw new SafeError(safe(e))
    }
  }

  async verify(code: string): Promise<{ next: 'mfa' | 'enroll' }> {
    const client = this.pending
    if (!client) throw new SafeError('Start sign-in again.')
    if (!/^[0-9]{4,10}$/.test(code)) throw new SafeError('Enter the numeric verification code.')
    try {
      if (!(await client.verify(code))) return { next: 'mfa' }
      this.hooks.onCamerasLoaded(await client.cameras())
      return { next: 'enroll' }
    } catch (e) {
      client.clear()
      this.pending = null
      throw new SafeError(safe(e))
    }
  }

  async enroll(pin: string): Promise<EntryResult> {
    const client = this.pending
    if (!client) throw new SafeError('Sign-in cancelled.')
    try {
      await this.vault.enroll(client, pin)
      client.clear()
      this.pending = null
      const until = await this.vault.checkPin(pin)
      this.grantAfterPin(until)
      if (this.hooks.alertsEnabled()) this.hooks.startAlerts()
      const cameras = await this.vault.cameraInventory(false)
      this.hooks.onCamerasLoaded(cameras)
      return { state: 'open', cameras: cameras.map(cameraView), target: this.consumeTarget(), notificationOnly: false, fromNotification: false }
    } catch (e) {
      client.clear()
      this.pending = null
      return this.entry(safe(e))
    }
  }

  // ---- Renewing the 30-day Vivint sign-in without re-creating the PIN ----
  private async finishRenewal(client: VivintClient): Promise<{ next: 'mfa' | 'done'; sessionUntil: number }> {
    const until = await this.vault.renew(client)
    client.clear()
    if (this.pending === client) this.pending = null
    this.sessionUntil = until
    this.regrant()
    return { next: 'done', sessionUntil: until }
  }

  async renewLogin(email: string, password: string): Promise<{ next: 'mfa' | 'done'; sessionUntil: number }> {
    this.requireView()
    this.pending?.clear()
    const client = new VivintClient()
    this.pending = client
    try {
      if (!(await client.login(email, password))) return { next: 'mfa', sessionUntil: this.sessionUntil }
      return await this.finishRenewal(client)
    } catch (e) {
      client.clear()
      if (this.pending === client) this.pending = null
      throw new SafeError(safe(e))
    }
  }

  async renewVerify(code: string): Promise<{ next: 'mfa' | 'done'; sessionUntil: number }> {
    this.requireView()
    const client = this.pending
    if (!client) throw new SafeError('Start sign-in again.')
    if (!/^[0-9]{4,10}$/.test(code)) throw new SafeError('Enter the numeric verification code.')
    try {
      if (!(await client.verify(code))) return { next: 'mfa', sessionUntil: this.sessionUntil }
      return await this.finishRenewal(client)
    } catch (e) {
      client.clear()
      this.pending = null
      throw new SafeError(safe(e))
    }
  }

  cancelAuth(): void {
    this.pending?.clear()
    this.pending = null
  }

  async unlock(pin: string): Promise<EntryResult> {
    if (!/^[0-9]{6}$/.test(pin)) throw new SafeError('Enter your six-digit PIN.')
    try {
      const until = await this.vault.checkPin(pin)
      const cameras = await this.vault.cameraInventory(true)
      this.grantAfterPin(until)
      if (this.hooks.alertsEnabled()) this.hooks.startAlerts()
      this.hooks.onCamerasLoaded(cameras)
      const target = this.consumeTarget()
      this.notificationEntry = false
      return { state: 'open', cameras: cameras.map(cameraView), target, notificationOnly: false, fromNotification: false }
    } catch (e) {
      if (!this.vault.exists()) { this.hooks.stopAlerts(); return { state: 'login', message: safe(e) } }
      return { state: 'pin', message: safe(e) }
    }
  }

  async verifySettings(pin: string): Promise<AccessState> {
    if (!this.canView()) throw new SafeError('PIN authorization expired.')
    if (!/^[0-9]{6}$/.test(pin)) throw new SafeError('Enter your six-digit PIN.')
    try {
      const until = await this.vault.checkPin(pin)
      this.grantAfterPin(until)
      this.settingsUntil = Date.now() + 300000
      return this.state()
    } catch (e) {
      const message = safe(e)
      if (!this.vault.exists() || message.includes('Locked') || message.includes('PIN locked')) this.lock(message)
      throw new SafeError(message)
    }
  }

  async changePin(oldPin: string, newPin: string): Promise<AccessState> {
    this.requireSettings()
    try {
      const until = await this.vault.changePin(oldPin, newPin)
      this.grantAfterPin(until)
      this.settingsUntil = Date.now() + 300000
      return this.state()
    } catch (e) {
      const message = safe(e)
      if (!this.vault.exists() || message.includes('Locked for five minutes') || message.includes('PIN locked')) this.lock(message)
      throw new SafeError(message)
    }
  }

  /** After the PIN mode or duration changes in protected settings. */
  regrant(): void { if (this.sessionUntil > 0) this.grantAfterPin(this.sessionUntil) }

  // ---- Locking and expiry ----
  private invalidate(): void {
    this.generation++
    this.clearIdle()
    this.clearSettingsTimer()
    this.motionTestOpen = false
    this.motionTestCamera = ''
    this.cancelAuth()
  }

  lock(message: string): void {
    this.vault.revokeAccess()
    this.invalidate()
    this.sessionUntil = 0; this.viewUntil = 0; this.settingsUntil = 0; this.notificationOnly = false; this.notificationEntry = false; this.targetCamera = null
    this.hooks.send('access:expired', { message, exit: false })
  }

  expireView(): void {
    const exit = this.notificationOnly
    this.invalidate()
    this.sessionUntil = 0; this.viewUntil = 0; this.settingsUntil = 0; this.notificationOnly = false; this.notificationEntry = false; this.targetCamera = null
    this.hooks.send('access:expired', { message: 'PIN authorization expired.', exit })
    if (exit) this.hooks.hideWindow()
  }

  /** Window hidden, minimized or computer locked (Activity onPause/onStop/screen off). */
  suspend(reason: 'hidden' | 'sleep'): void {
    if (reason === 'sleep') { this.settingsUntil = 0; if (this.sleepLock()) this.vault.revokeAccess() }
    else if (this.pinMode() === 'strict') this.vault.revokeAccess()
    if (this.stopped) return
    this.invalidate()
    this.screen = 'entry'; this.sessionUntil = 0; this.viewUntil = 0; this.settingsUntil = 0; this.notificationOnly = false; this.stopped = true
    if (reason === 'hidden') { this.targetCamera = null; this.notificationEntry = false }
    this.hooks.send('access:suspended')
  }

  signOut(): void {
    if (this.screen === 'settings' && !this.canSettings()) throw new SafeError('Protected settings session expired. Enter your PIN again.')
    this.invalidate()
    this.sessionUntil = 0; this.viewUntil = 0; this.settingsUntil = 0; this.notificationOnly = false
    this.hooks.disableAlerts()
    this.hooks.stopAlerts()
    this.vault.clear()
    this.hooks.clearAlertHistory()
  }

  private clearIdle(): void { if (this.idleTimer) clearTimeout(this.idleTimer); this.idleTimer = null }
  private clearSettingsTimer(): void { if (this.settingsTimer) clearTimeout(this.settingsTimer); this.settingsTimer = null }

  private scheduleSettingsExpiry(): void {
    this.clearSettingsTimer()
    const left = this.settingsUntil - Date.now()
    this.settingsTimer = setTimeout(() => {
      this.settingsTimer = null
      if (['settings', 'changePin', 'manage', 'setup'].includes(this.screen)) {
        this.motionTestOpen = false
        this.motionTestCamera = ''
        this.settingsUntil = 0
        this.hooks.send('access:settings-expired')
      }
    }, Math.max(1, Math.min(left, MAX_TIMER)))
  }

  private resetIdle(): void {
    this.clearIdle()
    const left = Math.min(this.sessionUntil, this.viewUntil) - Date.now()
    if (left <= 0 || !this.vault.exists()) { this.expireView(); return }
    const idleLock = this.alerts.bool('idleLock', false)
    const delay = idleLock ? Math.min(left, SecurityPolicy.IDLE_MS) : left
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!idleLock && Math.min(this.sessionUntil, this.viewUntil) - Date.now() > 0) { this.resetIdle(); return }
      if (this.alerts.bool('idleLock', false) && !this.notificationOnly) this.lock('Camera access locked.')
      else this.expireView()
    }, Math.max(1, Math.min(delay, MAX_TIMER)))
  }

  // ---- Alert-service visibility queries (MainActivity static helpers) ----
  visible(): boolean { return this.isVisible() && !this.stopped }

  motionSettingsAllowed(): boolean {
    const now = Date.now()
    return this.visible() && this.screen === 'settings' && this.sessionUntil > now && this.viewUntil > now && this.settingsUntil > now
  }
  motionTestActive(): boolean { return this.motionSettingsAllowed() && this.motionTestOpen }
  motionForegroundAllowed(): boolean {
    if (!this.visible() || this.motionSettingsAllowed()) return true
    const now = Date.now()
    return this.alerts.bool('localRunOnDashboard', false) && this.screen === 'grid' && this.sessionUntil > now && this.viewUntil > now
  }

  foregroundAlertAllowed(): boolean {
    const now = Date.now()
    if (!this.visible() || !this.unlockedScreen() || this.screen === 'settingsPin' || this.screen === 'changePin' || this.sessionUntil <= now || this.viewUntil <= now) return false
    return true
  }
}
