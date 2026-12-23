// Multi-camera SourceManager (100% provider-agnostic core).
// Owns the CameraProvider registry (built-in RTSP, ONVIF, Stream Bridge + external plugins),
// aggregates cameras/history/alerts across all active sources, and coordinates generic
// declarative connect, 2FA verify, per-source renewal, and removal flows.
import { createHash, randomBytes } from 'node:crypto'
import { SafeError } from './core/errors'
import { Mutex } from './core/mutex'
import {
  parseCameraKey,
  type AlertBatch,
  type Camera,
  type CameraProvider,
  type History,
  type Overview,
  type PushEventCallbacks,
  type SecretStore
} from './core/provider'
import { cameraView } from './access'
import { PluginHost } from './plugins/host'
import { BridgeProvider, inspectBridge, parseStoredBridgeCameras } from './providers/bridge'
import {
  OnvifProvider,
  discoverOnvifDevices,
  inspectOnvifDevice,
  normalizeOnvifXaddr,
  parseStoredOnvifCameras,
  type OnvifResolvedDevice
} from './providers/onvif'
import { RtspProvider, parseStoredRtspCameras } from './providers/rtsp'
import type { SessionVault, SourceRecord } from './vault'
import type {
  BridgeAddInput,
  BridgeInspectResult,
  BridgeKind,
  BridgeUpdateInput,
  CameraUpdateInput,
  CameraView,
  EditableBridgeInfo,
  EditableCameraInfo,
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

interface PendingPluginAuth {
  mode: 'add' | 'renew'
  pluginId: string
  instanceId: string
  label: string
  secrets: Record<string, string>
}

const EXPIRING_SOON_MS = 3 * 86400000
const CAMERA_CACHE_MS = 5 * 60000

export class SourceManager {
  private readonly providers = new Map<string, CameraProvider>()
  private readonly rtsp: RtspProvider
  private readonly onvif: OnvifProvider
  private readonly bridge: BridgeProvider
  private readonly onvifInspectCache = new Map<string, { resolved: OnvifResolvedDevice; at: number }>()
  private readonly inventoryLock = new Mutex()
  private inventory: { session: string; version: string; until: number; cameras: Camera[] } | null = null
  private pendingPlugin: PendingPluginAuth | null = null
  private authGen = 0

  constructor(
    private readonly vault: SessionVault,
    private readonly hooks: SourceManagerHooks,
    private readonly now: () => number = Date.now
  ) {
    this.rtsp = new RtspProvider(vault.sources)
    this.onvif = new OnvifProvider(vault.sources)
    this.bridge = new BridgeProvider(vault.sources)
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
    this.providers.delete(providerId)
    this.invalidateInventory()
  }

  getProvider(providerId: string): CameraProvider | undefined {
    return this.providers.get(providerId)
  }

  listProviders(): CameraProvider[] {
    return [...this.providers.values()]
  }

  // ---- Source summaries & status ----

  private isRecordExpired(record: SourceRecord): boolean {
    if (record.metadata.status === 'expired') return true
    if (typeof record.expiresAt === 'number' && record.expiresAt > 0 && this.now() >= record.expiresAt) return true
    return false
  }

  summarize(record: SourceRecord): SourceSummary {
    const now = this.now()
    const hasExpiry = typeof record.expiresAt === 'number' && record.expiresAt > 0
    if (hasExpiry || record.metadata.status === 'expired') {
      const expiresAt = record.expiresAt ?? 0
      if (this.isRecordExpired(record)) {
        return {
          instanceId: record.instanceId,
          providerId: record.providerId,
          label: record.label,
          enabled: record.enabled,
          status: 'expired',
          expiresAt,
          daysRemaining: 0,
          detail: record.metadata.error || 'Sign-in expired. Renew to reconnect.'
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
          detail: record.metadata.error || 'Could not reach camera source.'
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

  /** Sources within 3 days of expiring (used for background renewal reminders). */
  expiringSources(): SourceSummary[] {
    return this.listSummaries().filter(s => s.enabled && s.status === 'expiring')
  }

  /** True when at least one enabled camera source is configured (any provider). */
  hasAnyEnabledSource(): boolean {
    return this.vault.sources.list().some(s => s.enabled)
  }

  /** Active enabled sources whose provider supports cloud history/overview lookups. */
  activeHistorySources(): SourceRecord[] {
    return this.vault.sources.list().filter(r => {
      if (!r.enabled || this.isRecordExpired(r)) return false
      const p = this.providers.get(r.providerId)
      if (!p?.fetchOverview) return false
      return !(p instanceof PluginHost) || p.hasCapability('history')
    })
  }

  /** Active enabled sources whose provider supports alert polling (matches pollAllAlerts). */
  activePollSources(): SourceRecord[] {
    return this.vault.sources.list().filter(r => {
      if (!r.enabled || this.isRecordExpired(r)) return false
      const p = this.providers.get(r.providerId)
      if (!p?.pollAlerts) return false
      return !(p instanceof PluginHost) || p.hasCapability('history')
    })
  }

  /** Active enabled sources whose provider supports real-time push alerts. */
  activePushSources(): SourceRecord[] {
    return this.vault.sources.list().filter(r => {
      if (!r.enabled || this.isRecordExpired(r)) return false
      const p = this.providers.get(r.providerId)
      if (!p?.subscribePush) return false
      return !(p instanceof PluginHost) || p.hasCapability('pushEvents')
    })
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

  private async handleProviderError(rec: SourceRecord, error: unknown): Promise<void> {
    const rawMsg = error instanceof Error ? error.message : `Could not reach ${rec.label}.`
    if (rawMsg.startsWith('SESSION_EXPIRED:')) {
      await this.vault.markSourceExpired(rec.instanceId, rawMsg.replace(/^SESSION_EXPIRED:\s*/i, ''))
      return
    }
    const latest = this.vault.sources.get(rec.instanceId)
    if (latest && latest.metadata.status !== 'expired') {
      await this.vault.markSourceError(rec.instanceId, rawMsg)
    }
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
      let hadErrors = false

      const tasks = records.map(async rec => {
        if (this.isRecordExpired(rec)) {
          if (Object.keys(rec.secrets).length || rec.metadata.status !== 'expired') {
            await this.vault.markSourceExpired(rec.instanceId, rec.metadata.error || 'Sign-in expired. Renew to reconnect.')
          }
          return [] as Camera[]
        }
        const provider = this.providers.get(rec.providerId)
        if (!provider) return [] as Camera[]
        try {
          const cams = await provider.listCameras(rec.instanceId, this.vault.sources.secretStore(rec.instanceId), rec.label)
          if (rec.metadata.status !== 'connected' || rec.metadata.error) {
            await this.vault.sources.update(rec.instanceId, r => { r.metadata.status = 'connected'; r.metadata.error = '' })
            this.hooks.onSourcesChanged(this.listSummaries())
          }
          return cams
        } catch (e) {
          hadErrors = true
          await this.handleProviderError(rec, e)
          return [] as Camera[]
        }
      })

      const settled = await Promise.allSettled(tasks)
      for (const res of settled) {
        if (res.status !== 'fulfilled') { hadErrors = true; continue }
        for (const c of res.value) {
          if (seenKeys.has(c.key)) continue
          seenKeys.add(c.key)
          combined.push(c)
        }
      }

      if (marker !== this.vault.sessionMarker()) throw new SafeError('Session changed. Try again.')
      // Shorten cache TTL to 15s when any enabled source failed so transient outages recover promptly.
      this.inventory = {
        session: marker,
        version: this.versionStamp(),
        until: this.now() + (hadErrors ? 15000 : CAMERA_CACHE_MS),
        cameras: [...combined]
      }
      return combined
    })
  }

  // ---- Generic multi-source history, alerts, clips, thumbnails & push events ----

  async fetchAllOverviews(localTime: boolean): Promise<Overview> {
    const active = this.activeHistorySources()
    const merged: Overview = { arm: 'Unknown', sourceArms: [], dvr: false, historyAvailable: false, events: [], report: '' }
    if (!active.length) return merged

    const arms = new Set<string>()
    const reports: string[] = []
    const results = await Promise.allSettled(active.map(async rec => {
      const provider = this.providers.get(rec.providerId)!
      const ov = await provider.fetchOverview!(rec.instanceId, localTime, this.vault.sources.secretStore(rec.instanceId), rec.label)
      return { rec, ov }
    }))

    for (let i = 0; i < results.length; i++) {
      const res = results[i]
      if (res.status !== 'fulfilled') {
        await this.handleProviderError(active[i], res.reason)
        continue
      }
      const { rec, ov } = res.value
      if (ov.historyAvailable) merged.historyAvailable = true
      if (ov.dvr) merged.dvr = true
      if (ov.arm && ov.arm !== 'Unknown') {
        arms.add(ov.arm)
        merged.sourceArms!.push({ sourceId: rec.instanceId, sourceName: rec.label, arm: ov.arm })
      }
      if (ov.report) reports.push(`${rec.label}\n${ov.report}`)
      for (const e of ov.events) {
        merged.events.push({
          ...e,
          sourceId: e.sourceId ?? rec.instanceId,
          sourceName: e.sourceName ?? rec.label,
          providerId: e.providerId ?? rec.providerId
        })
      }
    }

    merged.events.sort((a, b) => b.time - a.time)
    if (arms.size === 1) merged.arm = [...arms][0]
    else if (arms.size > 1) merged.arm = [...arms].join(' / ')
    merged.report = reports.join('\n\n')
    return merged
  }

  async pollAllAlerts(localTime: boolean): Promise<AlertBatch> {
    const active = this.vault.sources.list().filter(r => {
      if (!r.enabled || this.isRecordExpired(r)) return false
      const p = this.providers.get(r.providerId)
      if (!p?.pollAlerts) return false
      return !(p instanceof PluginHost) || p.hasCapability('history')
    })
    const combined: AlertBatch = { cameraArms: new Map(), events: [], historyResponses: 0, historyFailures: 0, report: '' }
    if (!active.length) return combined

    const reports: string[] = []
    const results = await Promise.allSettled(active.map(async rec => {
      const provider = this.providers.get(rec.providerId)!
      const batch = await provider.pollAlerts!(rec.instanceId, localTime, this.vault.sources.secretStore(rec.instanceId), rec.label)
      return { rec, batch }
    }))

    let firstError: unknown = null
    let succeeded = 0
    for (let i = 0; i < results.length; i++) {
      const res = results[i]
      if (res.status !== 'fulfilled') {
        if (!firstError) firstError = res.reason
        combined.historyFailures++
        await this.handleProviderError(active[i], res.reason)
        continue
      }
      succeeded++
      const { batch } = res.value
      combined.historyResponses += batch.historyResponses
      combined.historyFailures += batch.historyFailures
      if (batch.report) reports.push(batch.report)
      for (const [k, v] of batch.cameraArms) combined.cameraArms.set(k, v)
      for (const a of batch.events) combined.events.push(a)
    }

    combined.report = reports.join('\n\n')
    if (succeeded === 0 && firstError) throw firstError
    return combined
  }

  private isFatalVerifyError(message: string): boolean {
    return /start .*again|expired|rate limit|session or challenge rejected/i.test(message)
  }

  async resolveClipUrl(event: History): Promise<string> {
    const rec = event.sourceId ? this.vault.sources.get(event.sourceId) : this.activeHistorySources()[0] ?? null
    if (!rec || !rec.enabled || this.isRecordExpired(rec)) throw new SafeError('Camera source unavailable.')
    const provider = this.providers.get(rec.providerId)
    if (!provider?.resolveClipUrl) throw new SafeError('Recorded clip playback is not supported for this source.')
    try {
      return await provider.resolveClipUrl(rec.instanceId, event, this.vault.sources.secretStore(rec.instanceId))
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (msg.startsWith('SESSION_EXPIRED:')) await this.handleProviderError(rec, e)
      throw e
    }
  }

  async fetchEventThumbnail(event: History): Promise<string | null> {
    const rec = event.sourceId ? this.vault.sources.get(event.sourceId) : this.activeHistorySources()[0] ?? null
    if (!rec || !rec.enabled || this.isRecordExpired(rec)) return null
    const provider = this.providers.get(rec.providerId)
    if (!provider?.fetchThumbnail) return null
    try {
      return await provider.fetchThumbnail(rec.instanceId, event, this.vault.sources.secretStore(rec.instanceId))
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (msg.startsWith('SESSION_EXPIRED:')) await this.handleProviderError(rec, e)
      return null
    }
  }

  async subscribePushForSource(instanceId: string, callbacks: PushEventCallbacks): Promise<() => void> {
    const rec = this.vault.sources.get(instanceId)
    if (!rec || !rec.enabled || this.isRecordExpired(rec)) return () => {}
    const provider = this.providers.get(rec.providerId)
    if (!provider?.subscribePush) return () => {}
    try {
      return await provider.subscribePush(rec.instanceId, this.vault.sources.secretStore(rec.instanceId), callbacks, rec.label)
    } catch (e) {
      await this.handleProviderError(rec, e)
      throw e
    }
  }

  // ---- Generic declarative plugin connect / 2FA verify / per-source renew ----

  cancelAuth(): void {
    this.authGen++
    const pending = this.pendingPlugin
    this.pendingPlugin = null
    if (pending) {
      const provider = this.providers.get(pending.pluginId)
      if (provider) void provider.disconnect(pending.instanceId).catch(() => {})
    }
  }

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

  private uniqueSourceLabel(base: string, ignoreInstanceId?: string): string {
    const clean = base.trim() || 'Camera source'
    const existing = new Set(
      this.vault.sources.list()
        .filter(s => s.instanceId !== ignoreInstanceId)
        .map(s => s.label.trim().toLowerCase())
    )
    if (!existing.has(clean.toLowerCase())) return clean
    for (let n = 2; n < 100; n++) {
      const candidate = `${clean} (${n})`
      if (!existing.has(candidate.toLowerCase())) return candidate
    }
    return clean
  }

  private async finalizePluginAuth(
    mode: 'add' | 'renew',
    pluginId: string,
    instanceId: string,
    label: string,
    secrets: Record<string, string>,
    result: { expiresAt?: number; metadata?: Record<string, string> }
  ): Promise<SourceAuthResult> {
    const now = this.now()
    const existing = mode === 'renew' ? this.vault.sources.get(instanceId) : null
    const finalLabel = existing?.label || this.uniqueSourceLabel(label, instanceId)
    const saved = await this.vault.sources.upsert({
      instanceId,
      providerId: pluginId,
      label: finalLabel,
      enabled: true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(result.expiresAt ? { issuedAt: now, lastSeenAt: now, expiresAt: result.expiresAt } : {}),
      metadata: {
        ...(existing?.metadata ?? {}),
        ...(result.metadata ?? {}),
        status: 'connected',
        error: ''
      },
      secrets: { ...secrets }
    })
    this.pendingPlugin = null
    const provider = this.providers.get(pluginId) as (CameraProvider & { syncInstanceSecrets?: (id: string, secrets: Record<string, string>) => void }) | undefined
    provider?.syncInstanceSecrets?.(instanceId, secrets)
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
    const gen = this.authGen
    const instanceId = `${pluginId}-${randomBytes(6).toString('hex')}`
    const cleanLabel = (label?.trim() || config.label?.trim() || provider.name).slice(0, 64)
    const secretsBag: Record<string, string> = {}
    const res = await provider.connect(instanceId, config, this.stagingSecretStore(secretsBag))
    if (gen !== this.authGen) {
      void provider.disconnect(instanceId).catch(() => {})
      throw new SafeError('Sign-in was canceled.')
    }
    if (res.status === 'error') throw new SafeError(res.message || `Could not connect ${provider.name}.`)
    if (res.status === 'mfa_required') {
      this.pendingPlugin = { mode: 'add', pluginId, instanceId, label: cleanLabel, secrets: secretsBag }
      return { status: 'mfa_required', prompt: res.prompt || 'Enter the verification code.' }
    }
    return this.finalizePluginAuth('add', pluginId, instanceId, cleanLabel, secretsBag, res)
  }

  async verifyPluginSource(pluginId: string, code: string): Promise<SourceAuthResult> {
    const pending = this.pendingPlugin
    if (!pending || pending.mode !== 'add' || pending.pluginId !== pluginId) throw new SafeError('Start plugin sign-in again.')
    const provider = this.providers.get(pluginId)
    if (!provider || !provider.verify) throw new SafeError('This plugin does not support two-step verification.')
    const gen = this.authGen
    const res = await provider.verify(pending.instanceId, code.trim(), this.stagingSecretStore(pending.secrets))
    if (gen !== this.authGen) {
      void provider.disconnect(pending.instanceId).catch(() => {})
      throw new SafeError('Sign-in was canceled.')
    }
    if (res.status === 'error') {
      const msg = res.message || 'Verification failed.'
      if (this.isFatalVerifyError(msg)) this.pendingPlugin = null
      throw new SafeError(msg)
    }
    if (res.status === 'mfa_required') {
      return { status: 'mfa_required', prompt: res.prompt || 'Enter the next verification code.' }
    }
    return this.finalizePluginAuth('add', pending.pluginId, pending.instanceId, pending.label, pending.secrets, res)
  }

  async renewPluginSource(instanceId: string, config: Record<string, string>): Promise<SourceAuthResult> {
    const existing = this.vault.sources.get(instanceId)
    if (!existing) throw new SafeError('Camera source not found.')
    const provider = this.providers.get(existing.providerId)
    if (!provider) throw new SafeError(`Plugin "${existing.providerId}" is not installed. Re-install it in Settings → Camera sources.`)
    this.cancelAuth()
    const gen = this.authGen
    const secretsBag: Record<string, string> = {}
    const res = await provider.connect(instanceId, config, this.stagingSecretStore(secretsBag))
    if (gen !== this.authGen) {
      throw new SafeError('Sign-in was canceled.')
    }
    if (res.status === 'error') throw new SafeError(res.message || `Could not renew ${existing.label}.`)
    if (res.status === 'mfa_required') {
      this.pendingPlugin = { mode: 'renew', pluginId: existing.providerId, instanceId, label: existing.label, secrets: secretsBag }
      return { status: 'mfa_required', prompt: res.prompt || 'Enter the verification code.' }
    }
    return this.finalizePluginAuth('renew', existing.providerId, instanceId, existing.label, secretsBag, res)
  }

  async renewVerifyPluginSource(instanceId: string, code: string): Promise<SourceAuthResult> {
    const pending = this.pendingPlugin
    if (!pending || pending.mode !== 'renew' || pending.instanceId !== instanceId) throw new SafeError('Start source renewal again.')
    const provider = this.providers.get(pending.pluginId)
    if (!provider || !provider.verify) throw new SafeError('This plugin does not support two-step verification.')
    const gen = this.authGen
    const res = await provider.verify(instanceId, code.trim(), this.stagingSecretStore(pending.secrets))
    if (gen !== this.authGen) {
      throw new SafeError('Sign-in was canceled.')
    }
    if (res.status === 'error') {
      const msg = res.message || 'Verification failed.'
      if (this.isFatalVerifyError(msg)) this.pendingPlugin = null
      throw new SafeError(msg)
    }
    if (res.status === 'mfa_required') {
      return { status: 'mfa_required', prompt: res.prompt || 'Enter the next verification code.' }
    }
    return this.finalizePluginAuth('renew', pending.pluginId, instanceId, pending.label, pending.secrets, res)
  }

  // ---- Built-in Manual RTSP / Stream URL provider ----

  private sameUrlHost(a: string, b: string): boolean {
    try {
      const ua = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(a.trim()) ? a.trim() : `http://${a.trim()}`)
      const ub = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(b.trim()) ? b.trim() : `http://${b.trim()}`)
      return ua.hostname.toLowerCase() === ub.hostname.toLowerCase()
    } catch { return false }
  }

  testRtspStream(
    input: RtspCameraInput,
    existing?: { instanceId: string; cameraKey: string; clearPassword?: boolean }
  ): Promise<StreamProbeResult> {
    if (existing && !input.password && !existing.clearPassword) {
      const rec = this.vault.sources.get(existing.instanceId)
      const parsed = parseCameraKey(existing.cameraKey)
      if (!rec || (parsed && (parsed.providerId !== rec.providerId || parsed.instanceId !== existing.instanceId))) {
        throw new SafeError('Camera does not belong to this source.')
      }
      const camId = parsed ? parsed.cameraId : existing.cameraKey
      const savedPass = rec.secrets[`cam:${camId}:pass`]
      if (savedPass) {
        // Only inject the saved password if the URL host still matches the saved camera host (prevents exfiltration to another host).
        let savedUrl = ''
        try {
          const cfg = rec.providerId === 'rtsp' ? this.rtsp.getCameraConfig(existing.instanceId, camId)
            : rec.providerId === 'onvif' ? this.onvif.getCameraConfig(existing.instanceId, camId) : null
          savedUrl = cfg?.hdUrl ?? ''
        } catch { /* ignore */ }
        if (savedUrl && this.sameUrlHost(input.hdUrl, savedUrl) && (!input.sdUrl?.trim() || this.sameUrlHost(input.sdUrl, savedUrl))) {
          return this.rtsp.testConnection({ ...input, password: savedPass })
        }
      }
    }
    return this.rtsp.testConnection(input)
  }

  getEditableCamera(instanceId: string, cameraKey: string): EditableCameraInfo {
    const rec = this.vault.sources.get(instanceId)
    if (!rec) throw new SafeError('Camera source not found.')
    const parsed = parseCameraKey(cameraKey)
    if (parsed && (parsed.providerId !== rec.providerId || parsed.instanceId !== instanceId)) {
      throw new SafeError('Camera does not belong to this source.')
    }
    const cameraId = parsed ? parsed.cameraId : cameraKey
    if (rec.providerId === 'rtsp') return this.rtsp.getCameraConfig(instanceId, cameraId)
    if (rec.providerId === 'onvif') return this.onvif.getCameraConfig(instanceId, cameraId)
    throw new SafeError('This camera cannot be edited directly.')
  }

  async updateCamera(input: CameraUpdateInput): Promise<{ sources: SourceSummary[]; cameras: CameraView[] }> {
    const rec = this.vault.sources.get(input.instanceId)
    if (!rec) throw new SafeError('Camera source not found.')
    const parsed = parseCameraKey(input.cameraKey)
    if (parsed && (parsed.providerId !== rec.providerId || parsed.instanceId !== input.instanceId)) {
      throw new SafeError('Camera does not belong to this source.')
    }
    const cameraId = parsed ? parsed.cameraId : input.cameraKey
    const { instanceId: _i, cameraKey: _k, ...fields } = input
    if (rec.providerId === 'rtsp') await this.rtsp.updateCamera(input.instanceId, cameraId, fields)
    else if (rec.providerId === 'onvif') await this.onvif.updateCamera(input.instanceId, cameraId, fields)
    else throw new SafeError('This camera cannot be edited directly.')
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    const sources = this.listSummaries()
    this.hooks.onSourcesChanged(sources)
    return { sources, cameras: cameras.map(cameraView) }
  }

  async addRtspCamera(input: RtspCameraInput): Promise<{ source: SourceSummary; cameras: CameraView[] }> {
    const saved = await this.rtsp.addCamera(input)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    this.hooks.onSourcesChanged(this.listSummaries())
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return { source: this.summarize(saved), cameras: cameras.map(cameraView) }
  }

  // ---- Built-in ONVIF LAN auto-discovery provider ----

  discoverOnvif(timeoutMs = 3000): Promise<OnvifDiscoveredDevice[]> {
    return discoverOnvifDevices(timeoutMs)
  }

  private readonly onvifCacheSalt = randomBytes(16).toString('hex')
  private onvifCacheKey(xaddr: string, username: string, password: string): string {
    const passHash = createHash('sha256').update(this.onvifCacheSalt + ':' + password).digest('hex').slice(0, 24)
    return `${xaddr}|${username.trim()}|${passHash}`
  }

  async inspectOnvif(xaddr: string, username = '', password = ''): Promise<OnvifInspectResult> {
    const resolved = await inspectOnvifDevice(xaddr, username, password)
    const cacheKey = this.onvifCacheKey(resolved.xaddr, username, password)
    this.onvifInspectCache.set(cacheKey, { resolved, at: this.now() })
    const { hdUrl: _hd, sdUrl: _sd, ...safeSummary } = resolved
    return safeSummary
  }

  async addOnvifCamera(input: OnvifAddInput): Promise<{ source: SourceSummary; cameras: CameraView[] }> {
    let cached: OnvifResolvedDevice | undefined
    let normalizedXaddr = input.xaddr.trim()
    try { normalizedXaddr = normalizeOnvifXaddr(input.xaddr) } catch { /* validated by inspectOnvifDevice */ }
    const wantedKey = this.onvifCacheKey(normalizedXaddr, input.username ?? '', input.password ?? '')
    for (const [k, v] of this.onvifInspectCache) {
      if (this.now() - v.at > 120000) { this.onvifInspectCache.delete(k); continue }
      if (k === wantedKey) cached = v.resolved
    }
    const saved = await this.onvif.addCamera(input, cached)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    this.hooks.onSourcesChanged(this.listSummaries())
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return { source: this.summarize(saved), cameras: cameras.map(cameraView) }
  }

  // ---- Built-in go2rtc / Frigate / Home Assistant Stream Bridge provider ----

  inspectBridge(
    kind: BridgeKind,
    baseUrl: string,
    credentials: { username?: string; password?: string; token?: string; rtspPort?: number } = {},
    existing?: { instanceId: string; clearPassword?: boolean }
  ): Promise<BridgeInspectResult> {
    if (existing) {
      const rec = this.vault.sources.get(existing.instanceId)
      if (!rec || rec.providerId !== 'bridge') throw new SafeError('Stream bridge not found.')
      const savedBase = rec.metadata.baseUrl ?? ''
      const sameHost = savedBase !== '' && this.sameUrlHost(baseUrl, savedBase)
      const merged = {
        ...credentials,
        password: existing.clearPassword ? '' : (credentials.password || (sameHost ? rec.secrets.password : '') || ''),
        token: credentials.token?.trim() || (sameHost ? rec.secrets.token : '') || ''
      }
      return inspectBridge(kind, baseUrl, merged)
    }
    return inspectBridge(kind, baseUrl, credentials)
  }

  getEditableBridge(instanceId: string): EditableBridgeInfo {
    return this.bridge.getBridgeConfig(instanceId)
  }

  async updateBridge(input: BridgeUpdateInput): Promise<{ sources: SourceSummary[]; cameras: CameraView[] }> {
    const { instanceId, ...fields } = input
    await this.bridge.updateBridge(instanceId, fields)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    const sources = this.listSummaries()
    this.hooks.onSourcesChanged(sources)
    return { sources, cameras: cameras.map(cameraView) }
  }

  async addBridge(input: BridgeAddInput): Promise<{ source: SourceSummary; cameras: CameraView[] }> {
    const saved = await this.bridge.addBridge(input)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    this.hooks.onSourcesChanged(this.listSummaries())
    if (this.hooks.alertsEnabled() && this.hasAnyEnabledSource()) this.hooks.startAlerts()
    return { source: this.summarize(saved), cameras: cameras.map(cameraView) }
  }

  /** Optional provider-level WebRTC SDP exchange (for cloud plugins). */
  async providerOfferWebRtc(camera: Camera, sdpOffer: string): Promise<string | null> {
    const provider = this.providers.get(camera.providerId)
    if (!provider?.offerWebRtc) return null
    return provider.offerWebRtc(camera.sourceId, camera.key, sdpOffer, this.vault.sources.secretStore(camera.sourceId))
  }

  /** Optional provider-level snapshot lookup (for sleeping battery / bridge cameras). */
  async providerFetchSnapshot(camera: Camera): Promise<string | null> {
    const provider = this.providers.get(camera.providerId)
    if (!provider?.fetchSnapshot) return null
    return provider.fetchSnapshot(camera.sourceId, camera.key, this.vault.sources.secretStore(camera.sourceId))
  }

  async remove(instanceId: string): Promise<{ sources: SourceSummary[]; cameras: CameraView[] }> {
    if (this.pendingPlugin?.instanceId === instanceId) this.cancelAuth()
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

  /** Removes a single camera from a multi-camera RTSP or ONVIF source (removing the source if it was the last camera). */
  async removeCamera(instanceId: string, cameraKey: string): Promise<{ sources: SourceSummary[]; cameras: CameraView[] }> {
    const rec = this.vault.sources.get(instanceId)
    if (!rec) throw new SafeError('Camera source not found.')
    const parsed = parseCameraKey(cameraKey)
    if (parsed && (parsed.providerId !== rec.providerId || parsed.instanceId !== instanceId)) {
      throw new SafeError('Camera does not belong to this source.')
    }
    const cameraId = parsed ? parsed.cameraId : cameraKey
    let outcome: 'updated' | 'empty'
    if (rec.providerId === 'rtsp') outcome = await this.rtsp.removeCamera(instanceId, cameraId)
    else if (rec.providerId === 'onvif') outcome = await this.onvif.removeCamera(instanceId, cameraId)
    else throw new SafeError('Individual cameras cannot be removed from this source.')
    if (outcome === 'empty') return this.remove(instanceId)
    this.invalidateInventory()
    const cameras = await this.listAllCameras(true)
    this.hooks.onCamerasLoaded(cameras)
    const sources = this.listSummaries()
    this.hooks.onSourcesChanged(sources)
    return { sources, cameras: cameras.map(cameraView) }
  }

  /** Disconnects and removes every saved source belonging to a provider (e.g. when uninstalling a plugin). */
  async removeByProvider(providerId: string): Promise<number> {
    const clean = providerId.trim().toLowerCase()
    if (this.pendingPlugin?.pluginId === clean) this.cancelAuth()
    const records = this.vault.sources.byProvider(clean)
    if (!records.length) return 0
    const provider = this.providers.get(clean)
    for (const rec of records) {
      if (provider) await provider.disconnect(rec.instanceId).catch(() => {})
      await this.vault.removeSource(rec.instanceId)
    }
    this.invalidateInventory()
    if (!this.hasAnyEnabledSource()) this.hooks.stopAlerts()
    return records.length
  }
}

export { SourceManager as SourceCoordinator }
export type { SourceManagerHooks as SourceCoordinatorHooks }
