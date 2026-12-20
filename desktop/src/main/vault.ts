// Port of SessionVault. The session (Vivint tokens + PIN verifier) is encrypted with the OS
// credential store (Electron safeStorage → Windows DPAPI). The Vivint password is never saved.
import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { SafeError } from './core/errors'
import { Mutex } from './core/mutex'
import * as SecurityPolicy from './core/securityPolicy'
import { VivintClient, type Camera } from './core/vivint'

const derive = promisify(pbkdf2)
const CAMERA_CACHE_MS = 5 * 60000

export interface SecretBox {
  available(): boolean
  encrypt(plain: string): Buffer
  decrypt(data: Buffer): string
}

interface VaultData {
  id: string; issued: number; lastSeen: number
  access: string; refresh: string; accessUntil: number
  salt: string; pin: string; failed: number; lockedUntil: number
  verifiedAt?: number; manualLock?: boolean
}

export class SessionVault {
  private readonly storage = new Mutex()
  private readonly network = new Mutex()
  private inventory: { session: string; until: number; cameras: Camera[] } | null = null

  constructor(private readonly file: string, private readonly box: SecretBox, private readonly now: () => number = Date.now) {}

  exists(): boolean { return existsSync(this.file) }

  private read(): VaultData {
    if (!this.exists()) throw new SafeError('Sign in to Vivint again.')
    if (!this.box.available()) throw new SafeError('Session storage unavailable.')
    const plain = this.box.decrypt(readFileSync(this.file))
    const data = JSON.parse(plain) as VaultData
    if (!data || typeof data.id !== 'string' || typeof data.issued !== 'number') throw new SafeError('Session storage unavailable.')
    return data
  }

  private write(data: VaultData): void {
    if (!this.box.available()) throw new SafeError('Session key unavailable.')
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = this.file + '.tmp'
    writeFileSync(temp, this.box.encrypt(JSON.stringify(data)))
    try { renameSync(temp, this.file) } catch { throw new SafeError('Could not save encrypted session.') }
  }

  clear(): void {
    this.inventory = null
    rmSync(this.file, { force: true })
    rmSync(this.file + '.tmp', { force: true })
  }

  private current(): VaultData {
    let data: VaultData
    try { data = this.read() } catch { this.clear(); throw new SafeError('Sign in to Vivint again.') }
    const now = this.now()
    if (!SecurityPolicy.valid(data.issued, data.lastSeen, now)) {
      this.clear()
      throw new SafeError('30-day session expired. Sign in to Vivint again.')
    }
    if (now - data.lastSeen > 60000) { data.lastSeen = now; this.write(data) }
    return data
  }

  private static async hash(pin: string, salt: Buffer): Promise<Buffer> {
    return derive(pin, salt, 160000, 32, 'sha256')
  }

  async enroll(client: VivintClient, pin: string): Promise<void> {
    if (!/^[0-9]{6}$/.test(pin)) throw new SafeError('Choose a six-digit PIN.')
    if (!client.refresh()) throw new SafeError('Vivint did not issue a renewable session. Sign in again.')
    const salt = randomBytes(24), id = randomBytes(24)
    const verifier = await SessionVault.hash(pin, salt)
    try {
      const now = this.now()
      const data: VaultData = {
        id: id.toString('base64'), issued: now, lastSeen: now, access: client.access() ?? '', refresh: client.refresh() ?? '',
        accessUntil: client.accessUntil(), salt: salt.toString('base64'), pin: verifier.toString('base64'), failed: 0, lockedUntil: 0
      }
      await this.storage.run(() => { this.inventory = null; this.write(data) })
    } finally {
      verifier.fill(0)
    }
  }

  /**
   * Restarts the 30-day session with fresh Vivint tokens after a full sign-in, keeping the
   * PIN and session identity (so camera choices tied to the session are preserved).
   */
  renew(client: VivintClient): Promise<number> {
    return this.storage.run(() => {
      if (!client.refresh()) throw new SafeError('Vivint did not issue a renewable session. Sign in again.')
      const d = this.current()
      const now = this.now()
      d.issued = now; d.lastSeen = now
      d.access = client.access() ?? ''; d.refresh = client.refresh() ?? ''; d.accessUntil = client.accessUntil()
      this.inventory = null
      this.write(d)
      return d.issued + SecurityPolicy.SESSION_MS
    })
  }

  checkPin(pin: string): Promise<number> {
    return this.storage.run(async () => {
      const d = this.current()
      const now = this.now()
      if (d.lockedUntil > now) throw new SafeError(`PIN locked. Try again in ${Math.max(1, Math.ceil((d.lockedUntil - now) / 60000))} minute(s).`)
      const supplied = await SessionVault.hash(pin, Buffer.from(d.salt, 'base64'))
      const expected = Buffer.from(d.pin, 'base64')
      let good: boolean
      try { good = supplied.length === expected.length && timingSafeEqual(supplied, expected) } finally { supplied.fill(0) }
      if (!good) {
        const failed = (d.failed || 0) + 1
        if (failed >= 5) {
          d.failed = 0; d.lockedUntil = now + SecurityPolicy.LOCKOUT_MS; this.write(d)
          throw new SafeError('Five incorrect PINs. Locked for five minutes.')
        }
        d.failed = failed; d.lockedUntil = 0; this.write(d)
        throw new SafeError(`Incorrect PIN. ${5 - failed} attempt(s) remaining.`)
      }
      d.failed = 0; d.lockedUntil = 0; d.verifiedAt = now; d.manualLock = false
      this.write(d)
      return d.issued + SecurityPolicy.SESSION_MS
    })
  }

  rememberedUntil(mode: string, hours: number): number {
    try {
      const d = this.current(), now = this.now()
      return SecurityPolicy.rememberedUntil(d.verifiedAt ?? 0, d.issued + SecurityPolicy.SESSION_MS, now, mode, hours, !!d.manualLock || d.lockedUntil > now)
    } catch {
      return 0
    }
  }

  notificationUntil(): number {
    try {
      const d = this.current(), now = this.now()
      return d.manualLock || d.lockedUntil > now ? 0 : d.issued + SecurityPolicy.SESSION_MS
    } catch {
      return 0
    }
  }

  sessionEnd(): number {
    try { return this.current().issued + SecurityPolicy.SESSION_MS } catch { return 0 }
  }

  revokeAccess(): void {
    this.inventory = null
    if (!this.exists()) return
    try {
      const d = this.current()
      d.verifiedAt = 0; d.manualLock = true
      this.write(d)
    } catch {
      this.clear()
    }
  }

  async changePin(oldPin: string, newPin: string): Promise<number> {
    if (!/^[0-9]{6}$/.test(newPin)) throw new SafeError('Choose a six-digit PIN.')
    const expires = await this.checkPin(oldPin)
    const salt = randomBytes(24)
    const verifier = await SessionVault.hash(newPin, salt)
    try {
      await this.storage.run(() => {
        const data = this.current()
        data.salt = salt.toString('base64'); data.pin = verifier.toString('base64'); data.failed = 0; data.lockedUntil = 0
        this.write(data)
      })
    } finally {
      verifier.fill(0)
    }
    return expires
  }

  /** Cached camera inventory for popup previews; never blocks behind queued network work on a cache hit. */
  async previewInventory(): Promise<{ cameras: Camera[]; cached: boolean }> {
    const id = this.current().id
    const cache = this.inventory
    if (cache && cache.session === id && this.now() < cache.until) return { cameras: [...cache.cameras], cached: true }
    return { cameras: await this.cameraInventory(false), cached: false }
  }

  cameraInventory(force: boolean): Promise<Camera[]> {
    return this.network.run(async () => {
      const id = this.current().id
      const cache = this.inventory
      if (!force && cache && cache.session === id && this.now() < cache.until) return [...cache.cameras]
      this.inventory = null
      const fresh = await this.useUnlocked(client => client.cameras())
      if (id !== this.current().id) throw new SafeError('Session changed. Try again.')
      this.inventory = { session: id, until: this.now() + CAMERA_CACHE_MS, cameras: [...fresh] }
      return fresh
    })
  }

  invalidateCameraInventory(): void { this.inventory = null }

  use<T>(operation: (client: VivintClient) => Promise<T>): Promise<T> {
    return this.network.run(() => this.useUnlocked(operation))
  }

  private async useUnlocked<T>(operation: (client: VivintClient) => Promise<T>): Promise<T> {
    const data = this.current()
    const id = data.id
    const client = new VivintClient()
    try {
      client.restore(data.access, data.refresh, data.accessUntil)
      if (client.accessUntil() <= this.now() + 60000) {
        try {
          await client.renew()
        } catch {
          // Refresh tokens rotate. A lost response may mean the old token was consumed;
          // never replay an uncertain refresh.
          if (this.exists() && id === this.sessionMarker()) this.clear()
          throw new SafeError('Vivint session renewal could not be confirmed. Sign in again.')
        }
        const fresh = this.current()
        if (id !== fresh.id) throw new SafeError('Session changed. Try again.')
        fresh.access = client.access() ?? ''; fresh.refresh = client.refresh() ?? ''; fresh.accessUntil = client.accessUntil()
        this.write(fresh)
      }
      const result = await operation(client)
      if (id !== this.current().id) throw new SafeError('Session changed. Try again.')
      return result
    } finally {
      client.clear()
    }
  }

  sessionMarker(): string {
    try { return this.current().id } catch { return '' }
  }

  usable(): boolean {
    try { this.current(); return true } catch { return false }
  }
}
