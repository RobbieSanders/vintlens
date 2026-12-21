// Camera source lifecycle coordinator (Phase 1).
// Owns adding, verifying (MFA), renewing, listing, and removing encrypted camera sources
// independently of the local AppLockVault PIN.
import { SafeError, safe } from './core/errors'
import * as SecurityPolicy from './core/securityPolicy'
import { VivintClient, type Camera } from './core/vivint'
import { cameraView } from './access'
import type { SessionVault, SourceRecord } from './vault'
import type { CameraView, SourceAuthResult, SourceSummary } from '../shared/types'

export interface SourceCoordinatorHooks {
  onCamerasLoaded(cameras: Camera[]): void
  onSourcesChanged(sources: SourceSummary[]): void
  startAlerts(): void
  stopAlerts(): void
  alertsEnabled(): boolean
}

type PendingAuth =
  | { mode: 'add'; label: string; client: VivintClient }
  | { mode: 'renew'; instanceId: string; client: VivintClient }

const EXPIRING_SOON_MS = 3 * 86400000

export class SourceCoordinator {
  private pending: PendingAuth | null = null

  constructor(
    private readonly vault: SessionVault,
    private readonly hooks: SourceCoordinatorHooks,
    private readonly now: () => number = Date.now
  ) {
    this.vault.onSourceChanged = () => {
      this.hooks.onSourcesChanged(this.listSummaries())
    }
  }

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
    return {
      instanceId: record.instanceId,
      providerId: record.providerId,
      label: record.label,
      enabled: record.enabled,
      status: record.metadata.status === 'error' ? 'error' : 'connected',
      detail: record.metadata.error || undefined
    }
  }

  listSummaries(): SourceSummary[] {
    return this.vault.sources.list().map(r => this.summarize(r))
  }

  /** Sources that are within 3 days of expiring (used for background renewal reminders). */
  expiringSources(): SourceSummary[] {
    return this.listSummaries().filter(s => s.enabled && s.status === 'expiring')
  }

  cancelAuth(): void {
    this.pending?.client.clear()
    this.pending = null
  }

  private async completeVivintAdd(client: VivintClient, label: string): Promise<SourceAuthResult> {
    // Verify the account actually returns usable local streams before saving.
    await client.cameras()
    const saved = await this.vault.saveVivintSource(client, label)
    client.clear()
    if (this.pending?.client === client) this.pending = null
    const cameras = await this.vault.cameraInventory(true)
    this.hooks.onCamerasLoaded(cameras)
    if (this.hooks.alertsEnabled() && this.vault.usable()) this.hooks.startAlerts()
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
    const cameras = await this.vault.cameraInventory(true)
    this.hooks.onCamerasLoaded(cameras)
    if (this.hooks.alertsEnabled() && this.vault.usable()) this.hooks.startAlerts()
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

  async remove(instanceId: string): Promise<{ sources: SourceSummary[]; cameras: CameraView[] }> {
    if (this.pending?.mode === 'renew' && this.pending.instanceId === instanceId) this.cancelAuth()
    const removed = await this.vault.removeSource(instanceId)
    if (!removed) throw new SafeError('Camera source not found.')
    const cameras = await this.vault.cameraInventory(true)
    this.hooks.onCamerasLoaded(cameras)
    if (!this.vault.usable()) this.hooks.stopAlerts()
    const sources = this.listSummaries()
    return { sources, cameras: cameras.map(cameraView) }
  }
}
