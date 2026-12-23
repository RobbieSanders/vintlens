// Port of AlertService: background monitoring while signed in (system tray replaces the
// Android foreground service).
import { shouldDecode } from './media/ffmpeg'
import { Notification, net, type NativeImage } from 'electron'
import { AlertExtras, AlertPreferences, alertCameraKey } from './alertPrefs'
import type { AccessController } from './access'
import * as AlertLogic from './core/alertLogic'
import { AlertWindow } from './core/alertLogic'
import { SafeError } from './core/errors'
import * as EventTimestamp from './core/eventTimestamp'
import { selectFfmpegStream, type Alert, type Camera } from './core/provider'
import type { LiveStreamHub } from './media/liveStreams'
import type { MediaRegistry } from './media/registry'
import { FRAME_HEIGHT, FRAME_WIDTH } from './media/timeShift'
import type { LocalEventStore } from './motion/localEvents'
import { LocalEventPreview } from './motion/localPreview'
import { LocalClipHandoff } from './motion/logic'
import { LocalMotionMonitor } from './motion/monitor'
import { PersonDetector } from './motion/personDetector'
import type { PopupManager } from './popup'
import * as Recordings from './recordings'
import type { SourceManager } from './sources'
import type { Store } from './store'
import type { SessionVault } from './vault'
import { sendWebhook } from './webhooks'
import type { AiHardwareProfile, CameraAiStatus, PopupPayload, StreamHandle } from '../shared/types'
import { addMaskedBox } from '../shared/zones'

export interface AlertDeps {
  vault: SessionVault
  sources: SourceManager
  options: AlertPreferences
  extras: AlertExtras
  localEvents: LocalEventStore
  diagnostics: Store
  security: Store
  access: AccessController
  popups: PopupManager
  live: LiveStreamHub
  media: MediaRegistry
  cacheRoot: string
  icon: NativeImage
  awake(): boolean
  transcode(): boolean
  keepWarmKey(): string
  aiHardware?(): AiHardwareProfile | null
  openCamera(camera: string, lifetimeMs: number): void
  foregroundToast(text: string): boolean
  notifyDashboard?(payload: { camera: string; cameraKey: string; kind: string; time: number }): void
  onCamerasChanged?(): void
  trayStatus(text: string | null): void
}

const LOCAL_KINDS: Record<string, string> = {
  'Person seen': 'Local person detected',
  'Person lingering': 'Local person lingering',
  'Vehicle seen': 'Local vehicle detected',
  'Animal seen': 'Local animal detected',
  'Motion detected': 'Local motion detected'
}

export class AlertService {
  private readonly alertWindow = new AlertWindow()
  private activeAlert: Alert | null = null
  private activePayload: PopupPayload | null = null
  private activeOverlay = false
  private notification: Notification | null = null
  private running = false
  private started = 0
  private pollTimer: NodeJS.Timeout | null = null
  private motionTimer: NodeJS.Timeout | null = null
  private polling = false
  private motionBusy = false
  private failedPolls = 0
  private nextPollAllowed = 0
  private lastPollFinished = -1
  private pushUnsubs = new Map<string, () => void>()
  private cameraHintAt = 0
  private lastHintPoll = -10000
  private lastBackgroundKeep = 0
  private readonly recentPushDoorbells = new Map<string, number>()
  private readonly recentHistoryDoorbells = new Map<string, number>()
  private readonly recentLocalAlerts = new Map<string, number>()
  private localMonitors = new Map<string, LocalMotionMonitor>()
  private sharedAi: PersonDetector | null = null
  private liveGuardCount = 0
  private savedLocalEventIds = new Map<string, string>()
  private readonly busyClipFiles = new Set<string>()
  private readonly deferredDeleteClips = new Set<string>()
  private snoozeTimer: NodeJS.Timeout | null = null
  private localArms = new Map<string, string>()
  private localArmsAt = 0
  private localArmsSession = ''
  private readonly handoff = new LocalClipHandoff()
  private pendingLocal: LocalEventPreview | null = null
  private popupClip: string | null = null
  private popupClipToken: string | null = null
  private localTimeout: NodeJS.Timeout | null = null
  private expiry: NodeJS.Timeout | null = null
  private pendingTest: NodeJS.Timeout | null = null
  private guardTimer: NodeJS.Timeout | null = null
  private popupShownAt = 0
  private previewSession = ''
  private previewModeAtShow = ''
  private unsubscribe: (() => void) | null = null

  constructor(private readonly deps: AlertDeps) {
    deps.popups.onClosed = (owner, unexpected) => {
      deps.live.closeOwner(owner)
      deps.media.releaseOwner(owner)
      if (unexpected && this.activeOverlay) this.dismissPopup('Popup closed externally')
    }
    deps.popups.onVisibility = state => this.diag('windowVisibility', `${state} · ${EventTimestamp.display(Date.now())}`)
    this.unsubscribe = deps.options.prefs.onChange(key => setImmediate(() => this.preferencesChanged(key)))
    // Clear any stale live-session marker left behind by a reboot or abrupt app exit.
    // FFmpeg and ONNX run in isolated child processes, so a previous unclean exit should not
    // permanently downgrade the user's detection engine from Live to Buffered.
    if (deps.diagnostics.bool('liveActive54', false)) {
      deps.diagnostics.set('liveActive54', false).commit()
    }
    this.scheduleSnoozeRefresh()
  }

  private get d(): Store { return this.deps.diagnostics }
  private get options(): AlertPreferences { return this.deps.options }
  private diag(key: string, value: string | number | boolean): void { this.d.set(key, value) }
  monitoring(): boolean { return this.running }

  aiStatuses(): CameraAiStatus[] {
    return [...this.localMonitors.entries()].map(([key, m]) => m.cameraStatus(key))
  }

  snooze(minutes: number): void {
    const until = minutes > 0 ? Date.now() + minutes * 60000 : 0
    this.options.setSnoozeUntil(until)
    if (until > 0) this.closePopup('Alerts snoozed')
    this.scheduleSnoozeRefresh()
    this.refreshTrayStatus()
  }

  snoozeCamera(cameraKey: string, minutes: number): number {
    const until = minutes > 0 ? Date.now() + minutes * 60000 : 0
    this.options.setCameraSnoozeUntil(cameraKey, until)
    if (until > 0 && this.activeAlert) {
      const activeCam = alertCameraKey(this.activeAlert)
      if (activeCam === cameraKey) this.closePopup('Camera snoozed')
    }
    return until
  }

  private scheduleSnoozeRefresh(): void {
    if (this.snoozeTimer) { clearTimeout(this.snoozeTimer); this.snoozeTimer = null }
    const until = this.options.snoozeUntil()
    if (until > Date.now()) {
      this.snoozeTimer = setTimeout(() => {
        this.snoozeTimer = null
        this.options.setSnoozeUntil(0)
        this.refreshTrayStatus()
      }, Math.min(until - Date.now() + 250, 2_000_000_000))
    }
  }

  private refreshTrayStatus(): void {
    if (!this.running) { this.deps.trayStatus(null); return }
    const until = this.options.snoozeUntil()
    if (until > Date.now()) {
      const time = new Date(until).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      this.deps.trayStatus(`Alerts snoozed until ${time}`)
    } else if (this.options.get('dnd', false)) {
      this.deps.trayStatus('Do not disturb')
    } else {
      this.deps.trayStatus('Monitoring selected camera events')
    }
  }

  private preferencesChanged(key: string): void {
    const active = this.activeAlert
    if (active && !active.key.startsWith('test') && (!this.options.enabled() || !this.options.matches(active))) this.closePopup('Notification preferences changed')
    if (AlertPreferences.isLocalMotion(this.activeAlert)) {
      if (key === 'previewMode' || key === 'localPreview' || !this.options.localMotionMatches(this.activeAlert!, this.deps.vault.sessionMarker())) this.closePopup('Local alert preferences changed')
    } else if (this.activeAlert && (!this.options.previewEnabled() || key === 'previewMode')) this.deps.popups.send('popup:stop-preview', 'Preview hidden for privacy or performance')
    if (key === 'enabled') { if (this.options.enabled()) this.start(); else this.stop() }
    if (key === 'dnd' || key === 'snoozeUntil') { this.scheduleSnoozeRefresh(); this.refreshTrayStatus() }
    this.refreshRealtime()
  }

  private acquireSharedAi(): PersonDetector {
    if (this.sharedAi && !this.sharedAi.isAlive()) {
      this.sharedAi.close()
      this.sharedAi = null
    }
    if (!this.sharedAi) this.sharedAi = new PersonDetector()
    return this.sharedAi
  }
  private deleteClipWhenIdle(file: string | null): void {
    if (!file) return
    if (this.busyClipFiles.has(file)) {
      this.deferredDeleteClips.add(file)
      return
    }
    LocalEventPreview.deleteClip(file)
  }
  private archiveClip(savedId: string, clipFile: string, deleteAfter: boolean): void {
    this.busyClipFiles.add(clipFile)
    void this.deps.localEvents.attachClipFromPlaylist(savedId, clipFile, this.options.localEventsCapMb()).finally(() => {
      this.busyClipFiles.delete(clipFile)
      if (deleteAfter || this.deferredDeleteClips.delete(clipFile)) LocalEventPreview.deleteClip(clipFile)
    })
  }
  private closeSharedAi(): void {
    if (this.sharedAi) { this.sharedAi.close(); this.sharedAi = null }
  }
  private setLiveGuard(active: boolean): boolean {
    if (active) {
      this.liveGuardCount++
      if (this.liveGuardCount === 1) {
        this.d.set('liveActive54', true)
        return this.d.commit()
      }
      return true
    }
    this.liveGuardCount = Math.max(0, this.liveGuardCount - 1)
    if (this.liveGuardCount === 0) {
      this.d.set('liveActive54', false)
      this.d.commit()
    }
    return true
  }
  private makeMonitor(): LocalMotionMonitor {
    return new LocalMotionMonitor({
      vault: this.deps.vault,
      listCameras: () => this.deps.sources.listAllCameras(false),
      options: this.options, diagnostics: this.d, cacheRoot: this.deps.cacheRoot,
      visible: () => this.deps.access.visible(), foregroundAllowed: () => this.deps.access.motionForegroundAllowed(),
      testActive: () => this.deps.access.motionTestActive(), transcode: () => this.deps.transcode(),
      acquireAi: () => this.acquireSharedAi(),
      aiHardware: () => this.deps.aiHardware?.() ?? null,
      onLiveGuard: active => this.setLiveGuard(active),
      onHdUnavailable: () => this.deps.onCamerasChanged?.()
    })
  }

  // ---- Lifecycle ----
  start(): void {
    const testing = this.deps.access.motionTestActive()
    if (!this.deps.vault.appLock.exists() || !this.deps.sources.hasAnyEnabledSource() || (!this.options.enabled() && !testing)) { this.stop(); return }
    if (this.running) { this.refreshRealtime(); return }
    this.started = Date.now()
    this.running = true
    this.scheduleSnoozeRefresh()
    this.refreshTrayStatus()
    this.pollTimer = setInterval(() => { void this.pollIfDue() }, 1000)
    this.motionTimer = setInterval(() => { void this.checkLocalMotion() }, 500)
    this.refreshRealtime()
  }

  stop(): void {
    const wasRunning = this.running
    this.running = false
    this.stopRealtime()
    if (this.pollTimer) clearInterval(this.pollTimer)
    if (this.motionTimer) clearInterval(this.motionTimer)
    if (this.snoozeTimer) clearTimeout(this.snoozeTimer)
    this.pollTimer = null; this.motionTimer = null; this.snoozeTimer = null
    for (const m of this.localMonitors.values()) m.close()
    this.localMonitors.clear()
    this.liveGuardCount = 0
    this.closeSharedAi()
    if (wasRunning) this.closePopup('Monitoring service stopped')
    if (this.pendingTest) clearTimeout(this.pendingTest)
    this.pendingTest = null
    this.deps.trayStatus(null)
  }

  dispose(): void { this.stop(); this.closePopup('Application closing'); this.unsubscribe?.() }

  /** Computer locked or asleep (SCREEN_OFF), or woke up (SCREEN_ON). */
  power(awake: boolean): void {
    if (awake) { this.refreshRealtime(); return }
    this.stopRealtime()
    this.closePopup('Computer locked or asleep')
  }

  async testWebhook(cameraName: string, cameraKey: string): Promise<string> {
    const cfg = this.options.webhookConfig()
    if (!cfg.url.trim()) return 'Enter a webhook URL first.'
    const res = await sendWebhook({ ...cfg, enabled: true }, {
      kind: 'Test notification', camera: cameraName, cameraKey, arm: 'Demo', time: Date.now(), source: 'ArgusView test'
    })
    return res.detail
  }
  test(camera: string | null, delayed: boolean, cameraKey = ''): string {
    if (!this.deps.vault.appLock.exists()) return 'Set up your PIN before testing.'
    if (this.pendingTest) { clearTimeout(this.pendingTest); this.pendingTest = null }
    if (delayed) {
      this.pendingTest = setTimeout(() => { this.pendingTest = null; this.runTest(camera, cameraKey) }, 15000)
      this.diag('test', 'Test scheduled in 15 seconds; switch to another app now.')
      return 'Test in 15 seconds. Switch to another app now.'
    }
    this.runTest(camera, cameraKey)
    return this.d.str('test', 'No result.')
  }

  private runTest(camera: string | null, cameraKey = ''): void {
    if (!camera) this.diag('test', 'No test camera supplied.')
    else if (!this.deps.awake() || !this.deps.vault.appLock.exists()) this.diag('test', 'Computer or session is unavailable.')
    else if (this.activeAlert && !this.activeAlert.key.startsWith('test')) this.diag('test', 'A real alert is already showing. Dismiss it before testing.')
    else this.showEvent({ key: cameraKey ? `test:${cameraKey}` : 'test', camera, kind: 'Test notification', arm: 'Demo', time: Date.now(), history: null })
  }

  // ---- Real-time push events (generic across all push-capable plugins) ----
  private refreshRealtime(): void {
    if (!this.running || !this.options.enabled() || !this.options.realtime() || !this.deps.awake() || !this.deps.vault.appLock.exists()) {
      this.stopRealtime()
      return
    }
    const activeIds = new Set(this.deps.sources.activePushSources().map(s => s.instanceId))
    for (const [id, unsub] of [...this.pushUnsubs]) {
      if (!activeIds.has(id)) { unsub(); this.pushUnsubs.delete(id) }
    }
    if (!activeIds.size) {
      this.diag('realtimeState', 'No active push event sources')
      return
    }
    for (const instanceId of activeIds) {
      if (this.pushUnsubs.has(instanceId)) continue
      // Mark slot immediately so concurrent refreshes don't double-subscribe.
      let cancelled = false
      const placeholder = (): void => { cancelled = true }
      this.pushUnsubs.set(instanceId, placeholder)
      this.diag('realtimeState', 'Starting push subscription')
      void this.deps.sources.subscribePushForSource(instanceId, {
        onStatus: msg => { if (this.running && this.options.realtime()) this.diag('realtimeState', msg) },
        onCameraHint: (cameraKey, time) => {
          if (!this.running || !this.options.realtime() || Math.abs(Date.now() - time) > 45000) return
          this.cameraHintAt = Math.max(this.cameraHintAt, performance.now() + 1)
          this.d.setMany({
            realtimeMessages: this.d.num('realtimeMessages', 0) + 1,
            realtimeVisitors: this.d.num('realtimeVisitors', 0) + 1,
            realtimeLast: Date.now(),
            realtimeDecision: 'Camera update received; expedited history verification pending'
          })
          void this.prewarmCameraKey(cameraKey, false)
        },
        onAlert: a => {
          const received = Date.now()
          if (!this.running || !this.options.realtime() || !this.deps.awake()) return
          this.d.setMany({
            realtimeMessages: this.d.num('realtimeMessages', 0) + 1,
            ...(a.kind === 'Doorbell pressed' ? { realtimeDings: this.d.num('realtimeDings', 0) + 1 } : {}),
            realtimeLast: received
          })
          if (Math.abs(received - a.time) > 45000 || a.time < this.started) return
          if (!this.options.matches(a)) { this.diag('realtimeDecision', 'Push alert filtered by preferences'); return }
          if (this.crossDuplicate(a, true) || !this.deps.extras.first(a.key, received)) { this.diag('realtimeDecision', 'Push alert already seen'); return }
          this.diag('realtimeDecision', 'Authorized push alert; submitting popup')
          this.deliverReal(a, received, received, 0, 0, 'Push')
        }
      }).then(unsub => {
        if (cancelled || !this.running || this.pushUnsubs.get(instanceId) !== placeholder) unsub()
        else this.pushUnsubs.set(instanceId, unsub)
      }).catch(() => {
        if (this.pushUnsubs.get(instanceId) === placeholder) this.pushUnsubs.delete(instanceId)
        this.diag('realtimeState', 'Push subscription unavailable; history fallback')
      })
    }
  }

  private stopRealtime(): void {
    this.cameraHintAt = 0
    for (const unsub of this.pushUnsubs.values()) unsub()
    this.pushUnsubs.clear()
    this.diag('realtimeState', this.options.realtime() ? 'Paused; history fallback' : 'Disabled; history polling')
  }

  private crossDuplicate(a: Alert, push: boolean): boolean {
    if (a.kind !== 'Doorbell pressed') return false
    const key = AlertLogic.hash(AlertLogic.panel(a.key) + ':' + a.camera.toLowerCase())
    const own = push ? this.recentPushDoorbells : this.recentHistoryDoorbells
    const other = push ? this.recentHistoryDoorbells : this.recentPushDoorbells
    const now = Date.now()
    for (const map of [own, other]) for (const [k, v] of map) if (now - v > 600000) map.delete(k)
    const previous = other.get(key)
    const duplicate = previous !== undefined && Math.abs(previous - a.time) <= 45000
    if (!duplicate) own.set(key, a.time)
    return duplicate
  }

  // ---- History polling ----
  private async pollIfDue(): Promise<void> {
    if (!this.running) return
    const now = performance.now()
    // Optional background keep-warm for one priority camera (e.g. Driveway or Doorbell) so real alerts open instantly.
    const keepKey = this.deps.keepWarmKey()
    if (keepKey && !this.deps.access.visible() && this.deps.awake() && now - this.lastBackgroundKeep >= 10000) {
      this.lastBackgroundKeep = now
      void this.prewarmCameraKey(keepKey, true)
    }
    if (this.polling) return
    if (now < this.nextPollAllowed) return
    const hint = this.cameraHintAt
    const push = this.options.realtime() && hint > 0 && now - hint <= 45000 && now - this.lastHintPoll >= 5000 && this.deps.awake()
    if (hint > 0 && now - hint > 45000) this.cameraHintAt = 0
    if (!push && !AlertLogic.due(this.lastPollFinished, now, this.options.pollSeconds())) return
    if (push) { this.cameraHintAt = 0; this.lastHintPoll = now }
    this.polling = true
    try { await this.poll(push) } finally { this.polling = false; this.lastPollFinished = performance.now() }
  }

  private async poll(pushHint: boolean): Promise<void> {
    if (!this.running) return
    if (!this.deps.vault.appLock.usable() || !this.deps.sources.hasAnyEnabledSource()) { this.stop(); return }
    if (!this.options.enabled()) {
      if (!this.deps.access.motionTestActive()) this.stop()
      return
    }
    if (!this.deps.sources.activePollSources().length) {
      this.diag('pollState', 'Idle: no active cloud history sources')
      return
    }
    if (!this.deps.awake()) { this.diag('pollState', 'Paused: computer locked or asleep'); return }
    if (!net.isOnline()) { this.diag('pollState', 'Network unavailable; waiting to reconnect'); return }
    try {
      const requestedAt = Date.now(), requestStart = performance.now()
      const previousSuccess = this.d.num('lastSuccess', 0)
      this.d.setMany({ lastAttempt: requestedAt, pollState: pushHint ? 'Checking history after push camera update' : 'Checking history' })
      const motionSession = this.deps.vault.sessionMarker()
      const batch = await this.deps.sources.pollAllAlerts(this.options.get('historyLocalTime', false))
      const receivedAt = Date.now(), requestMs = Math.round(performance.now() - requestStart)
      this.localArms = new Map(batch.cameraArms); this.localArmsSession = motionSession; this.localArmsAt = performance.now()
      if (!this.running || !this.deps.vault.appLock.exists()) return
      const info: Record<string, string | number> = { pollReport: batch.report, lastRequestMs: requestMs,
        pollState: batch.historyResponses === 0 ? 'No compatible history response' : batch.historyFailures > 0 ? 'Partial history response' : 'History retrieved' }
      if (batch.historyResponses > 0) info.lastSuccess = receivedAt
      this.d.setMany(info)
      if (batch.historyResponses === 0) { this.backoff(); return }
      if (batch.historyFailures > 0) this.backoff()
      else { this.failedPolls = 0; this.nextPollAllowed = 0; this.diag('retryDelay', 'None') }
      const events = [...batch.events].sort((a, b) => a.time - b.time)
      let newest: Alert | null = null
      let eligible = 0, duplicates = 0, beforeStart = 0, blocked = 0
      for (const a of events) {
        if (a.time < this.started) { beforeStart++; continue }
        if (!this.deps.extras.first(a.key, Date.now())) { duplicates++; continue }
        if (!this.options.matches(a)) { blocked++; this.deps.extras.record(a.kind, 'Suppressed by notification settings', a.camera); continue }
        if (this.crossDuplicate(a, false)) { duplicates++; continue }
        const camKey = alertCameraKey(a)
        const localAt = camKey ? this.recentLocalAlerts.get(camKey) : undefined
        if (a.kind !== 'Doorbell pressed' && localAt !== undefined && Date.now() - localAt <= 60000) {
          duplicates++
          this.deps.extras.record(a.kind, 'Suppressed (already alerted by Local AI)', a.camera)
          continue
        }
        eligible++
        if (!newest) newest = a
        else if (AlertLogic.prefer(a.kind, a.arm, a.time, newest.kind, newest.arm, newest.time)) { this.deps.extras.record(newest.kind, 'Grouped under higher-priority or newer event', newest.camera); newest = a }
        else this.deps.extras.record(a.kind, 'Grouped under higher-priority or newer event', a.camera)
      }
      this.d.setMany({ eligible, filterReport: `Recent matched: ${events.length} · duplicates: ${duplicates} · before start: ${beforeStart} · blocked by settings: ${blocked} · other eligible events grouped: ${Math.max(0, eligible - 1)}` })
      if (newest) this.deliverReal(newest, requestedAt, receivedAt, requestMs, previousSuccess, pushHint ? 'Push-triggered history' : 'History')
    } catch (e) {
      this.d.setMany({ pollState: AlertLogic.rateLimited(e) ? 'Provider rate limit; retry with backoff' : 'History request failed; retry with backoff', eligible: 0 })
      this.backoff()
      if (!this.deps.vault.appLock.exists()) this.stop()
    }
  }

  private backoff(): void {
    this.failedPolls = Math.min(5, this.failedPolls + 1)
    const delay = AlertLogic.backoffMs(this.failedPolls)
    this.nextPollAllowed = performance.now() + delay
    this.diag('retryDelay', `Backing off ${delay / 1000} seconds`)
  }

  // ---- Local motion (runs for any camera with capabilities.localAiSupported) ----
  private motionBlock(): string {
    const testing = this.deps.access.motionTestActive()
    if (!this.running) return 'Notifications disabled'
    if (!testing && !this.options.enabled()) return 'Notifications disabled'
    if (!testing && !this.options.localDetectionEnabled()) return 'Local detection disabled'
    if (!testing && this.options.localQuietNow()) return 'Local detection pause schedule'
    if (!this.deps.awake()) return 'Computer locked or asleep'
    if (!this.deps.vault.appLock.usable() || !this.deps.sources.hasAnyEnabledSource()) return 'No active camera sources'
    if (!this.deps.access.motionForegroundAllowed()) return 'Camera playback or protected screen open'
    if (!testing && !this.previewAuthorized()) return 'Camera PIN authorization required'
    if (this.options.get('lowMemory', false) && !testing) return 'Low-memory mode enabled'
    if (this.activeAlert && !testing) return 'Another notification is active'
    return ''
  }

  private async checkLocalMotion(): Promise<void> {
    if (!this.running || this.motionBusy || this.handoff.deliveryPending()) return
    this.motionBusy = true
    try {
      const test = this.deps.access.motionTestActive()
      const marker = this.deps.vault.sessionMarker()
      const block = this.motionBlock()
      const active = this.activeAlert
      const awaitingHandoff = !!active && this.handoff.requested(active.key)
      if (!awaitingHandoff && block) {
        if (this.localMonitors.size) {
          for (const m of this.localMonitors.values()) m.pause('Paused · ' + block)
        }
        this.closeSharedAi()
        return
      }
      const inv = await this.deps.sources.previewInventory().catch(() => ({ cameras: [] as Camera[], cached: false }))
      const aiCapableKeys = new Set(inv.cameras.filter(c => c.capabilities.localAiSupported).map(c => c.key))
      let wanted: string[]
      if (test) {
        const picked = this.deps.access.motionTestCamera || this.options.localMotionCamera(marker)
        wanted = picked && (!aiCapableKeys.size || aiCapableKeys.has(picked)) ? [picked] : []
      } else {
        wanted = this.options.effectiveLocalCameras(marker, inv.cameras)
      }
      // Stop monitors for deselected cameras; create monitors for newly selected ones (up to 6).
      for (const [k, m] of [...this.localMonitors]) {
        if (!wanted.includes(k)) { m.close(wanted.length > 0); this.localMonitors.delete(k) }
      }

      // Deferred local clip handoff must run while the active alert popup is open
      // (when block === 'Another notification is active'), before general blocking pauses monitors.
      if (active && this.handoff.requested(active.key)) {
        const key = wanted.find(k => active.key.startsWith(k + ':local-motion:'))
        const monitor = key ? this.localMonitors.get(key) : undefined
        // Pause all other monitors while the popup is active.
        for (const [k, m] of this.localMonitors) if (k !== key) m.pause('Paused · Another notification is active')
        if (!monitor || !this.handoff.canPoll(active.key)) return
        if (!monitor.awaitingLiveClip(block, active, marker)) {
          if (this.handoff.markResult(active.key)) this.failDeferredLocalClip(active.key, 'Recording request unavailable · Snapshot shown')
          monitor.pause('Paused · Local preview no longer eligible')
          return
        }
        const ready = monitor.pollLiveClip()
        if (ready) { if (this.handoff.markResult(active.key)) this.applyDeferredLocalClip(ready); else ready.close() }
        return
      }

      if (!wanted.length || block) {
        for (const m of this.localMonitors.values()) m.pause(block ? 'Paused · ' + block : 'Off · No camera selected')
        this.closeSharedAi()
        return
      }
      for (const k of wanted) if (!this.localMonitors.has(k)) this.localMonitors.set(k, this.makeMonitor())

      const arms = marker === this.localArmsSession ? this.localArms : new Map<string, string>()
      // Tick monitors concurrently so one slow/connecting camera does not starve the others.
      const results = await Promise.allSettled(wanted.map(async key => {
        const monitor = this.localMonitors.get(key)
        if (!monitor) return null
        const event = await monitor.tick(block, test, arms, this.localArmsAt, key)
        const captured = monitor.takeEventPreview()
        return { key, event, captured }
      }))
      const live = this.d.str('liveEngine54', '').startsWith('Live')
      const candidates: Array<{ key: string; event: Alert; captured: LocalEventPreview | null }> = []
      for (const res of results) {
        if (res.status !== 'fulfilled' || !res.value) continue
        const { key, event, captured } = res.value
        if (!event) { captured?.close(); continue }
        if (!this.deps.access.motionTestActive() && this.motionBlock() === '' && marker === this.deps.vault.sessionMarker() && this.options.localMotionMatches(event, marker)) {
          candidates.push({ key, event, captured })
        } else {
          captured?.close()
          this.diag('motionDecision', 'Alert suppressed: settings or authorization changed')
        }
      }
      // Pick the highest-priority detection for the single popup slot, while archiving & sending webhooks for all valid detections.
      let primaryIdx = -1
      for (let i = 0; i < candidates.length; i++) {
        if (primaryIdx < 0 || AlertLogic.prefer(candidates[i].event.kind, candidates[i].event.arm, candidates[i].event.time, candidates[primaryIdx].event.kind, candidates[primaryIdx].event.arm, candidates[primaryIdx].event.time)) {
          primaryIdx = i
        }
      }
      const now = Date.now()
      for (let i = 0; i < candidates.length; i++) {
        const { key, event, captured } = candidates[i]
        const allowPopup = this.options.popupAllowedFor(event)
        if (allowPopup) {
          this.recentLocalAlerts.set(key, now)
          for (const [k, at] of this.recentLocalAlerts) if (now - at > 120000) this.recentLocalAlerts.delete(k)
        }
        let savedId: string | undefined
        const clipBeforeDeliver = captured?.clip ?? null
        if (this.options.saveLocalEvents()) {
          const peakConf = captured?.boxes.reduce((m, b) => Math.max(m, b.confidence), 0) ?? 0
          const cam = inv.cameras.find(c => c.key === key)
          savedId = this.deps.localEvents.record({
            time: event.time, camera: event.camera, cameraKey: key,
            sourceName: cam?.sourceName, providerId: cam?.providerId,
            kind: event.kind,
            confidence: peakConf, arm: event.arm,
            pixels: captured?.pixels ?? null, width: FRAME_WIDTH, height: FRAME_HEIGHT,
            boxes: captured?.boxes ?? [], capMb: this.options.localEventsCapMb()
          })
          this.savedLocalEventIds.set(event.key, savedId)
          if (this.savedLocalEventIds.size > 16) this.savedLocalEventIds.delete(this.savedLocalEventIds.keys().next().value!)
        }

        if (i !== primaryIdx || !allowPopup) {
          // Secondary simultaneous detection or silent archive (popupSource = 'camera'): still archive clip & fire webhook without popping up.
          if (savedId && clipBeforeDeliver && this.options.saveLocalEvents()) {
            this.archiveClip(savedId, captured!.detachClip()!, true)
          }
          if (!allowPopup) this.deps.extras.record(event.kind, 'Saved to Activity (popups set to camera events only)', event.camera)
          const hook = this.options.webhookConfig()
          if (hook.enabled && hook.url.trim()) {
            const snap = savedId && hook.includeSnapshot ? this.deps.localEvents.snapshotDataUrl(savedId) : null
            const peakConf = captured?.boxes.reduce((m, b) => Math.max(m, b.confidence), 0) ?? 0
            void sendWebhook(hook, {
              kind: event.kind, camera: event.camera, cameraKey: key, arm: event.arm, time: event.time,
              source: live ? 'ArgusView live detection' : 'ArgusView buffered detection', confidence: peakConf, snapshotDataUrl: snap
            }).then(res => this.diag('webhookStatus', res.ok ? `OK (${res.status}) · ${EventTimestamp.display(Date.now())}` : `Failed: ${res.detail}`))
          }
          captured?.close()
          continue
        }

        if (!this.handoff.beginDelivery(event.key)) { captured?.close(); continue }
        this.pendingLocal = captured
        try {
          this.deliverReal(event, now, now, 0, 0, live ? 'ArgusView live detection' : 'ArgusView buffered detection')
          if (savedId && clipBeforeDeliver && this.options.saveLocalEvents()) {
            if (captured?.clip === clipBeforeDeliver) {
              this.archiveClip(savedId, captured.detachClip()!, true)
            } else if (this.popupClip === clipBeforeDeliver) {
              this.archiveClip(savedId, clipBeforeDeliver, false)
            }
          }
        } finally {
          this.pendingLocal = null
          captured?.close()
          this.handoff.finishDelivery(event.key)
        }
      }
    } catch (e) {
      const active = this.activeAlert
      if (active && this.handoff.markResult(active.key)) this.failDeferredLocalClip(active.key, 'Recording preparation failed · Snapshot shown')
      for (const m of this.localMonitors.values()) m.pause(`Motion analysis failed (${(e as Error)?.name ?? 'Error'})`)
    } finally {
      this.motionBusy = false
    }
  }

  // ---- Delivery ----
  private deliverReal(event: Alert, requestedAt: number, receivedAt: number, requestMs: number, previousSuccess: number, source: string): void {
    const local = AlertPreferences.isLocalMotion(event)
    if (!this.running || !this.deps.awake() || !this.options.enabled() || !this.options.matches(event) || !this.deps.vault.appLock.exists()
      || (local && !this.options.localMotionMatches(event, this.deps.vault.sessionMarker()))) {
      this.diag('delivery', 'Event suppressed before popup: service, screen, preferences or session changed')
      return
    }
    if (!this.options.popupAllowedFor(event)) {
      this.diag('delivery', local ? 'Smart detection saved silently (popups set to camera events only)' : 'Camera event kept in Activity (popups set to Smart detection only)')
      this.deps.extras.record(event.kind, local ? 'Saved to Activity (popups set to camera events only)' : 'Kept in Activity (popups set to Smart detection only)', event.camera)
      const hook = this.options.webhookConfig()
      if (hook.enabled && hook.url.trim()) {
        const eventCamKey = alertCameraKey(event)
        void sendWebhook(hook, {
          kind: event.kind, camera: event.camera, cameraKey: eventCamKey, arm: event.arm, time: event.time, source, confidence: 0, snapshotDataUrl: null
        }).then(res => this.diag('webhookStatus', res.ok ? `OK (${res.status}) · ${EventTimestamp.display(Date.now())}` : `Failed: ${res.detail}`))
      }
      return
    }
    if (this.deps.access.visible() && !this.deps.access.foregroundAlertAllowed()) {
      this.diag('delivery', 'In-app alert withheld on locked or inactive screen')
      this.deps.extras.record(event.kind, 'Withheld on locked screen', event.camera)
      return
    }
    const now = performance.now()
    const panelId = AlertLogic.panel(event.key) || null
    if (!this.alertWindow.allows(event.kind, event.arm, panelId, now)) {
      this.diag('priorityDecision', `Suppressed equal/lower-priority ${event.kind} (${event.arm}) · ${Math.ceil(this.alertWindow.remaining(now) / 1000)}s remaining`)
      this.deps.extras.record(event.kind, 'Suppressed during active priority window', event.camera)
      if (local) this.diag('motionDecision', 'Suppressed by active notification priority')
      return
    }
    const replacing = this.activeAlert !== null
    const eventCamKey = alertCameraKey(event)
    this.deps.notifyDashboard?.({ camera: event.camera, cameraKey: eventCamKey, kind: event.kind, time: event.time })
    const hook = this.options.webhookConfig()
    if (hook.enabled && hook.url.trim()) {
      const savedId = local ? this.savedLocalEventIds.get(event.key) : undefined
      const snap = savedId && hook.includeSnapshot ? this.deps.localEvents.snapshotDataUrl(savedId) : null
      const peakConf = local ? (this.pendingLocal?.boxes.reduce((m, b) => Math.max(m, b.confidence), 0) ?? 0) : 0
      void sendWebhook(hook, {
        kind: event.kind, camera: event.camera, cameraKey: eventCamKey, arm: event.arm, time: event.time, source, confidence: peakConf, snapshotDataUrl: snap
      }).then(res => this.diag('webhookStatus', res.ok ? `OK (${res.status}) · ${EventTimestamp.display(Date.now())}` : `Failed: ${res.detail}`))
    }
    if (this.showEvent(event)) {
      if (local) {
        const prefix = event.kind === 'Motion detected' ? 'basic51' : 'ai51'
        this.d.setMany({ motionDelivered: this.d.num('motionDelivered', 0) + 1, [prefix + 'Delivered']: this.d.num(prefix + 'Delivered', 0) + 1, [prefix + 'Decision']: 'Notification submitted', motionDecision: 'Notification submitted' })
      }
      this.deps.extras.record(event.kind, replacing ? 'Replaced previous alert' : 'Displayed or submitted', event.camera)
      this.alertWindow.delivered(event.kind, event.arm, panelId, now, this.options.durationMs())
      this.diag('priorityDecision', `${replacing ? 'Replaced active popup with ' : 'Displayed '}${event.kind} (${event.arm}, priority ${AlertLogic.priority(event.kind, event.arm)}/4)`)
      const deliveryTime = Date.now()
      if (source === 'ArgusView live detection') this.diag('liveSampleToPopup54', Math.max(0, deliveryTime - event.time))
      this.d.setMany({
        eventSource: source,
        eventLatency: `${EventTimestamp.display(event.time)} → ${EventTimestamp.display(deliveryTime)} · ${Math.max(0, Math.floor((deliveryTime - event.time) / 1000))} seconds from event timestamp to notification submission`,
        eventTiming: `Event: ${EventTimestamp.display(event.time)}\nPrevious successful history poll: ${EventTimestamp.display(previousSuccess)}\nEvent source: ${source}\nDetecting/validating request began: ${EventTimestamp.display(requestedAt)}\nEvent validated or history received: ${EventTimestamp.display(receivedAt)} · ${requestMs} ms request\nEvent age on receipt: ${Math.max(0, Math.floor((receivedAt - event.time) / 1000))} seconds\nReceipt to popup submission: ${Math.max(0, deliveryTime - receivedAt)} ms`,
        autoViewState: 'Manual viewing only; camera opens when View live is selected'
      })
    } else {
      this.deps.extras.record(event.kind, 'No notification surface available')
      if (local) this.diag('motionDecision', 'No notification surface available')
    }
  }

  private title(a: Alert): string { return AlertPreferences.isLocalMotion(a) ? (LOCAL_KINDS[a.kind] ?? a.kind) : a.kind }

  /** Resolves the exact namespaced cameraKey for an alert, falling back to its camera name when unavailable. */
  private alertCameraTarget(a: Alert): string {
    if (a.key.startsWith('test:')) return a.key.slice(5) || a.camera
    if (AlertPreferences.isLocalMotion(a)) return a.key.split(':local-motion:')[0] || a.camera
    return a.cameraKey ?? a.history?.cameraKey ?? a.camera
  }

  previewAuthorized(): boolean {
    if (!this.deps.awake() || !this.deps.vault.appLock.exists()) return false
    const grant = this.deps.vault.rememberedUntil(this.deps.security.str('mode', 'balanced'), this.deps.security.num('hours', 168))
    return grant > Date.now()
  }

  private localImageAllowed(event: Alert, marker: string): boolean {
    return this.running && this.previewAuthorized() && !this.options.get('lowMemory', false) && marker !== ''
      && marker === this.deps.vault.sessionMarker() && this.options.localMotionMatches(event, marker) && this.options.localPreviewMode() !== 'Text only'
  }

  private showEvent(a: Alert): boolean {
    const test = a.key === 'test' || a.key.startsWith('test:')
    this.d.setMany({ popupFocus: 'Not yet attached', previewLookup: 'Not yet attempted' })
    if (!test) this.d.setMany({ previewState: 'No preview started yet', previewSource: this.options.previewMode() })
    const duration = this.options.durationFor(test) * 1000
    this.closePopup('Replaced by a new popup')
    const visible = this.deps.access.visible()
    const interactive = !this.options.get('passivePopup', false) || (test && visible)
    let overlayShown = false
    if (test || this.options.get('overlay', false)) {
      const payload = this.buildPayload(a, duration, interactive)
      overlayShown = this.deps.popups.show(payload, { position: this.options.position(), size: this.options.size(), display: this.options.display(), interactive })
      if (overlayShown) {
        this.activePayload = payload; this.activeOverlay = true
        if (this.popupClipToken) this.deps.media.setDirOwner(this.popupClipToken, this.deps.popups.webContentsId)
        // Start connecting FFmpeg immediately while the popup window boots its renderer.
        if (payload.previewAllowed && (test || payload.previewMode === AlertLogic.LIVE)) void this.prewarmPopupLive(a)
      } else {
        if (this.localTimeout) { clearTimeout(this.localTimeout); this.localTimeout = null }
        if (this.handoff.requested(a.key)) this.handoff.cancelRequest()
        if (this.popupClipToken) { this.deps.media.unregisterDir(this.popupClipToken); this.popupClipToken = null }
        if (this.popupClip) { this.deleteClipWhenIdle(this.popupClip); this.popupClip = null }
      }
    }
    // Even when using Windows Notifications (overlay off) or Snapshot/Text popups, request deferred
    // local clip handoff if event archiving is enabled so the MP4 clip is still saved to Local Events.
    if (!overlayShown && this.pendingLocal?.deferredClip && this.options.saveLocalEvents()) {
      if (this.handoff.request(a.key)) {
        if (this.localTimeout) clearTimeout(this.localTimeout)
        this.localTimeout = setTimeout(() => this.failDeferredLocalClip(a.key, 'Recording preparation timed out'), 10000)
      }
    }
    let posted = false, toast = false, error = ''
    if (!overlayShown) {
      try {
        if (Notification.isSupported()) {
          const n = new Notification({ title: 'ArgusView: ' + this.title(a), body: `${a.camera} · ${a.arm}`, silent: !this.options.get('chime', false), icon: this.deps.icon, timeoutType: 'never' })
          n.on('click', () => { this.dismissPopup('View live from system notification'); this.deps.openCamera(this.alertCameraTarget(a), duration) })
          n.on('close', () => { if (this.notification === n && this.activeAlert === a) this.dismissPopup('System notification dismiss') })
          n.show()
          this.notification = n
          posted = true
        }
      } catch (e) { error = ' · ' + ((e as Error)?.name ?? 'Error') }
      if (!posted && visible && !test) toast = this.deps.foregroundToast('ArgusView: ' + a.kind)
    }
    const delivered = overlayShown || posted || toast
    if (delivered) {
      this.activeAlert = a
      this.popupShownAt = performance.now()
      this.previewSession = this.deps.vault.sessionMarker()
      this.previewModeAtShow = this.options.previewMode()
      this.diag('popupOpened', `${EventTimestamp.display(Date.now())} · ${this.options.durationFor(test)} seconds · ${overlayShown ? 'overlay' : posted ? 'system notification' : 'toast'}`)
      this.expiry = setTimeout(() => {
        if (this.activeAlert && !this.activeAlert.key.startsWith('test')) this.deps.extras.record(this.activeAlert.kind, 'Timed out', this.activeAlert.camera)
        this.alertWindow.clear()
        this.closePopup('Configured timeout elapsed')
      }, duration)
      if (overlayShown) this.startGuard(a)
    }
    if (!test) this.diag('delivery', overlayShown ? 'Overlay submitted' : posted ? 'System notification submitted' : toast ? 'In-app toast submitted' : 'No popup submitted; check Windows notification settings')
    if (test) this.diag('test', `${overlayShown ? 'Popup window shown' : 'Popup window failed'} · ${overlayShown ? 'No duplicate system alert' : posted ? 'System notification submitted' : 'System notification not submitted'}${error} · Timeout ${this.options.durationFor(test)} seconds.`)
    return delivered
  }

  private buildPayload(a: Alert, durationMs: number, interactive: boolean): PopupPayload {
    const visible = this.deps.access.visible()
    const local = AlertPreferences.isLocalMotion(a)
    let localPreview: PopupPayload['local'] = null
    const captured = this.pendingLocal
    const wantRecordedPopup = this.options.localPreviewMode() === 'Recorded video'
    const wantArchiveClip = this.options.saveLocalEvents()
    if (local && captured && captured.key === a.key && this.localImageAllowed(a, captured.session)) {
      const deferred = captured.deferredClip || captured.status.startsWith('Preparing recent recording')
      let clipUrl: string | null = null
      if (wantRecordedPopup && captured.clip) clipUrl = this.adoptLocalClip(captured.detachClip())
      localPreview = { pixels: captured.pixels, width: FRAME_WIDTH, height: FRAME_HEIGHT, boxes: captured.boxes, status: captured.status, clipUrl, deferred: deferred && wantRecordedPopup }
      this.diag('previewSource', 'Local detection frame')
      if (deferred && (wantRecordedPopup || wantArchiveClip)) {
        if (!this.handoff.request(a.key)) {
          localPreview.deferred = false
          if (wantRecordedPopup) localPreview.status = 'Recording handoff unavailable · Snapshot shown'
          this.diag('liveClipStage55', 'Popup handoff unavailable')
        } else {
          this.diag('liveClipStage55', 'Popup accepted recording request')
          this.localTimeout = setTimeout(() => this.failDeferredLocalClip(a.key, 'Recording preparation timed out · Snapshot shown'), 10000)
        }
      }
      this.d.setMany({ localPreview53Status: localPreview.status, previewState: localPreview.status })
    } else if (local && captured && captured.key === a.key && wantArchiveClip && (captured.deferredClip || captured.status.startsWith('Preparing recent recording'))) {
      if (this.handoff.request(a.key)) {
        this.localTimeout = setTimeout(() => this.failDeferredLocalClip(a.key, 'Recording preparation timed out'), 10000)
      }
    }
    const test = a.key === 'test' || a.key.startsWith('test:')
    const localLive = local && !!localPreview && this.options.localPreviewMode() === 'Snapshot + Live video'
    const allowPreview = ((!local && this.options.previewEnabled()) || localLive)
      && (this.previewAuthorized() || (test && this.deps.access.canView()))
      && (!visible || test || localLive)
      && !this.options.get('lowMemory', false)
    return {
      key: a.key, camera: a.camera, kind: a.kind, title: this.title(a), arm: a.arm, time: a.time, test, interactive, durationMs,
      chime: this.options.get('chime', false),
      speakAlert: this.options.speakAlerts(),
      fastPreviewBuffer: this.options.fastPreviewBuffer(),
      previewMode: test || localLive ? AlertLogic.LIVE : this.options.previewMode(),
      previewAllowed: allowPreview,
      local: localPreview, hasHistory: a.history !== null
    }
  }

  private adoptLocalClip(file: string | null): string | null {
    if (!file) return null
    if (this.popupClip) this.deleteClipWhenIdle(this.popupClip)
    if (this.popupClipToken) this.deps.media.unregisterDir(this.popupClipToken)
    this.popupClip = file
    const dir = file.substring(0, file.lastIndexOf(file.includes('\\') ? '\\' : '/'))
    this.popupClipToken = this.deps.media.registerDir(dir, name => name === 'event.m3u8' || name === 'init.mp4' || /^segment-[0-9]{1,12}\.m4s$/.test(name), this.deps.popups.webContentsId)
    return this.deps.media.dirUrl(this.popupClipToken, 'event.m3u8')
  }

  private failDeferredLocalClip(key: string, reason: string): void {
    const event = this.activeAlert
    if (!event || event.key !== key || !this.handoff.complete(key)) return
    if (this.localTimeout) { clearTimeout(this.localTimeout); this.localTimeout = null }
    if (this.options.localPreviewMode() !== 'Recorded video') return
    if (!this.localImageAllowed(event, this.deps.vault.sessionMarker())) { this.deps.popups.send('popup:stop-preview', 'Preview hidden for privacy or performance'); return }
    this.d.setMany({ localPreview53Status: reason, previewState: reason, liveClipStage55: reason })
    this.deps.popups.send('popup:local-clip', { url: null, status: reason })
  }

  private applyDeferredLocalClip(ready: LocalEventPreview): void {
    try {
      const event = this.activeAlert
      if (!event || event.key !== ready.key || !this.handoff.requested(ready.key)) return
      if (!this.handoff.complete(ready.key)) return
      if (this.localTimeout) { clearTimeout(this.localTimeout); this.localTimeout = null }
      const savedId = this.savedLocalEventIds.get(ready.key)
      const wantRecordedPopup = this.activeOverlay && this.options.localPreviewMode() === 'Recorded video'
      const clipFile = ready.clip
      const popupCanShow = wantRecordedPopup && this.localImageAllowed(event, ready.session)
      if (!popupCanShow) {
        if (savedId && clipFile && this.options.saveLocalEvents()) {
          this.archiveClip(savedId, ready.detachClip()!, true)
        }
        if (wantRecordedPopup) this.deps.popups.send('popup:stop-preview', 'Preview hidden for privacy or performance')
        return
      }
      this.d.setMany({ localPreview53Status: ready.status, previewState: ready.status })
      const detached = ready.detachClip()
      const url = detached ? this.adoptLocalClip(detached) : null
      if (savedId && detached && this.options.saveLocalEvents()) {
        this.archiveClip(savedId, detached, false)
      }
      this.deps.popups.send('popup:local-clip', { url, status: ready.status })
    } finally {
      ready.close()
    }
  }

  /** Stops imagery when privacy or performance conditions change while a popup is open. */
  private startGuard(a: Alert): void {
    if (this.guardTimer) clearInterval(this.guardTimer)
    const test = a.key === 'test' || a.key.startsWith('test:')
    this.guardTimer = setInterval(() => {
      if (this.activeAlert !== a) return
      const local = AlertPreferences.isLocalMotion(a)
      const ok = local ? this.localImageAllowed(a, this.previewSession)
        : (this.previewAuthorized() || (test && this.deps.access.canView()))
          && this.options.previewEnabled()
          && (!this.deps.access.visible() || test)
          && this.previewSession === this.deps.vault.sessionMarker()
          && (test || this.options.previewMode() === this.previewModeAtShow)
      if (!ok) {
        if (this.guardTimer) { clearInterval(this.guardTimer); this.guardTimer = null }
        this.deps.popups.send('popup:stop-preview', 'Preview hidden for privacy or performance')
        this.deps.live.closeOwner(this.deps.popups.webContentsId)
        this.diag('previewState', 'Stopped for privacy or foreground app performance')
      }
    }, 1000)
  }

  private popupAllowed(): boolean {
    const test = this.activeAlert?.key === 'test' || !!this.activeAlert?.key.startsWith('test:')
    const local = AlertPreferences.isLocalMotion(this.activeAlert)
    return this.activeOverlay && !!this.activeAlert && this.activePayload?.previewAllowed === true
      && (this.previewAuthorized() || (test && this.deps.access.canView()))
      && (!this.deps.access.visible() || test || local)
  }

  private matchAlertCamera(cameras: Camera[], a: Alert): { chosen: Camera['streams'][number]; matchedKey: string } | null {
    if (a.key.startsWith('test:')) {
      const explicitKey = a.key.slice(5)
      const exact = cameras.find(c => c.key === explicitKey)
      const chosen = exact ? selectFfmpegStream(exact.streams, false) : null
      return exact && chosen ? { chosen, matchedKey: exact.key } : null
    }
    const directKey = AlertPreferences.isLocalMotion(a) ? a.key.split(':local-motion:')[0] : (a.cameraKey ?? a.history?.cameraKey ?? '')
    if (directKey) {
      const exact = cameras.find(c => c.key === directKey)
      const chosen = exact ? selectFfmpegStream(exact.streams, false) : null
      if (exact && chosen) return { chosen, matchedKey: exact.key }
    }
    let chosen: Camera['streams'][number] | null = null, matchedKey = '', matches = 0
    for (const camera of cameras) {
      if (camera.name.toLowerCase() !== a.camera.toLowerCase()) continue
      if (a.key !== 'test' && AlertLogic.panel(camera.key) !== AlertLogic.panel(a.key)) continue
      matches++
      matchedKey = camera.key
      chosen = selectFfmpegStream(camera.streams, false)
    }
    return matches === 1 && chosen ? { chosen, matchedKey } : null
  }

  /** Early SD stream prewarm triggered by PubNub signals or optional background keep-warm. */
  private async prewarmCameraKey(cameraKey: string, keep: boolean): Promise<void> {
    if (!cameraKey || !this.running || !this.deps.awake() || !this.options.enabled() || !this.options.get('overlay', false)
      || !this.options.previewEnabled() || this.options.get('lowMemory', false) || !this.previewAuthorized()) return
    try {
      const result = await this.deps.sources.previewInventory()
      const camera = result.cameras.find(c => c.key === cameraKey)
      const chosen = camera && camera.capabilities.continuousStream ? selectFfmpegStream(camera.streams, false) : null
      if (!camera || !chosen || !this.running || !this.deps.awake()) return
      const decoded = shouldDecode(chosen)
      const transcode = !decoded && this.deps.transcode()
      this.deps.live.prewarm(chosen, { audio: false, transcode, decode: decoded, lowLatency: true, hardware: !this.options.softwarePreview() }, 0, camera.key, keep)
    } catch { /* speculative prewarm is best-effort */ }
  }

  /** Prewarms the popup's camera stream while the popup window is still loading its UI. */
  private async prewarmPopupLive(a: Alert): Promise<void> {
    try {
      const result = await this.deps.sources.previewInventory()
      const matched = this.matchAlertCamera(result.cameras, a)
      if (!matched || this.activeAlert !== a || !this.activeOverlay) return
      const sender = this.deps.popups.webContentsId
      if (sender <= 0) return
      const decoded = shouldDecode(matched.chosen)
      const transcode = !decoded && this.deps.transcode()
      this.deps.live.prewarm(matched.chosen, { audio: false, transcode, decode: decoded, lowLatency: true, hardware: !this.options.softwarePreview() }, sender, matched.matchedKey)
    } catch { /* normal popupLiveStream will handle fallback/diagnostics */ }
  }

  // ---- Popup IPC (called from the popup renderer) ----
  async popupLiveStream(sender: number): Promise<StreamHandle & { cached: boolean; lookupMs: number }> {
    const a = this.activeAlert
    if (sender !== this.deps.popups.webContentsId || !a || !this.popupAllowed()) throw new SafeError('Preview unavailable')
    const started = performance.now()
    this.diag('previewState', 'Looking up camera connection')
    const result = await this.deps.sources.previewInventory()
    const matched = this.matchAlertCamera(result.cameras, a)
    const lookupMs = Math.round(performance.now() - started)
    this.diag('previewLookup', `${result.cached ? 'Memory cache hit' : 'Camera lookup (cache miss or queued refresh)'} · ${lookupMs} ms`)
    if (!matched || this.activeAlert !== a || !this.popupAllowed()) { this.diag('previewState', 'No unique compatible stream'); throw new SafeError('Preview unavailable') }
    const { chosen, matchedKey } = matched
    // Matches LiveVideo's exact stream key (compatibility decoding instead of slow H.264 re-encode) so warm connections are reused.
    const decoded = shouldDecode(chosen)
    const transcode = !decoded && this.deps.transcode()
    const id = this.deps.live.open(chosen, { audio: false, transcode, decode: decoded, lowLatency: true, hardware: !this.options.softwarePreview() }, sender, matchedKey)
    this.diag('previewState', `Connecting · ${decoded ? 'compatibility decoding' : this.options.softwarePreview() ? 'software decoder' : 'hardware decoder'} · fast start`)
    return { id, url: this.deps.media.liveUrl(id), quality: chosen.label.startsWith('HD') ? 'HD' : 'SD', label: chosen.label, converted: transcode, decoded, cached: result.cached, lookupMs }
  }

  popupStreamFailed(): void { this.deps.sources.invalidateInventory() }

  async popupRecordedLink(sender: number): Promise<{ url: string; token: string }> {
    const a = this.activeAlert
    if (sender !== this.deps.popups.webContentsId || !a?.history || !this.popupAllowed()) throw new SafeError('Preview unavailable')
    const session = this.deps.vault.sessionMarker()
    const allowed = (): boolean => this.activeAlert === a && session === this.deps.vault.sessionMarker() && this.popupAllowed()
    try {
      const url = await Recordings.link(this.deps.sources, () => this.deps.vault.sessionMarker(), a.history, allowed, message => this.deps.popups.send('popup:status', message), () => {})
      if (!allowed()) throw new Error('Playback canceled')
      const token = this.deps.media.registerRemote(url, sender)
      return { url: this.deps.media.remoteUrl(token), token }
    } catch (e) {
      this.diag('previewState', Recordings.safeClipError(e))
      throw new SafeError(Recordings.safeClipError(e))
    }
  }

  remoteStatus(token: string): { status: number; blocked: boolean } { return this.deps.media.remoteStatus(token) }

  async popupSnapshot(sender: number): Promise<{ image: string | null; allowed: boolean }> {
    const a = this.activeAlert
    if (sender !== this.deps.popups.webContentsId || !a?.history || !this.popupAllowed()) return { image: null, allowed: false }
    const session = this.deps.vault.sessionMarker()
    const active = (): boolean => this.activeAlert === a && session === this.deps.vault.sessionMarker() && this.popupAllowed()
    const began = performance.now()
    let image: string | null = null
    try {
      if (active()) image = await this.deps.sources.fetchEventThumbnail(a.history)
    } catch { /* snapshot is optional */ }
    if (image) this.d.setMany({ previewSource: 'Event snapshot', previewState: `Snapshot loaded · ${Math.round(performance.now() - began)} ms` })
    const allowed = active()
    return { image: allowed ? image : null, allowed }
  }

  popupDiagnostic(sender: number, key: string, value: string | number): void {
    if (sender !== this.deps.popups.webContentsId) return
    const allowed = ['previewState', 'previewSource', 'livePlaybackStage55', 'liveClipFirstFrame55', 'localPreview53Status', 'popupFocus']
    if (allowed.includes(key) && (typeof value === 'string' ? value.length <= 200 : Number.isFinite(value))) this.diag(key, value)
  }

  popupAction(sender: number, action: 'dismiss' | 'view' | 'escape' | 'mask' | 'snooze30'): void {
    if (sender !== this.deps.popups.webContentsId) return
    const a = this.activeAlert
    if (action === 'snooze30' && a && !a.key.startsWith('test')) {
      const camKey = alertCameraKey(a)
      if (camKey) {
        this.options.setCameraSnoozeUntil(camKey, Date.now() + 30 * 60000)
        this.deps.foregroundToast(`Snoozed ${a.camera} alerts for 30 minutes.`)
        this.dismissPopup(`Snoozed ${a.camera} for 30 minutes`)
        return
      }
      this.dismissPopup('Dismiss button')
      return
    }
    if (action === 'mask' && a && AlertPreferences.isLocalMotion(a)) {
      const camKey = a.key.split(':local-motion:')[0]
      const local = this.activePayload?.local
      const top = local?.boxes.slice().sort((x, y) => y.confidence - x.confidence)[0]
      if (camKey && local && top && local.width > 0 && local.height > 0) {
        const res = addMaskedBox(this.options.cameraZone(camKey), {
          left: top.left / local.width,
          top: top.top / local.height,
          right: top.right / local.width,
          bottom: top.bottom / local.height
        })
        if (res.added) {
          this.options.setText('aiZone:' + camKey, res.serialized)
          this.deps.foregroundToast(`Masked false detection spot on ${a.camera}.`)
          this.dismissPopup('Masked false detection spot')
          return
        }
        this.deps.foregroundToast(res.reason ?? 'Could not mask this spot.')
        this.dismissPopup(res.reason ?? 'Mask skipped')
        return
      }
      this.dismissPopup('Dismiss button')
      return
    }
    if (action === 'view' && a) {
      this.dismissPopup('View live button')
      this.deps.openCamera(this.alertCameraTarget(a), 30000)
    } else this.dismissPopup(action === 'escape' ? 'Keyboard Escape' : 'Dismiss button')
  }

  dismissPopup(reason = 'System notification dismiss'): void {
    if (this.pendingTest) { clearTimeout(this.pendingTest); this.pendingTest = null }
    if (this.activeAlert && !this.activeAlert.key.startsWith('test')) this.deps.extras.record(this.activeAlert.kind, reason, this.activeAlert.camera)
    this.alertWindow.clear()
    this.closePopup(reason)
  }

  private closePopup(reason: string): void {
    if (this.activeAlert) this.diag('popupClosed', `${reason} · after ${Math.max(0, Math.floor((performance.now() - this.popupShownAt) / 1000))} seconds · ${EventTimestamp.display(Date.now())}`)
    if (this.expiry) { clearTimeout(this.expiry); this.expiry = null }
    if (this.guardTimer) { clearInterval(this.guardTimer); this.guardTimer = null }
    if (this.localTimeout) { clearTimeout(this.localTimeout); this.localTimeout = null }
    this.handoff.cancelRequest()
    this.deps.popups.close()
    if (this.popupClipToken) { this.deps.media.unregisterDir(this.popupClipToken); this.popupClipToken = null }
    if (this.popupClip) { this.deleteClipWhenIdle(this.popupClip); this.popupClip = null }
    const n = this.notification
    this.notification = null
    if (n) try { n.close() } catch { /* already closed */ }
    this.activeAlert = null
    this.activePayload = null
    this.activeOverlay = false
  }
}
