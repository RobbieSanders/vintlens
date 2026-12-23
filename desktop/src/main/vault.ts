// Encrypted local storage split into:
// 1. AppLockVault  — 6-digit app PIN verifier, lockout counter, and local session ID (zero cloud dependencies).
// 2. SourceVault   — encrypted multi-source account/credential storage with per-source SecretStore isolation.
// 3. SessionVault  — lightweight provider-agnostic wrapper pairing AppLockVault + SourceVault.
// All secrets are encrypted with the OS credential store (Electron safeStorage → Windows DPAPI).
import { pbkdf2, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { SafeError } from './core/errors'
import { Mutex } from './core/mutex'
import type { SecretStore } from './core/provider'
import * as SecurityPolicy from './core/securityPolicy'

const derive = promisify(pbkdf2)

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
  private cache: AppLockData | null | undefined = undefined
  private clearGen = 0

  constructor(private readonly file: string, private readonly box: SecretBox, private readonly now: () => number = Date.now) {}

  exists(): boolean { return existsSync(this.file) }

  private readFromDisk(): AppLockData {
    if (!this.exists()) {
      this.cache = null
      throw new SafeError('Set up a six-digit PIN first.')
    }
    if (!this.box.available()) throw new SafeError('PIN storage unavailable.')
    const plain = this.box.decrypt(readFileSync(this.file))
    const data = JSON.parse(plain) as AppLockData
    if (!data || typeof data.id !== 'string' || typeof data.salt !== 'string' || typeof data.pin !== 'string') {
      throw new SafeError('PIN storage unavailable.')
    }
    this.cache = { ...data }
    return { ...data }
  }

  private read(): AppLockData {
    if (!this.exists()) {
      this.cache = null
      throw new SafeError('Set up a six-digit PIN first.')
    }
    if (this.cache) return { ...this.cache }
    return this.readFromDisk()
  }

  private write(data: AppLockData): void {
    if (!this.box.available()) throw new SafeError('Encryption key unavailable.')
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${randomUUID().slice(0, 8)}.tmp`
    try {
      writeFileSync(temp, this.box.encrypt(JSON.stringify(data)))
      renameSync(temp, this.file)
      this.cache = { ...data }
    } catch {
      try { rmSync(temp, { force: true }) } catch { /* ignore */ }
      throw new SafeError('Could not save encrypted PIN.')
    }
  }

  clear(): void {
    this.clearGen++
    this.cache = null
    try { rmSync(this.file, { force: true }) } catch { /* ignore */ }
    try { rmSync(this.file + '.tmp', { force: true }) } catch { /* ignore */ }
  }

  private current(): AppLockData {
    try {
      return this.read()
    } catch (e) {
      if (e instanceof SafeError) throw e
      // Never silently delete app_lock_vault.bin on transient FS/DPAPI errors while SourceVault remains intact.
      throw new SafeError('PIN storage temporarily unavailable. Try again or reset ArgusView.')
    }
  }

  private static async hash(pin: string, salt: Buffer): Promise<Buffer> {
    return derive(pin, salt, 160000, 32, 'sha256')
  }

  async createPin(pin: string): Promise<number> {
    if (!/^[0-9]{6}$/.test(pin)) throw new SafeError('Choose a six-digit PIN.')
    const salt = randomBytes(24)
    const id = randomBytes(24)
    const gen = this.clearGen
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
      await this.storage.run(() => { if (gen !== this.clearGen) return; this.write(data) })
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
    const gen = this.clearGen
    const until = await this.checkPin(oldPin)
    const salt = randomBytes(24)
    const verifier = await AppLockVault.hash(newPin, salt)
    try {
      await this.storage.run(() => {
        if (gen !== this.clearGen) throw new SafeError('Vault cleared.')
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
    const gen = this.clearGen
    try {
      const d = this.current()
      d.verifiedAt = 0
      d.manualLock = true
      this.cache = { ...d }
      void this.storage.run(() => {
        if (gen !== this.clearGen || !this.exists()) return
        try {
          const latest = this.readFromDisk()
          latest.verifiedAt = 0
          latest.manualLock = true
          this.write(latest)
        } catch { /* best effort */ }
      })
    } catch {
      // Never delete PIN vault on transient revoke error.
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
  private cache: SourceRecord[] | null = null
  private clearGen = 0

  constructor(private readonly file: string, private readonly box: SecretBox, private readonly now: () => number = Date.now) {}

  exists(): boolean { return existsSync(this.file) }

  private readAllFromDisk(): SourceRecord[] {
    if (!this.exists()) {
      this.cache = []
      return []
    }
    if (!this.box.available()) throw new SafeError('Source storage unavailable.')
    const plain = this.box.decrypt(readFileSync(this.file))
    const parsed = JSON.parse(plain) as Partial<SourceVaultData>
    if (!parsed || !Array.isArray(parsed.sources)) throw new SafeError('Source storage unavailable.')
    const list = parsed.sources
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
    this.cache = list.map(cloneSource)
    return list
  }

  private readAll(): SourceRecord[] {
    if (this.cache !== null) return this.cache.map(cloneSource)
    return this.readAllFromDisk()
  }

  private writeAll(sources: SourceRecord[]): void {
    if (!this.box.available()) throw new SafeError('Encryption key unavailable.')
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${randomUUID().slice(0, 8)}.tmp`
    const payload: SourceVaultData = { version: 1, sources }
    try {
      writeFileSync(temp, this.box.encrypt(JSON.stringify(payload)))
      renameSync(temp, this.file)
      this.cache = sources.map(cloneSource)
    } catch {
      try { rmSync(temp, { force: true }) } catch { /* ignore */ }
      throw new SafeError('Could not save encrypted camera sources.')
    }
  }

  list(): SourceRecord[] {
    try { return this.readAll() } catch { return this.cache ? this.cache.map(cloneSource) : [] }
  }

  get(instanceId: string): SourceRecord | null {
    return this.list().find(s => s.instanceId === instanceId) ?? null
  }

  byProvider(providerId: string): SourceRecord[] {
    return this.list().filter(s => s.providerId === providerId)
  }

  upsert(record: SourceRecord): Promise<SourceRecord> {
    const gen = this.clearGen
    return this.storage.run(() => {
      if (gen !== this.clearGen) throw new SafeError('Vault cleared.')
      const all = this.exists() ? this.readAllFromDisk() : []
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
    const gen = this.clearGen
    return this.storage.run(() => {
      if (gen !== this.clearGen) return null
      const all = this.exists() ? this.readAllFromDisk() : []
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
    const gen = this.clearGen
    return this.storage.run(() => {
      if (gen !== this.clearGen) return false
      if (!this.exists()) {
        this.cache = []
        return false
      }
      const all = this.readAllFromDisk()
      const filtered = all.filter(s => s.instanceId !== instanceId)
      if (filtered.length === all.length) return false
      if (filtered.length === 0) this.clearSync()
      else this.writeAll(filtered)
      return true
    })
  }

  clearSync(): void {
    this.clearGen++
    this.cache = []
    try { rmSync(this.file, { force: true }) } catch { /* ignore */ }
    try { rmSync(this.file + '.tmp', { force: true }) } catch { /* ignore */ }
  }

  clear(): Promise<void> {
    this.clearGen++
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

// ---- 4. WebhookSecretVault (DPAPI-encrypted webhook URL & secret header storage) ----

export interface WebhookSecrets {
  url: string
  secret: string
}

export class WebhookSecretVault {
  private cache: WebhookSecrets | null = null

  constructor(private readonly file: string, private readonly box: SecretBox) {}

  get(): WebhookSecrets {
    if (this.cache) return { ...this.cache }
    if (!existsSync(this.file) || !this.box.available()) return { url: '', secret: '' }
    try {
      const parsed = JSON.parse(this.box.decrypt(readFileSync(this.file))) as Partial<WebhookSecrets>
      this.cache = {
        url: typeof parsed?.url === 'string' ? parsed.url : '',
        secret: typeof parsed?.secret === 'string' ? parsed.secret : ''
      }
      return { ...this.cache }
    } catch {
      return { url: '', secret: '' }
    }
  }

  set(patch: Partial<WebhookSecrets>): void {
    const next: WebhookSecrets = {
      url: patch.url !== undefined ? patch.url : this.get().url,
      secret: patch.secret !== undefined ? patch.secret : this.get().secret
    }
    this.cache = { ...next }
    if (!next.url && !next.secret) {
      this.clear()
      return
    }
    if (!this.box.available()) return
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${randomUUID().slice(0, 8)}.tmp`
    try {
      writeFileSync(temp, this.box.encrypt(JSON.stringify(next)))
      renameSync(temp, this.file)
    } catch {
      try { rmSync(temp, { force: true }) } catch { /* ignore */ }
    }
  }

  clear(): void {
    this.cache = { url: '', secret: '' }
    try { rmSync(this.file, { force: true }) } catch { /* ignore */ }
  }
}

// ---- 3. SessionVault (provider-agnostic pairing of AppLockVault + SourceVault) ----

export class SessionVault {
  onSourceChanged: (() => void) | null = null

  constructor(
    readonly appLock: AppLockVault,
    readonly sources: SourceVault,
    private readonly now: () => number = Date.now
  ) {}

  exists(): boolean { return this.appLock.exists() }
  usable(): boolean { return this.appLock.usable() }
  hasAnySource(): boolean { return this.sources.list().length > 0 }
  sessionMarker(): string { return this.appLock.sessionMarker() }
  rememberedUntil(mode: string, hours: number): number { return this.appLock.rememberedUntil(mode, hours) }
  notificationUntil(): number { return this.appLock.notificationUntil() }

  /** Earliest active cloud source expiry timestamp across all expiring sources (0 when none). */
  sessionEnd(): number {
    const now = this.now()
    const expiring = this.sources.list()
      .filter(s => s.enabled && typeof s.expiresAt === 'number' && s.expiresAt > now)
      .map(s => s.expiresAt!)
    return expiring.length ? Math.min(...expiring) : 0
  }

  revokeAccess(): void { this.appLock.revokeAccess() }

  clear(): void {
    this.sources.clearSync()
    this.appLock.clear()
  }

  async markSourceExpired(instanceId: string, detail: string): Promise<void> {
    await this.sources.update(instanceId, rec => {
      rec.secrets = {}
      rec.metadata.status = 'expired'
      rec.metadata.error = detail
    })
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
    if (removed) this.onSourceChanged?.()
    return removed
  }
}
