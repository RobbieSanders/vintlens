// Port of LocalMotionMonitor: opt-in local motion / AI person detection for one selected
// camera, with Live (fresh frames) and Buffered (completed segments) engines.
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { cpus, freemem, totalmem } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { AlertPreferences } from '../alertPrefs'
import * as AlertLogic from '../core/alertLogic'
import { selectFfmpegStream, type Alert, type Camera, type Stream } from '../core/provider'
import * as SecurityPolicy from '../core/securityPolicy'
import type { AiHardwareProfile, CameraAiStatus } from '../../shared/types'
import { FfmpegProcess, hdStatus, needsConversion, rtspInput, setHdStatus } from '../media/ffmpeg'
import { FRAME_HEIGHT, FRAME_WIDTH, TimeShiftRecorder, type LiveFrame, type LiveFrames } from '../media/timeShift'
import type { Store } from '../store'
import type { SessionVault } from '../vault'
import { LocalEventPreview } from './localPreview'
import { LocalMotionDetector, PersonPresence, SceneBackground, Tracker, luminance, sameFrame, type Box } from './logic'
import { PersonDetector, hasAccurateModel, type AiModelTier, type DetectionResult } from './personDetector'
import type { DetectionLabel } from './yolox'

export const WIDTH = FRAME_WIDTH
export const HEIGHT = FRAME_HEIGHT

export interface MotionContext {
  vault: SessionVault
  /** Multi-provider camera lookup (falls back to vault.cameraInventory when omitted). */
  listCameras?(): Promise<Camera[]>
  options: AlertPreferences
  diagnostics: Store
  cacheRoot: string
  visible(): boolean
  foregroundAllowed(): boolean
  testActive(): boolean
  transcode(): boolean
  /** Shared AI worker across monitored cameras so multi-camera AI uses one ONNX process. */
  acquireAi?(): PersonDetector
  releaseAi?(): void
  /** Detected PC hardware profile for Auto model & DirectML GPU selection. */
  aiHardware?(): AiHardwareProfile | null
  /** Reference-counted live-session crash guard managed once by AlertService. */
  onLiveGuard?(active: boolean): boolean
  /** Called when an HD stream stalls/fails so the UI can disable HD for this camera. */
  onHdUnavailable?(): void
}

interface Sample { session: string; data: Uint8Array; boxes: Box[]; at: number }
let preview: Sample | null = null

export function testSample(session: string, testActive: boolean): Sample | null {
  const p = preview
  return p && p.session === session && performance.now() - p.at < 15000 && testActive ? p : null
}
export function clearTestSample(): void { preview = null }

export class LocalMotionMonitor {
  private readonly detector = new LocalMotionDetector()
  private readonly presence = new PersonPresence()
  private readonly tracking = new Tracker()
  private readonly scene = new SceneBackground()
  private previousAiConfig = ''
  private hdFallback = false; private hdStallCount = 0; private liveFallback = false; private liveGuard = false; private liveRecordFailed = false; private liveRecordFailedAt = 0; private systemLowMemory = false
  private generation = 0
  private aiCrashCount = 0
  private gpuFallbackCpu = false
  private lastWantedGpu = false
  private sessionAiFallback = false
  private memoryCheckedAt = 0; private statsAt = 0; private staleFrames = 0; private lastCpuAt = 0; private lastCpu = 0; private lastReceived = 0; private recordHealthAt = 0
  private sampleInterval = 900
  private availableMiB = 0
  private pendingLiveClip: LocalEventPreview | null = null
  private pendingClipDeadline = 0; private pendingClipWall = 0
  private ai: PersonDetector | null = null
  private previousFrame: Uint8Array | null = null
  private previousMode = ''; private presenceKey = ''
  private previousTest = false
  private lastInferenceAt = 0
  private recorder: TimeShiftRecorder | null = null
  private camera: Camera | null = null
  private activeStream: Stream | null = null
  private session = ''; private lastSegment = ''; private lastReport = ''
  private currentKey = ''
  private statusState: CameraAiStatus['state'] = 'idle'
  private lastFps = 0
  private lastInferenceMs = 0
  private lastScore = 0
  private lastPeople = 0
  private lastFrameWall = 0
  private lastDetectionWall = 0
  private lastErrorText = ''
  private lastEngineLabel = 'Not started'
  private decodeFails = 0
  private retryAt = 0; private lastAlert = 0
  private eventPreview: LocalEventPreview | null = null

  constructor(private readonly ctx: MotionContext) {}

  cameraStatus(key = this.currentKey): CameraAiStatus {
    return {
      cameraKey: key,
      state: this.statusState,
      mode: this.options.localDetectionModeFor(key),
      engine: this.lastEngineLabel,
      fps: this.lastFps,
      inferenceMs: this.lastInferenceMs,
      lastFrameAt: this.lastFrameWall,
      lastDetectionAt: this.lastDetectionWall,
      status: this.lastReport || 'Idle',
      error: this.lastErrorText
    }
  }

  private get d(): Store { return this.ctx.diagnostics }
  private get options(): AlertPreferences { return this.ctx.options }

  takeEventPreview(): LocalEventPreview | null { const p = this.eventPreview; this.eventPreview = null; return p }
  private clearEventPreview(): void { this.eventPreview?.close(); this.eventPreview = null }
  private report(value: string): void {
    if (value === this.lastReport && this.d.str('localMotion', '') === value && (this.ctx.visible() || value === this.d.str('motionBackground53', ''))) return
    this.lastReport = value
    this.d.set('localMotion', value)
    if (!this.ctx.visible()) this.d.set('motionBackground53', value)
  }
  private decision(value: string): void {
    const prefix = this.options.localDetectionModeFor(this.currentKey) === 'AI person' ? 'ai51' : 'basic51'
    this.d.setMany({ motionDecision: value, [prefix + 'Decision']: value })
    if (!this.ctx.visible()) this.d.set('motionBackgroundDecision53', value)
  }
  private error(value: string): void {
    this.lastErrorText = value
    this.statusState = 'error'
    this.d.setMany({ motionLastError: value, motionActiveError53: value })
  }
  private current(marker: string, key: string): boolean {
    return marker !== '' && marker === this.ctx.vault.sessionMarker() && this.ctx.foregroundAllowed()
      && (this.ctx.testActive() || !this.options.hasExplicitLocalCameras(marker) || this.options.localMotionCameras(marker).includes(key))
  }
  private clearPendingLiveClip(): void { this.pendingLiveClip?.close(); this.pendingLiveClip = null; this.pendingClipDeadline = 0; this.pendingClipWall = 0 }

  private recordBufferStatus(healthy: boolean): void {
    const r = this.recorder
    if (!r) return
    const latest = r.latestSegment()
    let modified = 0
    try { if (latest) modified = statSync(latest).mtimeMs } catch { modified = 0 }
    this.d.setMany({
      liveBufferStatus55: r.recordingEnabled() ? (healthy ? r.recordingStatus() : r.failureReason()) : 'Recording disabled',
      liveBufferDuration55: r.availableMs(), liveBufferSegments55: r.completedSegments(), liveBufferFiles55: r.segmentFileCount(),
      liveBufferBytes55: r.bufferBytes(), liveBufferLatest55: Math.round(modified)
    })
  }

  private memoryProfile(now: number): void {
    if (this.memoryCheckedAt !== 0 && now - this.memoryCheckedAt < 5000) return
    this.memoryCheckedAt = now
    const total = totalmem(), free = freemem()
    this.availableMiB = Math.floor(free / 1048576)
    this.systemLowMemory = this.availableMiB < 300
    const floor = total < 2500 * 1048576 || this.availableMiB < 350 || cpus().length <= 2 ? 900 : total < 4 * 1073741824 ? 500 : 333
    const lastInference = this.options.localDetectionModeFor(this.currentKey) === 'AI person' ? (this.lastInferenceMs || this.d.num('personInferenceMs', 0)) : 0
    this.sampleInterval = Math.max(floor, Math.min(1500, Math.trunc((lastInference * 3) / 4)))
    this.recorder?.liveFrames()?.intervalMs(this.sampleInterval)
  }

  private liveStats(source: LiveFrames, now: number): void {
    if (this.statsAt !== 0 && now - this.statsAt < 1000) return
    const cpu = process.cpuUsage(), cpuMs = (cpu.user + cpu.system) / 1000
    const count = source.received
    const fps = this.statsAt === 0 ? 0 : (1000 * Math.max(0, count - this.lastReceived)) / Math.max(1, now - this.statsAt)
    const cpuPct = this.lastCpuAt === 0 ? 0 : Math.max(0, Math.min(1000, Math.round((100 * (cpuMs - this.lastCpu)) / Math.max(1, now - this.lastCpuAt))))
    this.statsAt = now; this.lastReceived = count; this.lastCpuAt = now; this.lastCpu = cpuMs
    this.lastFps = Math.round(fps * 10) / 10
    this.d.setMany({
      liveReceived54: count, liveSampled54: source.sampled, liveReplaced54: source.replaced, liveThrottled54: source.throttled, liveStale54: this.staleFrames,
      liveFps54: Math.round(fps * 10), liveCpu54: cpuPct, liveRam54: this.availableMiB, liveInterval54: source.intervalMs(),
      liveLastReceive54: source.lastFrameAt === 0 ? 0 : Math.round(Date.now() - Math.max(0, now - source.lastFrameAt))
    })
  }

  private fallbackLive(reason: string, now: number): void {
    // If HD stalled/failed on a camera that also has SD, fall back to SD for this session;
    // only mark HD permanently unavailable (30 days) after 3 repeated stalls so transient blips don't ban HD.
    const cam = this.camera
    const active = this.activeStream
    if (cam && active && active.label.startsWith('HD') && cam.streams.some(s => !s.label.startsWith('HD'))) {
      this.hdFallback = true
      this.hdStallCount++
      if (this.hdStallCount >= 3) {
        setHdStatus(active, 'unavailable')
        this.ctx.onHdUnavailable?.()
      }
      this.error(reason)
      this.pause('HD stream stalled · Recovering with SD')
      this.retryAt = now + 1000
      return
    }
    this.liveFallback = true
    this.d.setMany({ liveEngine54: 'Buffered fallback', liveFallback54: reason })
    this.error(reason)
    this.pause('Live stream unavailable · Recovering with buffered engine')
    this.retryAt = now + 1000
  }

  awaitingLiveClip(block: string, active: Alert | null, marker: string): boolean {
    const p = this.pendingLiveClip
    const camKey = p ? p.key.split(':local-motion:')[0] : ''
    return !!p && !!this.recorder?.liveFrames() && !!active && block === 'Another notification is active' && active.key === p.key && marker === p.session
      && this.ctx.foregroundAllowed() && (this.options.localPreviewMode() === 'Recorded video' || this.options.saveLocalEvents()) && this.options.localMotionMatches(active, marker)
      && !this.options.get('dnd', false) && !this.options.snoozedNow() && !this.options.cameraSnoozedNow(camKey) && !this.options.quietNow()
  }

  pollLiveClip(): LocalEventPreview | null {
    if (!this.pendingLiveClip) return null
    const now = performance.now()
    const recordingOk = !!this.recorder && this.recorder.recordingEnabled() && this.recorder.healthy()
    this.recordBufferStatus(recordingOk)
    const latest = recordingOk ? this.recorder!.latestSegment() : null
    let latestModified = 0
    try { if (latest) latestModified = statSync(latest).mtimeMs } catch { latestModified = 0 }
    const isFresh = latest !== null && latestModified >= this.pendingClipWall + 250
    if (!isFresh && recordingOk && now < this.pendingClipDeadline) {
      this.d.setMany({ liveClipStage55: 'Waiting for segment covering detection', liveClipWait55: Math.round(Math.max(0, now - (this.pendingClipDeadline - 6000))) })
      return null
    }
    const pending = this.pendingLiveClip
    this.pendingLiveClip = null
    const began = performance.now()
    let result: LocalEventPreview
    try {
      if (isFresh) {
        this.d.set('liveClipStage55', 'Preparing completed footage')
        result = LocalEventPreview.capture(this.ctx.cacheRoot, pending.key, pending.session, pending.pixels, pending.boxes, latest, this.recorder!.playlist(), true, 1800, this.options.localClipSeconds(), this.recorder!.manifestText())
      } else {
        const reason = !recordingOk ? 'Recording unavailable' : latest === null ? 'No completed recording segment' : 'No completed segment covering detection'
        result = LocalEventPreview.snapshot(pending.key, pending.session, pending.pixels, pending.boxes, reason + ' · Snapshot shown')
      }
    } catch (e) {
      result = LocalEventPreview.snapshot(pending.key, pending.session, pending.pixels, pending.boxes, `Clip preparation failed (${(e as Error).name}) · Snapshot shown`)
    } finally {
      pending.close()
    }
    this.d.setMany({
      liveClipStage55: result.status, liveClipWait55: Math.round(Math.max(0, began - (this.pendingClipDeadline - 6000))),
      liveClipPrepare55: Math.round(performance.now() - began), liveClipBytes55: result.clipBytes, liveClipDuration55: result.clipDurationMs, liveClipSegments55: result.clipSegments
    })
    // Keep TimeShiftRecorder and SceneBackground warm across alert popups to avoid a 5-15 s post-alert blind spot.
    this.report('Warm · Local event preview active')
    return result
  }

  private selectStream(camera: Camera, quality: string): Stream | null {
    if (quality === 'HD') {
      const hd = selectFfmpegStream(camera.streams, true)
      const hasSd = camera.streams.some(s => s.transport !== 'webrtc' && !s.label.startsWith('HD'))
      const hdBlocked = !hd || !hd.label.startsWith('HD') || (hasSd && (hdStatus(hd) === 'unavailable' || camera.streams.some(s => s.transport !== 'webrtc' && s.label.startsWith('HD') && hdStatus(s) === 'unavailable')))
      if (!hdBlocked) return hd
      return selectFfmpegStream(camera.streams, false)
    }
    return selectFfmpegStream(camera.streams, false)
  }

  async tick(blocked: string, test: boolean, arms: Map<string, string>, armsAt: number, targetKey?: string): Promise<Alert | null> {
    this.clearEventPreview(); this.clearPendingLiveClip()
    const gen = this.generation
    const now = performance.now()
    const marker = this.ctx.vault.sessionMarker(), key = targetKey ?? this.options.localMotionCamera(marker)
    this.currentKey = key
    if (!test) clearTestSample()
    if (!key) { this.pause('Off · No camera selected'); return null }
    // Keep the rolling HLS buffer and SceneBackground warm while an alert popup is showing (only suppress duplicate alerts).
    const popupActive = blocked === 'Another notification is active'
    if (blocked && !popupActive) { this.pause('Paused · ' + blocked); return null }
    const rawMode = this.options.localDetectionModeFor(key)
    const personMode = rawMode === 'AI person' && !this.sessionAiFallback
    const mode = personMode ? 'AI person' : 'Basic motion'
    const identity = marker + ':' + key
    let quality = personMode && this.options.camText('aiQuality', key, 'SD') === 'HD' ? 'HD' : 'SD'
    const night = this.options.camBool('aiNight', key, false), zone = this.options.cameraZone(key)
    const confirmation = this.options.camText('aiConfirmMode', key, 'Balanced'), framing = this.options.camText('aiFraming', key, 'Full view')
    const classes: DetectionLabel[] = []
    if (this.options.camBool('aiDetectPerson', key, true)) classes.push('person')
    if (this.options.camBool('aiDetectVehicle', key, false)) classes.push('vehicle')
    if (this.options.camBool('aiDetectAnimal', key, false)) classes.push('animal')
    if (!classes.length) classes.push('person')
    const wantLive = this.options.liveDetectionEngine()
    const alwaysAlert = this.options.localAlwaysAlertFor(key)
    const ignoreStatic = this.options.camBool('aiIgnoreStatic', key, true)
    const sensitivity = this.options.camText('localMotionSensitivity', key, 'Normal')
    const modelMode = this.options.aiModelMode()
    const gpuMode = this.options.aiGpuMode()
    const clipSec = this.options.localClipSeconds()
    const config = [quality, night, zone, confirmation, framing, classes.join(','), alwaysAlert, ignoreStatic, sensitivity, wantLive, this.options.localPreviewMode(), modelMode, gpuMode, clipSec, this.options.saveLocalEvents()].join(':')
    if (identity !== this.presenceKey || mode !== this.previousMode || test !== this.previousTest || config !== this.previousAiConfig) {
      if (config !== this.previousAiConfig || mode !== this.previousMode || identity !== this.presenceKey) {
        this.hdFallback = false; this.hdStallCount = 0; this.liveFallback = false; this.liveRecordFailed = false; this.retryAt = 0
        this.gpuFallbackCpu = false
        this.ai?.resetSlowFallback()
        this.pause('Detection settings changed')
        this.d.set('liveFallback54', 'None')
      }
      this.presence.reset(); this.tracking.reset(); this.detector.reset(); this.scene.reset(); this.previousFrame = null
      this.presenceKey = identity; this.previousMode = mode; this.previousTest = test; this.previousAiConfig = config
      this.lastAlert = 0; this.lastInferenceAt = 0
      this.d.setMany({ aiConfirm52: 0, aiValidation52: 'Waiting for fresh frames' })
    }
    const hw = this.ctx.aiHardware?.() ?? null
    const sharedSlowFallback = this.ai?.isAccurateSlowFallback() ?? false
    const wantAccurate = modelMode === 'Accurate' || (modelMode === 'Auto' && !sharedSlowFallback && hw?.recommendedModel === 'accurate')
    const aiTier: AiModelTier = wantAccurate && hasAccurateModel() ? 'accurate' : 'fast'
    const useGpu = !this.gpuFallbackCpu && (gpuMode === 'On' || (gpuMode === 'Auto' && !!hw?.recommendedGpu))
    this.lastWantedGpu = useGpu
    if (this.hdFallback) quality = 'SD'
    const usingLive = wantLive && !this.liveFallback
    if (!personMode && this.ai) { if (!this.ctx.acquireAi) this.ai.close(); this.ai = null }
    const arm = arms.get(key)
    const panelLess = key.startsWith('rtsp:') || key.startsWith('onvif:') || key.startsWith('bridge:')
    const allAlarmModesEnabled = this.options.get('stay', true) && this.options.get('away', true) && this.options.get('disarmed', false)
    const bypassAlarmMode = alwaysAlert || panelLess || allAlarmModesEnabled
    const effectiveArm = arm ?? (bypassAlarmMode ? 'Disarmed' : undefined)
    const eligibleArm = effectiveArm !== undefined && (bypassAlarmMode || now - armsAt <= Math.max(120000, this.options.pollSeconds() * 3000))
      && SecurityPolicy.permitted(personMode ? 'Person seen' : 'Motion detected', effectiveArm, bypassAlarmMode || this.options.get('stay', true), bypassAlarmMode || this.options.get('away', true), bypassAlarmMode || this.options.get('disarmed', false), false, false, true, true)
    const suppression = this.options.get('dnd', false) ? 'Do not disturb enabled' : this.options.snoozedNow() ? 'Alerts snoozed' : this.options.cameraSnoozedNow(key) ? 'Camera snoozed' : this.options.quietNow() ? 'Quiet hours'
      : this.options.cameraOutsideSchedule(key) ? 'Outside camera active schedule'
      : !eligibleArm ? (arm === undefined ? 'Alarm mode not yet available' : 'Notifications disabled or stale for ' + arm) : ''
    if (!test && suppression) { this.pause('Paused · ' + suppression); return null }
    if (this.camera && (key !== this.camera.key || marker !== this.session)) this.pause('Camera selection changed')
    if (usingLive) {
      this.memoryProfile(now)
      if (this.systemLowMemory) { this.pause('Paused · Windows reports low available memory'); return null }
    }
    if (personMode && (!this.ai || !this.ai.isAlive())) {
      try {
        this.ai = this.ctx.acquireAi ? this.ctx.acquireAi() : new PersonDetector()
        this.d.set('personRuntimeStatus', 'Isolated Local AI engine connected; awaiting inference')
      } catch (e) { this.fallbackAi(e); return null }
    }
    if (!this.recorder) {
      if (now < this.retryAt) { this.report(`Retrying camera in ${Math.ceil((this.retryAt - now) / 1000)}s`); return null }
      try {
        const inventory = this.ctx.listCameras ? await this.ctx.listCameras() : []
        if (gen !== this.generation) return null
        this.camera = inventory.find(c => c.key === key) ?? null
        if (!this.camera || !this.current(marker, key)) { this.pause('Selected camera unavailable or session changed'); this.retryAt = now + 15000; return null }
        if (!this.camera.capabilities.localAiSupported) { this.pause('Camera does not support 24/7 local AI'); return null }
        if (!test && !this.options.cameraEnabled(AlertLogic.panel(key), this.camera.name, key)) { this.pause('Camera notifications disabled'); return null }
        const stream = this.selectStream(this.camera, quality)
        if (!stream) { this.pause('No compatible stream for selected camera'); this.retryAt = now + 30000; return null }
        this.activeStream = stream
        this.d.set('aiSource52', stream.label + (this.hdFallback ? ' (HD recovery)' : quality === 'HD' && !stream.label.startsWith('HD') ? ' (HD unavailable)' : ''))
        this.session = marker
        if (this.liveRecordFailed && now - this.liveRecordFailedAt > 300000) this.liveRecordFailed = false
        if (usingLive) {
          this.liveGuard = this.ctx.onLiveGuard ? this.ctx.onLiveGuard(true) : (this.d.set('liveActive54', true), this.d.commit())
          if (!this.liveGuard) throw new Error('Cannot save live recovery state')
          const record = (this.options.localPreviewMode() === 'Recorded video' || this.options.saveLocalEvents()) && !this.liveRecordFailed
          this.recorder = new TimeShiftRecorder(stream, { minutes: 5, motion: true, live: true, record, sampleInterval: this.sampleInterval, transcode: this.ctx.transcode() || needsConversion(stream), cacheRoot: this.ctx.cacheRoot, motionClipSeconds: clipSec })
          this.statsAt = 0; this.lastCpuAt = 0; this.lastReceived = 0; this.recordHealthAt = now; this.staleFrames = 0
          this.lastEngineLabel = 'Live'
          this.statusState = 'connecting'
          this.d.setMany({
            liveEngine54: 'Live · Hardware decoding preferred', liveRecording54: record, liveLastReceive54: 0,
            liveBufferStatus55: record ? 'Waiting for first completed segment' : this.liveRecordFailed ? 'Disabled after recording failure' : 'Disabled by preview selection',
            liveBufferDuration55: 0, liveBufferSegments55: 0, liveBufferFiles55: 0, liveBufferBytes55: 0, liveBufferLatest55: 0
          })
          this.report(`Connecting to ${this.camera.name} · Waiting for live frames`)
        } else {
          this.recorder = new TimeShiftRecorder(stream, { minutes: 5, motion: true, live: false, record: true, sampleInterval: 1000, transcode: this.ctx.transcode() || needsConversion(stream), cacheRoot: this.ctx.cacheRoot, motionClipSeconds: clipSec })
          this.lastEngineLabel = this.liveFallback ? 'Buffered fallback' : 'Buffered'
          this.statusState = 'connecting'
          this.d.setMany({ liveEngine54: this.lastEngineLabel, liveRecording54: true })
          this.report(`Connecting to ${this.camera.name} · Waiting for first segment`)
        }
      } catch (e) {
        const name = (e as Error).name || 'Error'
        if (usingLive) this.fallbackLive(`Live stream startup failed (${name})`, now)
        else {
          if (quality === 'HD') this.hdFallback = true
          this.error(`Camera startup failed (${name})`)
          this.pause(this.hdFallback ? 'Recovering with SD' : 'Unable to start selected camera')
          this.retryAt = now + 3000
        }
      }
      return null
    }
    const camera = this.camera!
    if (!test && !this.options.cameraEnabled(AlertLogic.panel(key), camera.name, key)) { this.pause('Camera notifications disabled'); return null }
    let latest: string | null = null
    let frames: Uint8Array[]
    let liveFrame: LiveFrame | null = null
    if (usingLive) {
      if (!this.recorder.liveHealthy()) { this.fallbackLive(this.recorder.failureReason(), now); return null }
      const source = this.recorder.liveFrames()!
      this.liveStats(source, now)
      if (this.recorder.recordingEnabled() && now - this.recordHealthAt >= 3000) {
        this.recordHealthAt = now
        const healthy = this.recorder.healthy()
        this.recordBufferStatus(healthy)
        if (!healthy) {
          this.liveRecordFailed = true
          this.liveRecordFailedAt = now
          this.error('Live recording unavailable · ' + this.recorder.failureReason())
          this.pause('Recovering live detection without video recording')
          this.retryAt = now + 1000
          return null
        }
      }
      liveFrame = source.take()
      if (!liveFrame) { if (source.received === 0) this.report('Waiting for first live camera frame'); return null }
      const age = Math.max(0, performance.now() - liveFrame.receivedAt)
      if (age > 1800) { this.staleFrames++; this.d.set('liveStale54', this.staleFrames); return null }
      this.d.set('liveFrameAge54', Math.round(age))
      frames = [liveFrame.pixels]
    } else {
      if (!this.recorder.healthy()) {
        const reason = this.recorder.failureReason()
        if (quality === 'HD') this.hdFallback = true
        this.error(reason)
        this.pause(this.hdFallback ? 'Recorder recovery · SD' : reason)
        this.retryAt = now + 3000
        return null
      }
      latest = this.recorder.latestSegment()
      if (!latest) { this.report('Waiting for first complete segment · ' + this.recorder.report()); return null }
      let modified = 0
      try { modified = statSync(latest).mtimeMs } catch { modified = 0 }
      if (Date.now() - modified > 15000) {
        if (quality === 'HD') this.hdFallback = true
        this.error('Completed segment is more than 15 seconds old')
        this.pause('Stale recording · Reconnecting')
        this.retryAt = now + 1000
        return null
      }
      if (basename(latest) === this.lastSegment) return null
      this.lastSegment = basename(latest)
      frames = await sampleSegment(latest)
      if (!this.recorder) return null
      if (!frames.length) {
        this.decodeFails++
        this.d.increment('motionDecodeFailures')
        this.tracking.reset()
        this.d.setMany({ aiConfirm52: 0, aiValidation52: 'Frame decoding failed' })
        this.error('Video decoding returned no frame')
        if (quality === 'HD' && this.decodeFails >= 2) {
          this.hdFallback = true
          this.decodeFails = 0
          if (this.activeStream?.label.startsWith('HD') && camera.streams.some(s => !s.label.startsWith('HD'))) {
            setHdStatus(this.activeStream, 'unavailable')
            this.ctx.onHdUnavailable?.()
          }
          this.pause('HD frame decoding failed · Recovering with SD')
          this.retryAt = now + 1000
          return null
        }
        this.report('Segment received · Frame decoding failed')
        return null
      }
      this.decodeFails = 0
    }
    if (!this.current(marker, key)) { this.pause('Session or camera changed during decoding'); return null }
    // D-FINE-M uses focal-loss sigmoid outputs (sweet spot ~44% normal) vs YOLOX-s (~60% normal).
    const threshold = personMode
      ? (aiTier === 'accurate'
          ? (sensitivity === 'Very high' ? 26 : sensitivity === 'High' ? 34 : sensitivity === 'Low' ? 58 : 44)
          : (sensitivity === 'Very high' ? 35 : sensitivity === 'High' ? 50 : sensitivity === 'Low' ? 72 : 60))
      : (sensitivity === 'Very high' ? 2 : sensitivity === 'High' ? 4 : sensitivity === 'Low' ? 15 : 8)
    const prefix = personMode ? 'ai51' : 'basic51'
    let triggerFrame: Uint8Array | null = null, triggerResult: DetectionResult | null = null
    let triggerLabel: DetectionLabel | null = null
    let detected = false, lingering = false, peak = 0, people = 0, unique = 0, repeated = 0, inference = 0
    const lingerMs = personMode ? this.options.cameraLingerSeconds(key) * 1000 : 0
    let display = frames[frames.length - 1]
    let best: DetectionResult | null = null
    try {
      for (const frame of frames) {
        if (!this.current(marker, key)) { this.pause('Session or camera changed during analysis'); return null }
        if (sameFrame(this.previousFrame, frame)) { repeated++; if (!usingLive) continue } else unique++
        this.previousFrame = frame
        if (personMode) {
          const inferenceStart = performance.now()
          if (!usingLive && this.lastInferenceAt !== 0 && inferenceStart - this.lastInferenceAt < 500) continue
          const preparedScene = this.scene.prepareFrame(frame, WIDTH, HEIGHT)
          this.scene.setZone(zone)
          // Motion-first AI pre-gate: skip YOLOX inference on dead-still rooms when nobody is present.
          if (ignoreStatic && !test && !this.presence.isPresent() && this.tracking.streak() === 0 && !this.scene.checkActivity(frame, WIDTH, HEIGHT, preparedScene)) {
            // Advance tracker on still frames so any non-strict shifted 1-hit track ages out cleanly.
            this.tracking.observe([], inferenceStart, confirmation)
            this.d.setMany({ aiValidation52: 'Scene still · AI sleeping (CPU/GPU saved)', aiConfirm52: 0 })
            display = frame
            continue
          }
          this.lastInferenceAt = inferenceStart
          const ai = this.ai
          if (!ai) return null
          const roi = this.scene.motionRegion(frame, WIDTH, HEIGHT, preparedScene)
          const rawResult = await ai.detect(frame, WIDTH, HEIGHT, threshold / 100, night, zone, framing, classes, useGpu, aiTier, roi)
          if (gen !== this.generation || !this.recorder) return null
          this.aiCrashCount = 0
          if (modelMode === 'Auto' && aiTier === 'accurate') {
            ai.recordAccurateTiming(rawResult.elapsedMs)
          }
          const rawCandidates: Box[] = rawResult.boxes.map(b => ({ left: b.left / WIDTH, top: b.top / HEIGHT, right: b.right / WIDTH, bottom: b.bottom / HEIGHT, confidence: b.confidence, label: b.label }))
          const bg = ignoreStatic ? this.scene.evaluate(frame, WIDTH, HEIGHT, rawCandidates, this.presence.isPresent(), preparedScene) : null
          if (!ignoreStatic) this.scene.updateBackground(preparedScene)
          const candidates = bg ? bg.active : rawCandidates
          const staticRejected = bg ? bg.staticRejected : 0
          const activeBoxes = bg ? bg.keptIndices.map(i => rawResult.boxes[i]) : rawResult.boxes
          const result: DetectionResult = staticRejected > 0 ? {
            ...rawResult,
            boxes: activeBoxes,
            rejected: rawResult.rejected + staticRejected,
            validation: activeBoxes.length ? `${rawResult.validation} · ${staticRejected} static rejected` : 'Rejected static background object'
          } : rawResult
          const nowMs = performance.now()
          const confirmed = this.tracking.observe(candidates, nowMs, confirmation)
          const confirmedSet = this.tracking.confirmedLabels(confirmation)
          const required = Tracker.required(confirmation)
          const topLabel = candidates.slice().sort((a, b) => b.confidence - a.confidence)[0]?.label ?? 'person'
          const labelName = topLabel === 'vehicle' ? 'Vehicle' : topLabel === 'animal' ? 'Animal' : 'Person'
          this.d.setMany({
            aiConfirm52: this.tracking.streak(), aiRequired53: required, aiRejected52: this.d.num('aiRejected52', 0) + result.rejected,
            aiValidation52: confirmed ? `${labelName} confirmed` : candidates.length ? `Candidate ${this.tracking.streak()}/${required} · ${result.validation}` : result.validation,
            aiNightState52: `${result.nightState} · ${framing}`
          })
          if (!this.ctx.visible()) this.decision(confirmed ? `${labelName} confirmed` : `${result.validation} · ${this.tracking.streak()}/${required}`)
          const modelLabel = result.model === 'accurate' ? 'D-FINE-M' : 'YOLOX-s'
          this.d.set('personRuntimeStatus', `${modelLabel} AI (${result.provider === 'dml' ? 'GPU DirectML' : 'CPU'}) · ${WIDTH}×${HEIGHT} · ${result.elapsedMs} ms${ai.isAccurateSlowFallback() ? ' · Auto stepped down to Fast' : ''}`)
          inference = result.elapsedMs
          this.lastInferenceMs = inference
          best = result; display = frame; people = result.boxes.length
          peak = Math.max(peak, result.confidence)
          // Maintain independent presence/linger state per detection label so a vehicle or animal
          // never suppresses a newly arriving person or starts the person-lingering timer.
          const enteredLabels = new Set<DetectionLabel>()
          for (const lbl of ['person', 'vehicle', 'animal'] as const) {
            const seen = candidates.some(b => (b.label ?? 'person') === lbl)
            const lblConfirmed = confirmedSet.has(lbl)
            if (this.presence.observe(lblConfirmed || (this.presence.isPresent(lbl) && seen), nowMs, lbl)) {
              enteredLabels.add(lbl)
            }
          }
          const entered = enteredLabels.size > 0
          const hasPerson = candidates.some(b => (b.label ?? 'person') === 'person')
          const lingered = !enteredLabels.has('person') && lingerMs > 0 && hasPerson && this.presence.checkLingering(nowMs, lingerMs, 'person')
          if ((entered || lingered) && !triggerFrame) {
            triggerFrame = frame
            triggerResult = result
            if (lingered && !entered) triggerLabel = 'person'
            else if (enteredLabels.has('person')) triggerLabel = 'person'
            else {
              const bestEntered = result.boxes.filter(b => enteredLabels.has((b.label ?? 'person') as DetectionLabel)).sort((a, b) => b.confidence - a.confidence)[0]
              triggerLabel = (bestEntered?.label as DetectionLabel | undefined) ?? [...enteredLabels][0] ?? 'person'
            }
          }
          if (lingered) lingering = true
          detected ||= entered || lingered
          if ((entered || lingered) && !test) break
        } else {
          const moved = this.detector.update(luminance(frame), threshold)
          if (moved && !triggerFrame) triggerFrame = frame
          detected ||= moved
          peak = Math.max(peak, this.detector.score())
        }
      }
    } catch (e) {
      if (personMode) this.fallbackAi(e)
      else { this.error('Motion analysis failed'); this.pause('Motion analysis failed') }
      return null
    }
    if ((unique === 0 && !usingLive) || (personMode && !best)) { peak = this.lastScore; people = personMode ? this.lastPeople : 0 }
    else { this.lastScore = personMode && best ? best.confidence : peak; this.lastPeople = personMode ? people : 0 }
    const wall = Date.now()
    this.lastFrameWall = wall
    this.lastErrorText = ''
    this.statusState = 'monitoring'
    if (detected) this.lastDetectionWall = wall
    const info: Record<string, number | string | boolean> = {
      motionFrames: this.d.num('motionFrames', 0) + frames.length, motionUniqueFrames: this.d.num('motionUniqueFrames', 0) + unique,
      motionDuplicateFrames: this.d.num('motionDuplicateFrames', 0) + repeated, motionLastFrame: wall, motionScore: peak, motionThreshold: threshold,
      personCount: personMode ? people : 0, motionActiveError53: 'None'
    }
    if (best && personMode) Object.assign(info, { personInferenceMs: inference, motionScore: best.confidence, aiPresent53: this.presence.isPresent() })
    if (!this.ctx.visible()) info.motionBackgroundFrame53 = wall
    Object.assign(info, { [prefix + 'Score']: personMode && best ? best.confidence : peak, [prefix + 'Threshold']: threshold, [prefix + 'Peak']: Math.max(peak, this.d.num(prefix + 'Peak', 0)) })
    if (detected) Object.assign(info, { motionLastMovement: wall, motionDetections: this.d.num('motionDetections', 0) + 1, [prefix + 'Last']: wall, [prefix + 'Detections']: this.d.num(prefix + 'Detections', 0) + 1 })
    this.d.setMany(info)
    if (test && this.ctx.testActive() && (usingLive || unique > 0 || !preview)) preview = { session: marker, data: display, boxes: personMode && best ? best.boxes : [], at: performance.now() }
    this.report(usingLive ? `Live monitoring ${camera.name} · ${mode}` : unique === 0 ? 'Repeated image content · Waiting for a changed frame' : `Monitoring ${camera.name} · ${mode} · ${unique} unique frame(s)`)
    if (test) {
      const testLabel = best?.boxes.slice().sort((a, b) => b.confidence - a.confidence)[0]?.label ?? 'person'
      if (detected) this.decision((personMode ? `Test ${testLabel} detected` : 'Test movement detected') + (suppression ? ' · Normal alerts blocked: ' + suppression : ' · Test mode, no popup'))
      return null
    }
    if (!detected || popupActive) return null
    const cooldownSec = this.options.cameraCooldownSeconds(key, personMode)
    if (!lingering && cooldownSec > 0 && this.lastAlert !== 0 && now - this.lastAlert < cooldownSec * 1000) {
      this.decision(`Detection suppressed · ${cooldownSec}-second camera cooldown`)
      return null
    }
    const eventWall = usingLive && liveFrame ? liveFrame.wallTime : wall
    if (usingLive && liveFrame) this.d.set('liveSampleToConfirm54', Math.round(Math.max(0, performance.now() - liveFrame.receivedAt)))
    const topBox = triggerResult?.boxes.slice().sort((a, b) => b.confidence - a.confidence)[0]
    const chosenLabel = triggerLabel ?? topBox?.label ?? 'person'
    const aiKind = lingering ? 'Person lingering' : chosenLabel === 'vehicle' ? 'Vehicle seen' : chosenLabel === 'animal' ? 'Animal seen' : 'Person seen'
    const aiLabel = lingering ? 'Person lingering' : chosenLabel === 'vehicle' ? 'Vehicle detected' : chosenLabel === 'animal' ? 'Animal detected' : 'Person detected'
    const event: Alert = { key: `${key}:local-motion:${wall}`, camera: camera.name, kind: personMode ? aiKind : 'Motion detected', arm: effectiveArm!, time: eventWall, history: null }
    if (!this.options.localMotionMatches(event, marker)) { this.decision('Detection · Notification preferences blocked alert'); return null }
    if (triggerFrame && (this.options.localPreviewMode() !== 'Text only' || this.options.saveLocalEvents()) && !this.options.get('lowMemory', false) && this.current(marker, key)) {
      try {
        const boxes = triggerResult ? triggerResult.boxes : []
        const video = this.options.localPreviewMode() === 'Recorded video'
        const wantClip = video || this.options.saveLocalEvents()
        if (usingLive) {
          const deferred = wantClip && this.recorder.recordingEnabled()
          this.eventPreview = LocalEventPreview.snapshot(event.key, marker, triggerFrame, boxes,
            deferred && video ? 'Preparing recent recording · Snapshot shown' : video ? 'Live recording unavailable · Snapshot shown' : 'Detection snapshot',
            deferred)
          if (deferred) {
            this.pendingLiveClip = LocalEventPreview.snapshot(event.key, marker, triggerFrame, boxes, 'Preparing recent recording', true)
            this.pendingClipDeadline = performance.now() + 6000
            this.pendingClipWall = eventWall
            if (video) this.d.setMany({ liveClipStage55: 'Awaiting popup handoff', liveClipWait55: 0, liveClipPrepare55: 0, liveClipBytes55: 0, liveClipDuration55: 0, liveClipSegments55: 0, liveClipFirstFrame55: 0 })
          }
        } else this.eventPreview = LocalEventPreview.capture(this.ctx.cacheRoot, event.key, marker, triggerFrame, boxes, latest, this.recorder.playlist(), wantClip, 400, clipSec, this.recorder.manifestText())
      } catch { /* preview is optional */ }
    }
    this.lastAlert = now
    this.decision((personMode ? aiLabel : 'Movement detected') + ' · Submitting local notification')
    return event
  }

  private fallbackAi(e: unknown): void {
    let detail = e instanceof Error && e.message ? e.message : (e as Error)?.name ?? 'Error'
    if (detail.length > 200) detail = detail.substring(0, 200)
    // If GPU DirectML crashed at runtime (e.g. GPU TDR), fall back to CPU automatically before disabling AI.
    if (this.lastWantedGpu && !this.gpuFallbackCpu && !detail.includes('not installed')) {
      this.gpuFallbackCpu = true
      this.aiCrashCount = 0
      this.d.setMany({ personRuntimeStatus: `GPU acceleration failed (${detail}) · Switching to CPU`, personCount: 0, personInferenceMs: 0 })
      this.error(`GPU AI failed · Switching to CPU`)
      this.pause('GPU AI failed · Restarting on CPU')
      this.retryAt = performance.now() + 1500
      return
    }
    this.aiCrashCount++
    // Allow up to 3 automatic AI worker restarts before falling back to Basic motion for this session
    // (never permanently overwrite the user's saved localDetectionMode preference on a transient crash).
    if (this.aiCrashCount < 3 && !detail.includes('not installed')) {
      this.d.setMany({ personRuntimeStatus: `AI restarting (${this.aiCrashCount}/3): ${detail}`, personCount: 0, personInferenceMs: 0 })
      this.error(`AI restarting (${this.aiCrashCount}/3) · ${detail}`)
      this.pause(`AI restarting (${this.aiCrashCount}/3)`)
      this.retryAt = performance.now() + 2500 * this.aiCrashCount
      return
    }
    this.sessionAiFallback = true
    this.d.setMany({ personRuntimeStatus: `AI unavailable this session: ${detail} · Basic motion active`, personCount: 0, personInferenceMs: 0 })
    this.error('AI unavailable · ' + detail)
    this.decision('AI failed · Basic motion active for this session')
    this.pause('AI failed · Basic motion active')
  }

  pause(reason: string, silent = false): void {
    this.generation++
    this.clearPendingLiveClip()
    if (this.ai) { if (!this.ctx.acquireAi) this.ai.close(); this.ai = null }
    this.lastInferenceAt = 0
    if (this.recorder) { this.recorder.close(); this.recorder = null }
    if (this.liveGuard) {
      if (this.ctx.onLiveGuard) this.ctx.onLiveGuard(false)
      else { this.d.set('liveActive54', false); this.d.commit() }
      this.liveGuard = false
    }
    this.camera = null; this.activeStream = null; this.session = ''; this.lastSegment = ''; this.decodeFails = 0
    this.lastScore = 0; this.lastPeople = 0
    this.detector.reset(); this.scene.reset(); this.previousFrame = null; this.presence.pause(); this.tracking.reset()
    this.statusState = reason.startsWith('AI failed') || reason.startsWith('Motion analysis failed') ? 'error' : 'paused'
    if (!silent) {
      this.d.setMany({ aiConfirm52: 0, aiPresent53: false })
      clearTestSample()
      this.report(reason)
    } else {
      this.lastReport = reason
    }
  }

  close(silent = false): void { this.clearEventPreview(); this.pause('Stopped', silent); this.presence.reset(); if (this.ai) { if (!this.ctx.acquireAi) this.ai.close(); this.ai = null } }
}

/** Buffered engine: decode up to three frames, one second apart, from a completed fMP4 segment. */
async function sampleSegment(segment: string): Promise<Uint8Array[]> {
  const dir = dirname(segment)
  let temp: string | null = null
  try {
    temp = mkdtempSync(join(dir, '..', 'decode-'))
    const combined = join(temp, 'sample.mp4')
    writeFileSync(combined, Buffer.concat([readFileSync(join(dir, 'init.mp4')), readFileSync(segment)]))
    const process = new FfmpegProcess(['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', combined, '-vf', `fps=1,scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`,
      '-frames:v', '3', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { stdout: true })
    const chunks: Buffer[] = []
    process.child.stdout?.on('data', (c: Buffer) => chunks.push(c))
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => process.kill(), 4000)
      process.onExit(() => { clearTimeout(timer); resolve() })
    })
    const data = Buffer.concat(chunks), size = WIDTH * HEIGHT * 3, frames: Uint8Array[] = []
    for (let o = 0; o + size <= data.length && frames.length < 3; o += size) frames.push(new Uint8Array(data.subarray(o, o + size)))
    return frames
  } catch {
    return []
  } finally {
    if (temp) void rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
  }
}

/** Grabs a single 640x360 RGB frame (aspect-ratio preserved with padding, matching AI inference) for the zone-drawing editor. */
export async function grabCameraFrame(stream: Stream): Promise<Uint8Array | null> {
  const args = [...rtspInput(stream, { lowLatency: true, hardware: true }), '-map', '0:v:0', '-an', '-frames:v', '1',
    '-vf', `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']
  const proc = new FfmpegProcess(args, { stdout: true })
  const chunks: Buffer[] = []
  const needed = WIDTH * HEIGHT * 3
  let total = 0
  proc.child.stdout?.on('data', (c: Buffer) => {
    chunks.push(c)
    total += c.length
    if (total >= needed) proc.kill()
  })
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => { proc.kill(); resolve() }, 10000)
    proc.onExit(() => { clearTimeout(timer); resolve() })
  })
  if (total < needed) return null
  return new Uint8Array(Buffer.concat(chunks).subarray(0, needed))
}
