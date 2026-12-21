// Multi-camera SourceManager (Phase 2).
// Owns the CameraProvider registry, aggregates cameras and history across all active sources,
// and coordinates adding, verifying (MFA), renewing, and removing encrypted camera sources.
import { randomBytes } from 'node:crypto'
import { SafeError, safe } from './core/errors'
import { Mutex } from './core/mutex'
import {
  makeCameraKey,
  type Camera,
  type CameraProvider,
  type ConnectResult,
  type SecretStore,
  type SetupField
} from './core/provider'
import * as SecurityPolicy from './core/securityPolicy'
import { EventStats, VivintClient, type Alert, type AlertBatch, type History, type Overview } from './core/vivint'
import { cameraView } from './access'
import { BridgeProvider, inspectBridge, parseStoredBridgeCameras } from './providers/bridge'
import {
  OnvifProvider,
  discoverOnvifDevices,
  inspectOnvifDevice,
  parseStoredOnvifCameras,
  type OnvifResolvedDevice
} from './providers/onvif'
import { RtspProvider, parseStoredRtspCameras } from './providers/rtsp'
import type { SessionVault, SourceRecord } from './vault'
import type {
  BridgeAddInput,
  BridgeInspectResult,
  BridgeKind,
  CameraView,
  OnvifAddInput,
  OnvifDiscoveredDevice,
  OnvifInspectResult,
  RtspCameraInput,
  SourceAuthResult,
  SourceSummary,
  StreamProbeResult
} from '../shared/types'

export interface SourceManagerHooks {
  onCamerasLoaded(cameras: Camera[]): void
  onSourcesChanged(sources: SourceSummary[]): void
  startAlerts(): void
  stopAlerts(): void
  alertsEnabled(): boolean
}

type PendingAuth =
  | { mode: 'add'; label: string; client: VivintClient }
  | { mode: 'renew'; instanceId: string; client: VivintClient }

interface PendingPluginAuth {
  pluginId: string
  instanceId: string
  label: string
  secrets: Record<string, string>
}

const EXPIRING_SOON_MS = 3 * 86400000
const CAMERA_CACHE_MS = 5 * 60000

/** In-tree Vivint CameraProvider adapter backed by SessionVault. */
class BuiltInVivintProvider implements CameraProvider {
  readonly id = 'vivint'
  readonly name = 'Vivint'

  constructor(private readonly vault: SessionVault) {}

  setupSchema(): SetupField[] {
    return [
      { name: 'label', type: 'text', label: 'Source name', placeholder: 'Home Vivint', required: false },
      { name: 'email', type: 'email', label: 'Vivint email', placeholder: 'you@example.com', required: true },
      { name: 'password', type: 'password', label: 'Vivint password', required: true, secret: true }
    ]
  }

  async connect(): Promise<ConnectResult> {
    return { status: 'error', message: 'Use vivintLogin/vivintVerify for interactive Vivint MFA setup.' }
  }

  listCameras(instanceId: string, _secrets: SecretStore): Promise<Camera[]> {
    return this.vault.vivintCamerasFor(instanceId)
  }

  async disconnect(instanceId: string): Promise<void> {
    await this.vault.removeSource(instanceId)
  }
}

export class SourceManager {
  private readonly providers = new Map<string, CameraProvider>()
  private readonly rtsp: RtspProvider
  private readonly onvif: OnvifProvider
  private readonly bridge: BridgeProvider
  private readonly onvifInspectCache = new Map<string, { resolved: OnvifResolvedDevice; at: number }>()
  private readonly inventoryLock = new Mutex()
  private inventory: { session: string; version: string; until: number; cameras: Camera[] } | null = null
  private pending: PendingAuth | null = null
  private pendingPlugin: PendingPluginAuth | null = null

  constructor(
    private readonly vault: SessionVault,
    private readonly hooks: SourceManagerHooks,
    private readonly now: () => number = Date.now
  ) {
    this.rtsp = new RtspProvider(vault.sources)
    this.onvif = new OnvifProvider(vault.sources)
    this.bridge = new BridgeProvider(vault.sources)
    this.registerProvider(new BuiltInVivintProvider(vault))
    this.registerProvider(this.rtsp)
    this.registerProvider(this.onvif)
    this.registerProvider(this.bridge)
    this.vault.onSourceChanged = () => {
      this.inventory = null
      this.hooks.onSourcesChanged(this.listSummaries())
    }
  }

  // ---- Provider registry ----

  registerProvider(provider: CameraProvider): void {
    this.providers.set(provider.id, provider)
    this.invalidateInventory()
  }

  unregisterProvider(providerId: string): void {
    if (providerId === 'rtsp' || providerId === 'onvif' || providerId === 'bridge') return
    if (providerId === 'vivint') {
      // Fall back to the built-in Vivint adapter if an external Vivint plugin is uninstalled.
      this.providers.set('vivint', new BuiltInVivintProvider(this.vault))
    } else {
      this.providers.delete(providerId)
    }
    this.invalidateInventory()
  }

  getProvider(providerId: string): CameraProvider | undefined {
    return this.providers.get(providerId)
  }

  listProviders(): CameraProvider[] {
    return [...this.providers.values()]
  }

  // ---- Source summaries & status ----

  summarize(record: SourceRecord): SourceSummary {
    const now = this.now()
    if (record.providerId === 'vivint') {
      const issued = record.issuedAt ?? 0
      const lastSeen = record.lastSeenAt ?? issued
      const expiresAt = issued > 0 ? issued + SecurityPolicy.SESSION_MS : (record.expiresAt ?? 0)
      const valid = !!record.secrets.refresh && SecurityPolicy.valid(issued, lastSeen, now)
      if (!valid || record.metadata.status === 'expired') {
        return {
          instanceId: record.instanceId,
          providerId: record.providerId,
          label: record.label,
          enabled: record.enabled,
          status: 'expired',
          expiresAt,
          daysRemaining: 0,
          detail: record.metadata.error || '30-day Vivint sign-in expired. Renew to reconnect.'
        }
      }
      const left = Math.max(0, expiresAt - now)
      const daysRemaining = Math.max(1, Math.ceil(left / 86400000))
      if (record.metadata.status === 'error') {
        return {
          instanceId: record.instanceId,
          providerId: record.providerId,
          label: record.label,
          enabled: record.enabled,
          status: 'error',
          expiresAt,
          daysRemaining,
          detail: record.metadata.error || 'Could not reach Vivint.'
        }
      }
      return {
        instanceId: record.instanceId,
        providerId: record.providerId,
        label: record.label,
        enabled: record.enabled,
        status: left <= EXPIRING_SOON_MS ? 'expiring' : 'connected',
        expiresAt,
        daysRemaining,
        detail: left <= EXPIRING_SOON_MS
          ? `Sign-in expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}.`
          : undefined
      }
    }
    const cameraCount = record.providerId === 'rtsp'
      ? parseStoredRtspCameras(record).length
      : record.providerId === 'onvif'
        ? parseStoredOnvifCameras(record).length
        : record.providerId === 'bridge'
          ? parseStoredBridgeCameras(record).length
          : undefined
    return {
      instanceId: record.instanceId,
      providerId: record.providerId,
      label: record.label,
      enabled: record.enabled,
      status: record.metadata.status === 'error' ? 'error' : 'connected',
      ...(cameraCount !== undefined ? { cameraCount } : {}),
      detail: record.metadata.error || (cameraCount !== undefined ? `${cameraCount} camera${cameraCount === 1 ? '' : 's'}` : undefined)
    }
  }

  listSummaries(): SourceSummary[] {
    return this.vault.sources.list().map(r => this.summarize(r))
  }

  /** Sources that are within 3 days of expiring (used for background renewal reminders). */
  expiringSources(): SourceSummary[] {
    return this.listSummaries().filter(s => s.enabled && s.status === 'expiring')
  }

  /** True when at least one enabled camera source is configured (any provider). */
  hasAnyEnabledSource(): boolean {
    return this.vault.sources.list().some(s => s.enabled)
  }

  /** Active Vivint source IDs that currently have valid 30-day sessions. */
  activeVivintSourceIds(): string[] {
    return this.vault.activeVivintSources().map(s => s.instanceId)
  }

  // ---- Multi-provider camera aggregation ----

  private versionStamp(): string {
    return this.vault.sources.list()
      .filter(s => s.enabled)
      .map(s => `${s.instanceId}:${s.providerId}:${s.issuedAt ?? 0}:${s.updatedAt}`)
      .join('|')
  }

  invalidateInventory(): void {
    this.inventory = null
    this.vault.invalidateCameraInventory()
  }

  /** Cached camera inventory across all providers for fast popup previews & Local AI. */
  async previewInventory(): Promise<{ cameras: Camera[]; cached: boolean }> {
    const marker = this.vault.sessionMarker()
    if (!marker) return { cameras: [], cached: true }
    const ver = this.versionStamp()
    const cache = this.inventory
    if (cache && cache.session === marker && cache.version === ver && this.now() < cache.until) {
      return { cameras: [...cache.cameras], cached: true }
    }
    return { cameras: await this.listAllCameras(false), cached: false }
  }

  /**
   * Aggregates cameras across all enabled sources and registered providers.
   * Individual source errors or expired cloud tokens are isolated per source so healthy
   * cameras from other sources always load.
   */
  listAllCameras(force: boolean): Promise<Camera[]> {
    return this.inventoryLock.run(async () => {
      const marker = this.vault.sessionMarker()
      if (!marker) return []
      const ver = this.versionStamp()
      const cache = this.inventory
      if (!force && cache && cache.session === marker && cache.version === ver && this.now() < cache.until) {
        return [...cache.cameras]
      }
      this.inventory = null
      const records = this.vault.sources.list().filter(r => r.enabled)
      if (!records.length) return []

      const combined: Camera[] = []
      const seenKeys = new Set<string>()
      for (const rec of records) {
        const provider = this.providers.get(rec.providerId)
        if (!provider) continue
        try {
          const cams = await provider.listCameras(rec.instanceId, this.vault.sources.secretStore(rec.instanceId), rec.label)
          for (const c of cams) {
            if (seenKeys.has(c.key)) continue
            seenKeys.add(c.key)
            combined.push(c)
          }
        } catch (e) {
          const msg = e instanceof SafeError ? e.message : `Could not load cameras from ${rec.label}.`
          const latest = this.vault.sources.get(rec.instanceId)
          if (latest && latest.metadata.status !== 'expired') {
            await this.vault.markSourceError(rec.instanceId, msg)
          }
        }
      }

      if (marker !== this.vault.sessionMarker()) throw new SafeError('Session changed. Try again.')
      this.inventory = {
        session: marker,
        version: this.versionStamp(),
        until: this.now() + CAMERA_CACHE_MS,
        cameras: [...combined]
      }
      return combined
    })
  }

  // ---- Multi-source history & alert aggregation ----

  /** Aggregates Vivint event history across all active Vivint sources, tagged with sourceId & namespaced cameraKey. */
  async fetchAllOverviews(localTime: boolean): Promise<Overview> {
    const active = this.vault.activeVivintSources()
    const merged: Overview = { arm: 'Unknown', dvr: false, historyAvailable: false, events: [], stats: new EventStats() }
    if (!active.length) return merged

    const arms = new Set<string>()
    const results = await Promise.allSettled(active.map(async rec => {
      const ov = await this.vault.use(c => c.overview(localTime), rec.instanceId)
      return { rec, ov }
    }))

    for (const res of results) {
      if (res.status !== 'fulfilled') {
        merged.stats.historyFailures++
        continue
      }
      const { rec, ov } = res.value
      if (ov.historyAvailable) merged.historyAvailable = true
      if (ov.dvr) merged.dvr = true
      if (ov.arm && ov.arm !== 'Unknown') arms.add(ov.arm)

      merged.stats.historyResponses += ov.stats.historyResponses
      merged.stats.historyFailures += ov.stats.historyFailures
      merged.stats.received += ov.stats.received
      merged.stats.recognized += ov.stats.recognized
      merged.stats.unknown += ov.stats.unknown
      merged.stats.invalidTime += ov.stats.invalidTime
      merged.stats.unmatched += ov.stats.unmatched
      merged.stats.iconFields += ov.stats.iconFields
      merged.stats.messageFields += ov.stats.messageFields
      merged.stats.deviceFields += ov.stats.deviceFields
      merged.stats.contextFields += ov.stats.contextFields
      merged.stats.knownTypesBeforeTime += ov.stats.knownTypesBeforeTime
      merged.stats.tooOld += ov.stats.tooOld
      merged.stats.future += ov.stats.future
      merged.stats.assumedZone = ov.stats.assumedZone
      if (ov.stats.latestReceived > merged.stats.latestReceived) merged.stats.latestReceived = ov.stats.latestReceived
      if (ov.stats.lastEventTime >= merged.stats.lastEventTime && ov.stats.lastKind) {
        merged.stats.lastEventTime = ov.stats.lastEventTime
        merged.stats.lastKind = ov.stats.lastKind
      }
      if (ov.stats.lastUnknownTime >= merged.stats.lastUnknownTime && ov.stats.lastUnknownCategory) {
        merged.stats.lastUnknownTime = ov.stats.lastUnknownTime
        merged.stats.lastUnknownCategory = ov.stats.lastUnknownCategory
      }
      for (const [k, v] of ov.stats.formats) merged.stats.formats.set(k, (merged.stats.formats.get(k) ?? 0) + v)
      for (const [k, v] of ov.stats.recognizedTypes) merged.stats.recognizedTypes.set(k, (merged.stats.recognizedTypes.get(k) ?? 0) + v)
      for (const [k, v] of ov.stats.unknownCategories) merged.stats.unknownCategories.set(k, (merged.stats.unknownCategories.get(k) ?? 0) + v)

      for (const e of ov.events) {
        const tagged: History = {
          ...e,
          sourceId: rec.instanceId,
          sourceName: rec.label,
          cameraKey: makeCameraKey('vivint', rec.instanceId, `${e.panel}:${e.device}`)
        }
        merged.events.push(tagged)
      }
    }

    merged.events.sort((a, b) => b.time - a.time)
    if (arms.size === 1) merged.arm = [...arms][0]
    else if (arms.size > 1) merged.arm = [...arms].join(' / ')
    return merged
  }

  /** Polls alerts across all active Vivint sources and namespaces alert keys & cameraArms. */
  async pollVivintAlerts(localTime: boolean): Promise<AlertBatch> {
    const active = this.vault.activeVivintSources()
    const combined: AlertBatch = { cameraArms: new Map<string, string>(), events: [], stats: new EventStats() }
    if (!active.length) return combined

    const results = await Promise.allSettled(active.map(async rec => {
      const batch = await this.vault.use(c => c.alerts(localTime), rec.instanceId)
      return { rec, batch }
    }))

    let firstError: unknown = null
    let succeeded = 0
    for (const res of results) {
      if (res.status !== 'fulfilled') {
        if (!firstError) firstError = res.reason
        combined.stats.historyFailures++
        continue
      }
      succeeded++
      const { rec, batch } = res.value
      combined.stats.historyResponses += batch.stats.historyResponses
      combined.stats.historyFailures += batch.stats.historyFailures
      combined.stats.received += batch.stats.received
      combined.stats.recognized += batch.stats.recognized
      combined.stats.unknown += batch.stats.unknown
      combined.stats.invalidTime += batch.stats.invalidTime
      combined.stats.unmatched += batch.stats.unmatched
      for (const [rawKey, arm] of batch.cameraArms) {
        combined.cameraArms.set(makeCameraKey('vivint', rec.instanceId, rawKey), arm)
      }
      for (const a of batch.events) {
        const camKey = a.history ? makeCameraKey('vivint', rec.instanceId, `${a.history.panel}:${a.history.device}`) : undefined
        const taggedHistory: History | null = a.history
          ? { ...a.history, sourceId: rec.instanceId, sourceName: rec.label, cameraKey: camKey }
          : null
        const taggedAlert: Alert = {
          ...a,
          key: `vivint:${rec.instanceId}:${a.key}`,
          sourceId: rec.instanceId,
          cameraKey: camKey,
          history: taggedHistory
        }
        combined.events.push(taggedAlert)
      }
    }

    if (succeeded === 0 && firstError) throw firstError
    return combined
  }

  // ---- Interactive Vivint auth (add / verify / renew / remove) ----

  cancelAuth(): void {
    this.pending?.client.clear()
    this.pending = null
    this.pendingPlugin = null
  }

  // ---- Generic declarative plugin connect / 2FA verify flow ----

  private stagingSecretStore(bag: Record<string, string>): SecretStore {
    return {
      get: key => bag[key],
      getAll: () => ({ ...bag }),
      set: async (key, value) => { bag[key] = value },
      setMany: async values => { Object.assign(bag, values) },
      delete: async key => { delete bag[key] },
      clear: async () => { for (const k of Object.keys(bag)) delete bag[k] }
    }
  }

  private async finalizePluginConnect(
    pluginId: string,
    instanceId: string,
    label: string,
    secrets: Record<string, string>,
    result: { expiresAt?: number; metadata?: Record<string, string> }
  ): Promise<SourceAuthResult> {
    const now = this.now()
    const saved = await this.vault.sources.upsert({
      instanceId,
      providerId: pluginId,
      label,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      ...(result.expiresAt ? { issuedAt: now, lastSeenAt: now, expiresAt: result.expiresAt } : {}),
      metadata: {
        ...(result.metadata ?? {}),
        status: 'connected',
        error: ''
      },
      secrets: { ...secrets }
    })
    this.pendingPlugin = null
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    this.hooks.onSourcesChanged(this.listSummaries())
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return {
      status: 'connected',
      source: this.summarize(saved),
      cameras: cameras.map(cameraView)
    }
  }

  async connectPluginSource(pluginId: string, config: Record<string, string>, label?: string): Promise<SourceAuthResult> {
    const provider = this.providers.get(pluginId)
    if (!provider) throw new SafeError(`Plugin "${pluginId}" is not installed.`)
    this.cancelAuth()
    const instanceId = `${pluginId}-${randomBytes(6).toString('hex')}`
    const cleanLabel = (label?.trim() || config.label?.trim() || provider.name).slice(0, 64)
    const secretsBag: Record<string, string> = {}
    const res = await provider.connect(instanceId, config, this.stagingSecretStore(secretsBag))
    if (res.status === 'error') throw new SafeError(res.message || `Could not connect ${provider.name}.`)
    if (res.status === 'mfa_required') {
      this.pendingPlugin = { pluginId, instanceId, label: cleanLabel, secrets: secretsBag }
      return { status: 'mfa_required', prompt: res.prompt || 'Enter the verification code.' }
    }
    return this.finalizePluginConnect(pluginId, instanceId, cleanLabel, secretsBag, res)
  }

  async verifyPluginSource(pluginId: string, code: string): Promise<SourceAuthResult> {
    const pending = this.pendingPlugin
    if (!pending || pending.pluginId !== pluginId) throw new SafeError('Start plugin sign-in again.')
    const provider = this.providers.get(pluginId)
    if (!provider || !provider.verify) throw new SafeError('This plugin does not support two-step verification.')
    const res = await provider.verify(pending.instanceId, code.trim(), this.stagingSecretStore(pending.secrets))
    if (res.status === 'error') {
      this.pendingPlugin = null
      throw new SafeError(res.message || 'Verification failed.')
    }
    if (res.status === 'mfa_required') {
      return { status: 'mfa_required', prompt: res.prompt || 'Enter the next verification code.' }
    }
    return this.finalizePluginConnect(pending.pluginId, pending.instanceId, pending.label, pending.secrets, res)
  }

  private async completeVivintAdd(client: VivintClient, label: string): Promise<SourceAuthResult> {
    await client.cameras()
    const saved = await this.vault.saveVivintSource(client, label)
    client.clear()
    if (this.pending?.client === client) this.pending = null
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return {
      status: 'connected',
      source: this.summarize(saved),
      cameras: cameras.map(cameraView)
    }
  }

  private async completeVivintRenew(instanceId: string, client: VivintClient): Promise<SourceAuthResult> {
    const saved = await this.vault.renewVivintSource(instanceId, client)
    client.clear()
    if (this.pending?.client === client) this.pending = null
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return {
      status: 'connected',
      source: this.summarize(saved),
      cameras: cameras.map(cameraView)
    }
  }

  async vivintLogin(email: string, password: string, label = 'Vivint'): Promise<SourceAuthResult> {
    this.cancelAuth()
    const client = new VivintClient()
    const cleanLabel = label.trim() || 'Vivint'
    this.pending = { mode: 'add', label: cleanLabel, client }
    try {
      if (!(await client.login(email, password))) {
        return { status: 'mfa_required', prompt: 'Enter the code from your latest Vivint message.' }
      }
      return await this.completeVivintAdd(client, cleanLabel)
    } catch (e) {
      client.clear()
      if (this.pending?.client === client) this.pending = null
      throw new SafeError(safe(e))
    }
  }

  async vivintVerify(code: string): Promise<SourceAuthResult> {
    const active = this.pending
    if (!active || active.mode !== 'add') throw new SafeError('Start Vivint sign-in again.')
    if (!/^[0-9]{4,10}$/.test(code)) throw new SafeError('Enter the numeric verification code.')
    try {
      if (!(await active.client.verify(code))) {
        return { status: 'mfa_required', prompt: 'Enter the next verification code.' }
      }
      return await this.completeVivintAdd(active.client, active.label)
    } catch (e) {
      active.client.clear()
      if (this.pending === active) this.pending = null
      throw new SafeError(safe(e))
    }
  }

  async vivintRenewLogin(instanceId: string, email: string, password: string): Promise<SourceAuthResult> {
    const existing = this.vault.sources.get(instanceId)
    if (!existing || existing.providerId !== 'vivint') throw new SafeError('Vivint source not found.')
    this.cancelAuth()
    const client = new VivintClient()
    this.pending = { mode: 'renew', instanceId, client }
    try {
      if (!(await client.login(email, password))) {
        return { status: 'mfa_required', prompt: 'Enter the code from your latest Vivint message.' }
      }
      return await this.completeVivintRenew(instanceId, client)
    } catch (e) {
      client.clear()
      if (this.pending?.client === client) this.pending = null
      throw new SafeError(safe(e))
    }
  }

  async vivintRenewVerify(instanceId: string, code: string): Promise<SourceAuthResult> {
    const active = this.pending
    if (!active || active.mode !== 'renew' || active.instanceId !== instanceId) {
      throw new SafeError('Start Vivint sign-in again.')
    }
    if (!/^[0-9]{4,10}$/.test(code)) throw new SafeError('Enter the numeric verification code.')
    try {
      if (!(await active.client.verify(code))) {
        return { status: 'mfa_required', prompt: 'Enter the next verification code.' }
      }
      return await this.completeVivintRenew(instanceId, active.client)
    } catch (e) {
      active.client.clear()
      if (this.pending === active) this.pending = null
      throw new SafeError(safe(e))
    }
  }

  // ---- Built-in Manual RTSP / Stream URL provider ----

  testRtspStream(input: RtspCameraInput): Promise<StreamProbeResult> {
    return this.rtsp.testConnection(input)
  }

  async addRtspCamera(input: RtspCameraInput): Promise<{ source: SourceSummary; cameras: CameraView[] }> {
    const saved = await this.rtsp.addCamera(input)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    this.hooks.onSourcesChanged(this.listSummaries())
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return {
      source: this.summarize(saved),
      cameras: cameras.map(cameraView)
    }
  }

  // ---- Built-in ONVIF LAN auto-discovery provider ----

  discoverOnvif(timeoutMs = 3000): Promise<OnvifDiscoveredDevice[]> {
    return discoverOnvifDevices(timeoutMs)
  }

  async inspectOnvif(xaddr: string, username = '', password = ''): Promise<OnvifInspectResult> {
    const resolved = await inspectOnvifDevice(xaddr, username, password)
    const cacheKey = `${resolved.xaddr}|${username.trim()}`
    this.onvifInspectCache.set(cacheKey, { resolved, at: this.now() })
    // Never return raw RTSP addresses to renderer windows.
    const { hdUrl: _hd, sdUrl: _sd, ...safeSummary } = resolved
    return safeSummary
  }

  async addOnvifCamera(input: OnvifAddInput): Promise<{ source: SourceSummary; cameras: CameraView[] }> {
    let cached: OnvifResolvedDevice | undefined
    for (const [k, v] of this.onvifInspectCache) {
      if (this.now() - v.at > 120000) { this.onvifInspectCache.delete(k); continue }
      if (k === `${input.xaddr.trim()}|${(input.username ?? '').trim()}`) cached = v.resolved
    }
    const saved = await this.onvif.addCamera(input, cached)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    this.hooks.onSourcesChanged(this.listSummaries())
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return {
      source: this.summarize(saved),
      cameras: cameras.map(cameraView)
    }
  }

  // ---- Built-in go2rtc / Frigate / Home Assistant Stream Bridge provider ----

  inspectBridge(
    kind: BridgeKind,
    baseUrl: string,
    credentials: { username?: string; password?: string; token?: string; rtspPort?: number } = {}
  ): Promise<BridgeInspectResult> {
    return inspectBridge(kind, baseUrl, credentials)
  }

  async addBridge(input: BridgeAddInput): Promise<{ source: SourceSummary; cameras: CameraView[] }> {
    const saved = await this.bridge.addBridge(input)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    this.hooks.onSourcesChanged(this.listSummaries())
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return {
      source: this.summarize(saved),
      cameras: cameras.map(cameraView)
    }
  }

  /** Optional provider-level WebRTC SDP exchange (for cloud plugins like Ring / Nest). */
  async providerOfferWebRtc(camera: Camera, sdpOffer: string): Promise<string | null> {
    const provider = this.providers.get(camera.providerId)
    if (!provider?.offerWebRtc) return null
    return provider.offerWebRtc(camera.sourceId, camera.key, sdpOffer, this.vault.sources.secretStore(camera.sourceId))
  }

  /** Optional provider-level snapshot lookup (for sleeping battery / Home Assistant / bridge cameras). */
  async providerFetchSnapshot(camera: Camera): Promise<string | null> {
    const provider = this.providers.get(camera.providerId)
    if (!provider?.fetchSnapshot) return null
    return provider.fetchSnapshot(camera.sourceId, camera.key, this.vault.sources.secretStore(camera.sourceId))
  }

  async remove(instanceId: string): Promise<{ sources: SourceSummary[]; cameras: CameraView[] }> {
    if (this.pending?.mode === 'renew' && this.pending.instanceId === instanceId) this.cancelAuth()
    const rec = this.vault.sources.get(instanceId)
    if (!rec) throw new SafeError('Camera source not found.')
    const provider = this.providers.get(rec.providerId)
    if (provider) await provider.disconnect(instanceId).catch(() => {})
    await this.vault.removeSource(instanceId)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    if (!this.hasAnyEnabledSource()) this.hooks.stopAlerts()
    const sources = this.listSummaries()
    return { sources, cameras: cameras.map(cameraView) }
  }
}

export { SourceManager as SourceCoordinator }
export type { SourceManagerHooks as SourceCoordinatorHooks }
