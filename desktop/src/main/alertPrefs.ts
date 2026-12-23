// Ports of AlertPreferences and AlertExtras (persistent dedup + local decision history).
import * as AlertLogic from './core/alertLogic'
import * as EventTimestamp from './core/eventTimestamp'
import type { Alert } from './core/provider'
import * as SecurityPolicy from './core/securityPolicy'
import type { Store } from './store'
import type { WebhookSecretVault } from './vault'

const minuteOfDay = (): number => { const d = new Date(); return d.getHours() * 60 + d.getMinutes() }

export class AlertPreferences {
  constructor(readonly prefs: Store, private readonly webhookVault?: WebhookSecretVault) {
    if (!prefs.bool('manualPopupMigration23', false)) prefs.setMany({ manualPopupMigration23: true, autoView: false, passivePopup: false })
    // Migrate legacy plaintext webhookUrl/webhookSecret out of security_alert_options.json into DPAPI-encrypted storage.
    if (webhookVault) {
      const legacyUrl = prefs.str('webhookUrl', '')
      const legacySecret = prefs.str('webhookSecret', '')
      if (legacyUrl || legacySecret || prefs.has('webhookUrl') || prefs.has('webhookSecret')) {
        const cur = webhookVault.get()
        webhookVault.set({
          url: cur.url || legacyUrl,
          secret: cur.secret || legacySecret
        })
        prefs.remove('webhookUrl')
        prefs.remove('webhookSecret')
        prefs.commit()
      }
    }
  }
  get(key: string, fallback: boolean): boolean { return this.prefs.bool(key, fallback) }
  text(key: string, fallback: string): string { return this.prefs.str(key, fallback) }
  put(key: string, value: boolean): void {
    const values: Record<string, boolean | string> = { [key]: value }
    if (['doorbell', 'linger', 'person', 'motion'].includes(key)) values.profile = 'Custom'
    this.prefs.setMany(values)
  }
  enabled(): boolean { return this.get('enabled', false) }
  durationSeconds(): number { return AlertLogic.durationSeconds(this.prefs.num('popupDuration', AlertLogic.DEFAULT_SECONDS)) }
  durationMs(): number { return this.durationSeconds() * 1000 }
  testDurationSeconds(): number { const n = Number.parseInt(this.prefs.str('testDuration', '60'), 10); return Number.isNaN(n) ? 60 : AlertLogic.durationSeconds(n) }
  durationFor(test: boolean): number { return test ? this.testDurationSeconds() : this.durationSeconds() }
  setDurationSeconds(value: number): void { this.prefs.set('popupDuration', AlertLogic.durationSeconds(value)) }
  softwarePreview(): boolean { return this.get('softwarePreview', false) }
  fastPreviewBuffer(): boolean { return this.get('fastPreviewBuffer', false) }
  realtime(): boolean { return this.get('realtime', false) }
  pollSeconds(): number { return AlertLogic.pollSeconds(this.prefs.str('pollSeconds', '')) }
  previewMode(): string { return AlertLogic.previewMode(this.prefs.str('previewMode', '') || null, this.get('livePreview', false)) }
  previewEnabled(): boolean { return AlertLogic.hasVideo(this.previewMode()) }
  preferRecording(): boolean { return AlertLogic.prefersRecording(this.previewMode()) }
  setPreviewMode(value: string): void {
    const mode = AlertLogic.previewMode(value, this.get('livePreview', false))
    this.prefs.setMany({ previewMode: mode, livePreview: AlertLogic.hasVideo(mode) })
  }
  position(): string { return this.prefs.str('popupPosition', 'Top right') }
  size(): string { return this.prefs.str('popupSize', 'Medium') }
  display(): string { return this.prefs.str('popupDisplay', 'Primary display') }
  popupSource(): 'both' | 'camera' | 'ai' {
    const v = this.prefs.str('popupSource', 'both')
    return v === 'camera' || v === 'ai' ? v : 'both'
  }
  /** Whether an alert may open a popup / system notification under the user's popupSource setting. */
  popupAllowedFor(event: Alert): boolean {
    const src = this.popupSource()
    if (src === 'both') return true
    const local = AlertPreferences.isLocalMotion(event)
    if (src === 'ai') return local || event.kind === 'Doorbell pressed'
    return !local
  }
  profile(): string { return this.prefs.str('profile', 'Custom') }
  quietStart(): number { return this.prefs.num('quietStart', 22 * 60) }
  quietEnd(): number { return this.prefs.num('quietEnd', 7 * 60) }
  setText(key: string, value: string): void { this.prefs.set(key, value) }
  setMinute(key: string, minute: number): void { this.prefs.set(key, minute) }
  applyProfile(name: string): void {
    const casual = name === 'Casual', security = name === 'Security'
    this.prefs.setMany({ profile: name, doorbell: true, linger: !casual, person: !casual, motion: security })
  }
  cameraEnabled(panelId: string, name: string, stableKey?: string): boolean {
    if (stableKey) {
      const byId = AlertLogic.stableCameraAlertKey(stableKey)
      if (this.prefs.has(byId)) return this.get(byId, true)
    }
    return this.get(AlertLogic.cameraKey(panelId, name), true)
  }
  setCameraEnabled(stableKey: string, panelId: string, name: string, enabled: boolean): void {
    this.prefs.setMany({
      [AlertLogic.stableCameraAlertKey(stableKey)]: enabled,
      [AlertLogic.cameraKey(panelId, name)]: enabled
    })
  }
  quietNow(): boolean { return this.get('quietEnabled', false) && AlertLogic.quiet(minuteOfDay(), this.quietStart(), this.quietEnd()) }
  snoozeUntil(): number { const u = this.prefs.num('snoozeUntil', 0); return u > Date.now() ? u : 0 }
  snoozedNow(): boolean { return this.snoozeUntil() > Date.now() }
  setSnoozeUntil(until: number): void { this.prefs.set('snoozeUntil', until > Date.now() ? until : 0) }
  cameraSnoozeUntil(cameraKey: string): number {
    if (!cameraKey) return 0
    const u = this.prefs.num('snoozeCam:' + cameraKey, 0)
    return u > Date.now() ? u : 0
  }
  cameraSnoozedNow(cameraKey: string): boolean { return this.cameraSnoozeUntil(cameraKey) > Date.now() }
  setCameraSnoozeUntil(cameraKey: string, until: number): void {
    if (!cameraKey) return
    this.prefs.set('snoozeCam:' + cameraKey, until > Date.now() ? until : 0)
  }
  speakAlerts(): boolean { return this.get('speakAlerts', false) }
  globalHotkeys(): boolean { return this.get('globalHotkeys', false) }
  aiModelMode(): 'Auto' | 'Accurate' | 'Fast' {
    const v = this.prefs.str('aiModelMode', 'Auto')
    return v === 'Accurate' || v === 'Fast' ? v : 'Auto'
  }
  aiGpuMode(): 'Auto' | 'On' | 'Off' {
    if (this.prefs.has('aiGpuMode')) {
      const v = this.prefs.str('aiGpuMode', 'Auto')
      return v === 'On' || v === 'Off' ? v : 'Auto'
    }
    return this.get('aiGpu', false) ? 'On' : 'Auto'
  }
  aiGpu(): boolean { return this.aiGpuMode() === 'On' }
  localClipSeconds(): 10 | 20 | 30 {
    const n = this.prefs.num('localClipSeconds', 10)
    return n === 20 || n === 30 ? n : 10
  }
  saveLocalEvents(): boolean { return this.get('saveLocalEvents', true) }
  localEventsCapMb(): number { const n = this.prefs.num('localEventsCapMb', 500); return [250, 500, 1000, 2000].includes(n) ? n : 500 }
  localDetectionEnabled(): boolean { return this.get('localDetectionEnabled', true) }
  localQuietStart(): number { return this.prefs.num('localQuietStart', 22 * 60) }
  localQuietEnd(): number { return this.prefs.num('localQuietEnd', 7 * 60) }
  localQuietNow(): boolean { return this.get('localQuietEnabled', false) && AlertLogic.quiet(minuteOfDay(), this.localQuietStart(), this.localQuietEnd()) }
  liveDetectionEngine(): boolean { return this.prefs.str('detectionEngine', 'Live') === 'Live' }
  localPreviewMode(): string {
    const mode = this.previewMode()
    if (mode === AlertLogic.RECORDING) return 'Recorded video'
    if (mode === AlertLogic.SNAPSHOT) return 'Snapshot'
    if (mode === AlertLogic.TEXT) return 'Text only'
    return 'Snapshot + Live video'
  }
  localDetectionMode(): string { return this.prefs.str('localDetectionMode', 'AI person') === 'Basic motion' ? 'Basic motion' : 'AI person' }
  localAlwaysAlert(): boolean { return this.get('localAlwaysAlert', false) }
  /** Per-camera AI boolean setting (`<base>:<cameraKey>`), falling back to the global `<base>` default. */
  camBool(base: string, cameraKey: string, fallback: boolean): boolean {
    if (cameraKey && this.prefs.has(base + ':' + cameraKey)) return this.prefs.bool(base + ':' + cameraKey, fallback)
    return this.prefs.bool(base, fallback)
  }
  /** Per-camera AI text setting (`<base>:<cameraKey>`), falling back to the global `<base>` default. */
  camText(base: string, cameraKey: string, fallback: string): string {
    if (cameraKey && this.prefs.has(base + ':' + cameraKey)) return this.prefs.str(base + ':' + cameraKey, fallback)
    return this.prefs.str(base, fallback)
  }
  /** Per-camera AI numeric setting (`<base>:<cameraKey>`), falling back to the global `<base>` default. */
  camNum(base: string, cameraKey: string, fallback: number): number {
    if (cameraKey && this.prefs.has(base + ':' + cameraKey)) return this.prefs.num(base + ':' + cameraKey, fallback)
    return this.prefs.num(base, fallback)
  }
  localDetectionModeFor(cameraKey: string): string {
    return this.camText('localDetectionMode', cameraKey, 'AI person') === 'Basic motion' ? 'Basic motion' : 'AI person'
  }
  localAlwaysAlertFor(cameraKey: string): boolean {
    return this.camBool('localAlwaysAlert', cameraKey, false)
  }
  /** Per-camera alert cooldown in seconds (0 = disabled, default 0 for AI person / 60 for Basic motion). */
  cameraCooldownSeconds(cameraKey: string, personMode: boolean): number {
    const def = personMode ? 0 : 60
    const v = this.camNum('aiCooldownSeconds', cameraKey, def)
    return [0, 15, 30, 60, 120, 300].includes(v) ? v : def
  }
  /** Per-camera loitering threshold in seconds (0 = off). */
  cameraLingerSeconds(cameraKey: string): number {
    const v = this.camNum('aiLingerSeconds', cameraKey, 0)
    return [0, 15, 30, 60].includes(v) ? v : 0
  }
  /** True when a camera has an active schedule configured and the current time is OUTSIDE it. */
  cameraOutsideSchedule(cameraKey: string): boolean {
    if (!this.camBool('aiScheduleEnabled', cameraKey, false)) return false
    const start = this.camNum('aiScheduleStart', cameraKey, 22 * 60)
    const end = this.camNum('aiScheduleEnd', cameraKey, 6 * 60)
    return !AlertLogic.quiet(minuteOfDay(), start, end)
  }
  webhookSecrets(): { url: string; secret: string } {
    if (this.webhookVault) return this.webhookVault.get()
    return { url: this.prefs.str('webhookUrl', ''), secret: this.prefs.str('webhookSecret', '') }
  }
  setWebhookSecrets(patch: { url?: string; secret?: string }): void {
    if (this.webhookVault) {
      this.webhookVault.set(patch)
      this.prefs.remove('webhookUrl')
      this.prefs.remove('webhookSecret')
      return
    }
    if (patch.url !== undefined) this.prefs.set('webhookUrl', patch.url)
    if (patch.secret !== undefined) this.prefs.set('webhookSecret', patch.secret)
  }
  clearWebhookSecrets(): void {
    this.webhookVault?.clear()
    this.prefs.remove('webhookUrl')
    this.prefs.remove('webhookSecret')
    this.prefs.commit()
  }
  webhookConfig(): { enabled: boolean; url: string; format: 'json' | 'discord' | 'ntfy'; secret: string; includeSnapshot: boolean } {
    const fmt = this.prefs.str('webhookFormat', 'json')
    const creds = this.webhookSecrets()
    return {
      enabled: this.get('webhookEnabled', false),
      url: creds.url,
      format: fmt === 'discord' || fmt === 'ntfy' ? fmt : 'json',
      secret: creds.secret,
      includeSnapshot: this.get('webhookSnapshot', false)
    }
  }
  cameraZone(key: string): string { return this.prefs.str('aiZone:' + key, '') || this.prefs.str('aiZone', 'Full frame') }
  static isLocalMotion(a: Alert | null): boolean { return !!a && a.key.includes(':local-motion:') }
  localMotionCamera(session: string): string {
    return this.localMotionCameras(session)[0] ?? ''
  }
  localMotionCameras(session: string): string[] {
    if (!session || AlertLogic.hash(session) !== this.prefs.str('localMotionSession', '')) return []
    const raw = this.prefs.str('localMotionCameras', '')
    if (raw) {
      try {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) return [...new Set(arr.filter((v): v is string => typeof v === 'string' && v.length > 0))].slice(0, 6)
      } catch { /* fall through */ }
    }
    const single = this.prefs.str('localMotionCamera', '')
    return single ? [single] : []
  }
  /** True when the user has explicitly saved a Local AI camera list (vs. inheriting all enabled notification cameras). */
  hasExplicitLocalCameras(session: string): boolean {
    return !!session && AlertLogic.hash(session) === this.prefs.str('localMotionSession', '') && this.prefs.has('localMotionCameras')
  }
  setLocalMotionCamera(key: string, session: string): void {
    this.setLocalMotionCameras(key ? [key] : [], session)
  }
  setLocalMotionCameras(keys: string[], session: string): void {
    const clean = [...new Set(keys.filter(Boolean))].slice(0, 6)
    this.prefs.setMany({
      localMotionCamera: clean[0] ?? '',
      localMotionCameras: JSON.stringify(clean),
      localMotionSession: AlertLogic.hash(session)
    })
  }
  /** Effective Local AI camera keys: explicit selection if saved, else all AI-capable cameras enabled in Notifications (up to 6). */
  effectiveLocalCameras(session: string, cameras: { key: string; name: string; capabilities?: { localAiSupported: boolean } }[]): string[] {
    const aiCapable = cameras.filter(c => c.capabilities?.localAiSupported !== false)
    const allowedKeys = new Set(aiCapable.map(c => c.key))
    if (this.hasExplicitLocalCameras(session)) {
      const saved = this.localMotionCameras(session)
      return cameras.length ? saved.filter(k => allowedKeys.has(k)) : saved
    }
    const legacy = this.localMotionCamera(session)
    if (legacy) return !cameras.length || allowedKeys.has(legacy) ? [legacy] : []
    return aiCapable.filter(c => this.cameraEnabled(AlertLogic.panel(c.key), c.name, c.key)).map(c => c.key).slice(0, 6)
  }
  localMotionMatches(a: Alert, session: string, cameras?: { key: string; name: string; capabilities?: { localAiSupported: boolean } }[]): boolean {
    const selected = cameras ? this.effectiveLocalCameras(session, cameras) : this.localMotionCameras(session)
    const keyMatch = selected.length ? selected.some(k => a.key.startsWith(k + ':local-motion:')) : !this.hasExplicitLocalCameras(session)
    return this.localDetectionEnabled() && !this.localQuietNow() && AlertPreferences.isLocalMotion(a) && keyMatch && this.matches(a)
  }
  matches(a: Alert): boolean {
    const local = AlertPreferences.isLocalMotion(a)
    const camKey = alertCameraKey(a)
    if (this.get('dnd', false) || this.snoozedNow() || !this.cameraEnabled(AlertLogic.panel(camKey || a.key), a.camera, camKey || undefined)) return false
    if (this.quietNow() && !(this.get('quietOverride', false) && AlertLogic.priority(a.kind, a.arm) === 4)) return false
    if (camKey && this.cameraSnoozedNow(camKey)) return false
    const builtInPanelLess = camKey.startsWith('rtsp:') || camKey.startsWith('onvif:') || camKey.startsWith('bridge:')
    const always = local && (this.localAlwaysAlertFor(camKey) || builtInPanelLess)
    return SecurityPolicy.permitted(a.kind, a.arm, always || this.get('stay', true), always || this.get('away', true), always || this.get('disarmed', false),
      local || this.get('linger', true), this.get('doorbell', true), local || this.get('motion', false), local || this.get('person', this.get('motion', false)))
  }
}

export function alertCameraKey(a: Alert): string {
  if (AlertPreferences.isLocalMotion(a)) return a.key.split(':local-motion:')[0]
  return a.cameraKey ?? a.history?.cameraKey ?? (a.history ? `${a.history.panel}:${a.history.device}` : '')
}

const KEEP = 24 * 60 * 60 * 1000
const MAX = 300

export class AlertExtras {
  constructor(private readonly prefs: Store) {}

  first(key: string, now: number): boolean {
    const id = AlertLogic.hash(key)
    const old = this.prefs.raw('seen:' + id)
    if (typeof old === 'number' && now >= old && now - old < KEEP) return false
    const live: [string, number][] = []
    for (const k of this.prefs.keys()) {
      if (!k.startsWith('seen:')) continue
      const time = this.prefs.num(k, -1)
      if (now < time || now - time >= KEEP || time < 0) this.prefs.remove(k)
      else if (k !== 'seen:' + id) live.push([k, time])
    }
    live.sort((a, b) => a[1] - b[1])
    for (let i = 0; i <= live.length - MAX; i++) this.prefs.remove(live[i][0])
    this.prefs.set('seen:' + id, now)
    return true
  }

  record(kind: string, outcome: string, camera = ''): void {
    let old: { time: number; kind: string; outcome: string; camera?: string }[] = []
    try { old = JSON.parse(this.prefs.str('history', '[]')) } catch { old = [] }
    const entry: { time: number; kind: string; outcome: string; camera?: string } = camera
      ? { time: Date.now(), kind, camera, outcome }
      : { time: Date.now(), kind, outcome }
    const next = [entry, ...old.slice(0, 79)]
    this.prefs.set('history', JSON.stringify(next))
  }

  report(): string {
    let list: { time: number; kind: string; outcome: string; camera?: string }[] = []
    try { list = JSON.parse(this.prefs.str('history', '[]')) } catch { list = [] }
    const out = list.map(item => `${EventTimestamp.display(item.time)}  ·  ${item.kind}${item.camera ? `  ·  ${item.camera}` : ''}\n${item.outcome}\n\n`).join('')
    return out || 'No notification decisions recorded yet.'
  }

  clear(): void { this.prefs.clear() }
}
