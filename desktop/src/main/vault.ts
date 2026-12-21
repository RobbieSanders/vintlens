// Encrypted local storage split into:
// 1. AppLockVault  — 6-digit app PIN verifier, lockout counter, and local session ID (zero cloud dependencies).
// 2. SourceVault   — encrypted multi-source account/credential storage with per-source SecretStore isolation.
// 3. SessionVault  — Phase 1 compatibility facade bridging Vivint token operations to SourceVault while
//                    delegating PIN/lock state to AppLockVault.
// All secrets are encrypted with the OS credential store (Electron safeStorage → Windows DPAPI).
import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { SafeError } from './core/errors'
import { Mutex } from './core/mutex'
import { defaultCapabilities, makeCameraKey, type Camera, type SecretStore } from './core/provider'
import * as SecurityPolicy from './core/securityPolicy'
import { VivintClient, type Camera as RawVivintCamera } from './core/vivint'

const derive = promisify(pbkdf2)
const CAMERA_CACHE_MS = 5 * 60000

export interface SecretBox {
  available(): boolean
  encrypt(plain: string): Buffer
  decrypt(data: Buffer): string
}

// ---- 1. AppLockVault (local PIN lock, independent of any camera source) ----

interface AppLockData {
  id: string
  createdAt: number
  salt: string
  pin: string
  failed: number
  lockedUntil: number
  verifiedAt?: number
  manualLock?: boolean
}

export class AppLockVault {
  private readonly storage = new Mutex()

  constructor(private readonly file: string, private readonly box: SecretBox, private readonly now: () => number = Date.now) {}

  exists(): boolean { return existsSync(this.file) }

  private read(): AppLockData {
    if (!this.exists()) throw new SafeError('Set up a six-digit PIN first.')
    if (!this.box.available()) throw new SafeError('PIN storage unavailable.')
    const plain = this.box.decrypt(readFileSync(this.file))
    const data = JSON.parse(plain) as AppLockData
    if (!data || typeof data.id !== 'string' || typeof data.salt !== 'string' || typeof data.pin !== 'string') {
      throw new SafeError('PIN storage unavailable.')
    }
    return data
  }

  private write(data: AppLockData): void {
    if (!this.box.available()) throw new SafeError('Encryption key unavailable.')
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = this.file + '.tmp'
    writeFileSync(temp, this.box.encrypt(JSON.stringify(data)))
    try { renameSync(temp, this.file) } catch { throw new SafeError('Could not save encrypted PIN.') }
  }

  clear(): void {
    rmSync(this.file, { force: true })
    rmSync(this.file + '.tmp', { force: true })
  }

  private current(): AppLockData {
    try {
      return this.read()
    } catch {
      this.clear()
      throw new SafeError('PIN storage unavailable. Create a new PIN.')
    }
  }

  private static async hash(pin: string, salt: Buffer): Promise<Buffer> {
    return derive(pin, salt, 160000, 32, 'sha256')
  }

  async createPin(pin: string): Promise<number> {
    if (!/^[0-9]{6}$/.test(pin)) throw new SafeError('Choose a six-digit PIN.')
    const salt = randomBytes(24)
    const id = randomBytes(24)
    const verifier = await AppLockVault.hash(pin, salt)
    try {
      const now = this.now()
      const data: AppLockData = {
        id: id.toString('base64'),
        createdAt: now,
        salt: salt.toString('base64'),
        pin: verifier.toString('base64'),
        failed: 0,
        lockedUntil: 0,
        verifiedAt: now,
        manualLock: false
      }
      await this.storage.run(() => { this.write(data) })
      return now + SecurityPolicy.SESSION_MS
    } finally {
      verifier.fill(0)
    }
  }

  checkPin(pin: string): Promise<number> {
    return this.storage.run(async () => {
      const d = this.current()
      const now = this.now()
      if (d.lockedUntil > now) {
        throw new SafeError(`PIN locked. Try again in ${Math.max(1, Math.ceil((d.lockedUntil - now) / 60000))} minute(s).`)
      }
      const supplied = await AppLockVault.hash(pin, Buffer.from(d.salt, 'base64'))
      const expected = Buffer.from(d.pin, 'base64')
      let good: boolean
      try { good = supplied.length === expected.length && timingSafeEqual(supplied, expected) } finally { supplied.fill(0) }
      if (!good) {
        const failed = (d.failed || 0) + 1
        if (failed >= 5) {
          d.failed = 0
          d.lockedUntil = now + SecurityPolicy.LOCKOUT_MS
          this.write(d)
          throw new SafeError('Five incorrect PINs. Locked for five minutes.')
        }
        d.failed = failed
        d.lockedUntil = 0
        this.write(d)
        throw new SafeError(`Incorrect PIN. ${5 - failed} attempt(s) remaining.`)
      }
      d.failed = 0
      d.lockedUntil = 0
      d.verifiedAt = now
      d.manualLock = false
      this.write(d)
      return now + SecurityPolicy.SESSION_MS
    })
  }

  async changePin(oldPin: string, newPin: string): Promise<number> {
    if (!/^[0-9]{6}$/.test(newPin)) throw new SafeError('Choose a six-digit PIN.')
    const until = await this.checkPin(oldPin)
    const salt = randomBytes(24)
    const verifier = await AppLockVault.hash(newPin, salt)
    try {
      await this.storage.run(() => {
        const data = this.current()
        data.salt = salt.toString('base64')
        data.pin = verifier.toString('base64')
        data.failed = 0
        data.lockedUntil = 0
        this.write(data)
      })
    } finally {
      verifier.fill(0)
    }
    return until
  }

  rememberedUntil(mode: string, hours: number): number {
    try {
      const d = this.current()
      const now = this.now()
      return SecurityPolicy.rememberedUntil(
        d.verifiedAt ?? 0,
        now + SecurityPolicy.SESSION_MS,
        now,
        mode,
        hours,
        !!d.manualLock || d.lockedUntil > now
      )
    } catch {
      return 0
    }
  }

  notificationUntil(): number {
    try {
      const d = this.current()
      const now = this.now()
      return d.manualLock || d.lockedUntil > now ? 0 : now + SecurityPolicy.SESSION_MS
    } catch {
      return 0
    }
  }

  sessionEnd(): number {
    try {
      this.current()
      return this.now() + SecurityPolicy.SESSION_MS
    } catch {
      return 0
    }
  }

  revokeAccess(): void {
    if (!this.exists()) return
    try {
      const d = this.current()
      d.verifiedAt = 0
      d.manualLock = true
      this.write(d)
    } catch {
      this.clear()
    }
  }

  sessionMarker(): string {
    try { return this.current().id } catch { return '' }
  }

  usable(): boolean {
    try { this.read(); return true } catch { return false }
  }
}

// ---- 2. SourceVault (encrypted multi-source accounts & secrets) ----

export interface SourceRecord {
  instanceId: string
  providerId: string
  label: string
  enabled: boolean
  createdAt: number
  updatedAt: number
  issuedAt?: number
  lastSeenAt?: number
  expiresAt?: number
  metadata: Record<string, string>
  secrets: Record<string, string>
}

interface SourceVaultData {
  version: 1
  sources: SourceRecord[]
}

function cloneSource(record: SourceRecord): SourceRecord {
  return {
    ...record,
    metadata: { ...record.metadata },
    secrets: { ...record.secrets }
  }
}

export class SourceVault {
  private readonly storage = new Mutex()

  constructor(private readonly file: string, private readonly box: SecretBox, private readonly now: () => number = Date.now) {}

  exists(): boolean { return existsSync(this.file) }

  private readAll(): SourceRecord[] {
    if (!this.exists()) return []
    if (!this.box.available()) throw new SafeError('Source storage unavailable.')
    const plain = this.box.decrypt(readFileSync(this.file))
    const parsed = JSON.parse(plain) as Partial<SourceVaultData>
    if (!parsed || !Array.isArray(parsed.sources)) throw new SafeError('Source storage unavailable.')
    return parsed.sources
      .filter((s): s is SourceRecord => !!s && typeof s.instanceId === 'string' && typeof s.providerId === 'string')
      .map(s => cloneSource({
        ...s,
        label: typeof s.label === 'string' ? s.label : s.providerId,
        enabled: s.enabled !== false,
        createdAt: typeof s.createdAt === 'number' ? s.createdAt : 0,
        updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : 0,
        metadata: s.metadata && typeof s.metadata === 'object' ? s.metadata : {},
        secrets: s.secrets && typeof s.secrets === 'object' ? s.secrets : {}
      }))
  }

  private writeAll(sources: SourceRecord[]): void {
    if (!this.box.available()) throw new SafeError('Encryption key unavailable.')
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = this.file + '.tmp'
    const payload: SourceVaultData = { version: 1, sources }
    writeFileSync(temp, this.box.encrypt(JSON.stringify(payload)))
    try { renameSync(temp, this.file) } catch { throw new SafeError('Could not save encrypted camera sources.') }
  }

  list(): SourceRecord[] {
    try { return this.readAll() } catch { return [] }
  }

  get(instanceId: string): SourceRecord | null {
    return this.list().find(s => s.instanceId === instanceId) ?? null
  }

  byProvider(providerId: string): SourceRecord[] {
    return this.list().filter(s => s.providerId === providerId)
  }

  upsert(record: SourceRecord): Promise<SourceRecord> {
    return this.storage.run(() => {
      const all = this.exists() ? this.readAll() : []
      const now = this.now()
      const next = cloneSource({
        ...record,
        createdAt: record.createdAt || now,
        updatedAt: now
      })
      const idx = all.findIndex(s => s.instanceId === next.instanceId)
      if (idx >= 0) all[idx] = next
      else all.push(next)
      this.writeAll(all)
      return cloneSource(next)
    })
  }

  update(instanceId: string, mutator: (record: SourceRecord) => SourceRecord | void): Promise<SourceRecord | null> {
    return this.storage.run(() => {
      const all = this.exists() ? this.readAll() : []
      const idx = all.findIndex(s => s.instanceId === instanceId)
      if (idx < 0) return null
      const draft = cloneSource(all[idx])
      const returned = mutator(draft)
      const updated = cloneSource(returned ?? draft)
      updated.instanceId = instanceId
      updated.updatedAt = this.now()
      all[idx] = updated
      this.writeAll(all)
      return cloneSource(updated)
    })
  }

  remove(instanceId: string): Promise<boolean> {
    return this.storage.run(() => {
      if (!this.exists()) return false
      const all = this.readAll()
      const filtered = all.filter(s => s.instanceId !== instanceId)
      if (filtered.length === all.length) return false
      if (filtered.length === 0) this.clearSync()
      else this.writeAll(filtered)
      return true
    })
  }

  clearSync(): void {
    rmSync(this.file, { force: true })
    rmSync(this.file + '.tmp', { force: true })
  }

  clear(): Promise<void> {
    return this.storage.run(() => { this.clearSync() })
  }

  /** Returns a SecretStore scoped strictly to a single source instanceId. */
  secretStore(instanceId: string): SecretStore {
    return {
      get: key => this.get(instanceId)?.secrets[key],
      getAll: () => ({ ...(this.get(instanceId)?.secrets ?? {}) }),
      set: async (key, value) => {
        const updated = await this.update(instanceId, rec => { rec.secrets[key] = value })
        if (!updated) throw new SafeError('Camera source not found.')
      },
      setMany: async values => {
        const updated = await this.update(instanceId, rec => { Object.assign(rec.secrets, values) })
        if (!updated) throw new SafeError('Camera source not found.')
      },
      delete: async key => {
        const updated = await this.update(instanceId, rec => { delete rec.secrets[key] })
        if (!updated) throw new SafeError('Camera source not found.')
      },
      clear: async () => {
        const updated = await this.update(instanceId, rec => { rec.secrets = {} })
        if (!updated) throw new SafeError('Camera source not found.')
      }
    }
  }
}

// ---- 3. SessionVault (Phase 1 compatibility facade for Vivint consumers) ----

export class SessionVault {
  private readonly network = new Mutex()
  private inventory: { session: string; sourceVersion: string; until: number; cameras: Camera[] } | null = null
  onSourceChanged: (() => void) | null = null

  constructor(
    readonly appLock: AppLockVault,
    readonly sources: SourceVault,
    private readonly now: () => number = Date.now
  ) {}

  private vivintSources(): SourceRecord[] {
    return this.sources.byProvider('vivint').filter(s => s.enabled)
  }

  private isRecordValid(record: SourceRecord): boolean {
    const now = this.now()
    const issued = record.issuedAt ?? 0
    const lastSeen = record.lastSeenAt ?? issued
    return !!record.secrets.refresh && SecurityPolicy.valid(issued, lastSeen, now)
  }

  private activeVivintRecords(): SourceRecord[] {
    return this.vivintSources().filter(r => this.isRecordValid(r))
  }

  /** All enabled Vivint source records whose 30-day session is currently valid. */
  activeVivintSources(): SourceRecord[] {
    return this.activeVivintRecords()
  }

  private toProviderCamera(record: SourceRecord, raw: RawVivintCamera): Camera {
    return {
      key: makeCameraKey('vivint', record.instanceId, raw.key),
      sourceId: record.instanceId,
      sourceName: record.label,
      providerId: 'vivint',
      name: raw.name,
      streams: raw.streams.map(s => ({ ...s, transport: 'rtsp' as const })),
      capabilities: defaultCapabilities({ cloudHistory: true, pushEvents: true })
    }
  }

  /** Fetches namespaced ProviderCameras for a single Vivint source record. */
  async vivintCamerasFor(instanceId: string): Promise<Camera[]> {
    const rec = this.sources.get(instanceId)
    if (!rec || rec.providerId !== 'vivint' || !rec.enabled) return []
    if (!this.isRecordValid(rec)) {
      if (rec.secrets.refresh || rec.metadata.status !== 'expired') {
        await this.markSourceExpired(rec.instanceId, '30-day Vivint session expired. Renew to reconnect.')
      }
      return []
    }
    const rawCameras = await this.use(client => client.cameras(), rec.instanceId)
    const fresh = this.sources.get(rec.instanceId)
    if (fresh && (fresh.metadata.status !== 'connected' || fresh.metadata.error)) {
      await this.sources.update(rec.instanceId, r => { r.metadata.status = 'connected'; r.metadata.error = '' })
      this.onSourceChanged?.()
    }
    return rawCameras.map(c => this.toProviderCamera(rec, c))
  }

  private sourceVersion(): string {
    return this.vivintSources().map(s => `${s.instanceId}:${s.issuedAt ?? 0}:${s.updatedAt}`).join('|')
  }

  /** True when the local PIN is configured AND at least one valid Vivint source is connected. */
  exists(): boolean {
    return this.appLock.exists() && this.activeVivintRecords().length > 0
  }

  usable(): boolean {
    return this.appLock.usable() && this.activeVivintRecords().length > 0
  }

  hasAnySource(): boolean {
    return this.sources.list().length > 0
  }

  sessionMarker(): string {
    return this.appLock.sessionMarker()
  }

  rememberedUntil(mode: string, hours: number): number {
    return this.appLock.rememberedUntil(mode, hours)
  }

  notificationUntil(): number {
    return this.appLock.notificationUntil()
  }

  /** Earliest Vivint 30-day expiry across active Vivint sources (0 when no active Vivint source). */
  sessionEnd(): number {
    const active = this.activeVivintRecords()
    if (!active.length) return 0
    return Math.min(...active.map(r => (r.issuedAt ?? 0) + SecurityPolicy.SESSION_MS))
  }

  revokeAccess(): void {
    this.inventory = null
    this.appLock.revokeAccess()
  }

  clear(): void {
    this.inventory = null
    this.sources.clearSync()
    this.appLock.clear()
  }

  async saveVivintSource(client: VivintClient, label = 'Vivint', instanceId?: string): Promise<SourceRecord> {
    if (!client.refresh()) throw new SafeError('Vivint did not issue a renewable session. Sign in again.')
    const now = this.now()
    const id = instanceId || `vivint-${randomBytes(6).toString('hex')}`
    const existing = this.sources.get(id)
    const record: SourceRecord = {
      instanceId: id,
      providerId: 'vivint',
      label: label.trim() || existing?.label || 'Vivint',
      enabled: true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      issuedAt: now,
      lastSeenAt: now,
      expiresAt: now + SecurityPolicy.SESSION_MS,
      metadata: {
        ...(existing?.metadata ?? {}),
        status: 'connected',
        error: ''
      },
      secrets: {
        access: client.access() ?? '',
        refresh: client.refresh() ?? '',
        accessUntil: String(client.accessUntil())
      }
    }
    const saved = await this.sources.upsert(record)
    this.inventory = null
    this.onSourceChanged?.()
    return saved
  }

  async renewVivintSource(instanceId: string, client: VivintClient): Promise<SourceRecord> {
    const existing = this.sources.get(instanceId)
    if (!existing || existing.providerId !== 'vivint') throw new SafeError('Vivint source not found.')
    return this.saveVivintSource(client, existing.label, instanceId)
  }

  async markSourceExpired(instanceId: string, detail: string): Promise<void> {
    await this.sources.update(instanceId, rec => {
      rec.secrets = {}
      rec.metadata.status = 'expired'
      rec.metadata.error = detail
    })
    this.inventory = null
    this.onSourceChanged?.()
  }

  async markSourceError(instanceId: string, detail: string): Promise<void> {
    await this.sources.update(instanceId, rec => {
      rec.metadata.status = 'error'
      rec.metadata.error = detail
    })
    this.onSourceChanged?.()
  }

  async removeSource(instanceId: string): Promise<boolean> {
    const removed = await this.sources.remove(instanceId)
    if (removed) {
      this.inventory = null
      this.onSourceChanged?.()
    }
    return removed
  }

  /** Cached camera inventory for popup previews; never blocks behind queued network work on a cache hit. */
  async previewInventory(): Promise<{ cameras: Camera[]; cached: boolean }> {
    const id = this.appLock.sessionMarker()
    if (!id) return { cameras: [], cached: true }
    const ver = this.sourceVersion()
    const cache = this.inventory
    if (cache && cache.session === id && cache.sourceVersion === ver && this.now() < cache.until) {
      return { cameras: [...cache.cameras], cached: true }
    }
    return { cameras: await this.cameraInventory(false), cached: false }
  }

  /**
   * Loads cameras across all active Vivint sources. Returns [] cleanly when zero sources are
   * connected or all cloud sources are expired, without clearing the local AppLockVault.
   */
  cameraInventory(force: boolean): Promise<Camera[]> {
    return this.network.run(async () => {
      const id = this.appLock.sessionMarker()
      if (!id) return []
      const ver = this.sourceVersion()
      const cache = this.inventory
      if (!force && cache && cache.session === id && cache.sourceVersion === ver && this.now() < cache.until) {
        return [...cache.cameras]
      }
      this.inventory = null
      const vivintRecords = this.vivintSources()
      if (!vivintRecords.length) return []

      const combined: Camera[] = []
      const seenKeys = new Set<string>()
      for (const rec of vivintRecords) {
        if (!this.isRecordValid(rec)) {
          if (rec.secrets.refresh || rec.metadata.status !== 'expired') {
            await this.markSourceExpired(rec.instanceId, '30-day Vivint session expired. Renew to reconnect.')
          }
          continue
        }
        try {
          const rawCams = await this.useRecordUnlocked(rec.instanceId, client => client.cameras())
          for (const raw of rawCams) {
            const c = this.toProviderCamera(rec, raw)
            if (seenKeys.has(c.key)) continue
            seenKeys.add(c.key)
            combined.push(c)
          }
          if (rec.metadata.status !== 'connected' || rec.metadata.error) {
            await this.sources.update(rec.instanceId, r => { r.metadata.status = 'connected'; r.metadata.error = '' })
            this.onSourceChanged?.()
          }
        } catch (e) {
          const msg = e instanceof SafeError ? e.message : 'Could not load cameras from Vivint.'
          const latest = this.sources.get(rec.instanceId)
          if (latest && latest.metadata.status !== 'expired') {
            await this.markSourceError(rec.instanceId, msg)
          }
        }
      }
      if (id !== this.appLock.sessionMarker()) throw new SafeError('Session changed. Try again.')
      this.inventory = { session: id, sourceVersion: this.sourceVersion(), until: this.now() + CAMERA_CACHE_MS, cameras: [...combined] }
      return combined
    })
  }

  invalidateCameraInventory(): void { this.inventory = null }

  use<T>(operation: (client: VivintClient) => Promise<T>, instanceId?: string): Promise<T> {
    return this.network.run(() => {
      const target = instanceId
        ? this.sources.get(instanceId)
        : this.activeVivintRecords()[0] ?? null
      if (!target || target.providerId !== 'vivint') throw new SafeError('Connect a Vivint source first.')
      return this.useRecordUnlocked(target.instanceId, operation)
    })
  }

  private async useRecordUnlocked<T>(instanceId: string, operation: (client: VivintClient) => Promise<T>): Promise<T> {
    const marker = this.appLock.sessionMarker()
    if (!marker) throw new SafeError('Unlock the app first.')
    const record = this.sources.get(instanceId)
    if (!record || record.providerId !== 'vivint') throw new SafeError('Vivint source unavailable.')

    const now = this.now()
    const issued = record.issuedAt ?? 0
    const lastSeen = record.lastSeenAt ?? issued
    if (!record.secrets.refresh || !SecurityPolicy.valid(issued, lastSeen, now)) {
      await this.markSourceExpired(instanceId, '30-day Vivint session expired. Renew to reconnect.')
      throw new SafeError('30-day Vivint session expired. Renew this source in Settings.')
    }
    if (now - lastSeen > 60000) {
      await this.sources.update(instanceId, r => { r.lastSeenAt = now })
    }

    const client = new VivintClient()
    try {
      const accessUntil = Number(record.secrets.accessUntil ?? '0') || 0
      client.restore(record.secrets.access ?? '', record.secrets.refresh ?? '', accessUntil)
      if (client.accessUntil() <= this.now() + 60000) {
        try {
          await client.renew()
        } catch {
          // Refresh tokens rotate. Never replay an uncertain refresh; expire only this source.
          await this.markSourceExpired(instanceId, 'Vivint session renewal could not be confirmed. Renew to reconnect.')
          throw new SafeError('Vivint session renewal could not be confirmed. Renew this source in Settings.')
        }
        if (marker !== this.appLock.sessionMarker()) throw new SafeError('Session changed. Try again.')
        await this.sources.update(instanceId, r => {
          r.secrets.access = client.access() ?? ''
          r.secrets.refresh = client.refresh() ?? ''
          r.secrets.accessUntil = String(client.accessUntil())
          r.lastSeenAt = this.now()
          r.metadata.status = 'connected'
          r.metadata.error = ''
        })
      }
      const result = await operation(client)
      if (marker !== this.appLock.sessionMarker()) throw new SafeError('Session changed. Try again.')
      return result
    } finally {
      client.clear()
    }
  }
}
