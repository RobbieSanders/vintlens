import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccessController } from '../src/main/access'
import { defaultCapabilities, makeCameraKey, selectStream } from '../src/main/core/provider'
import * as SecurityPolicy from '../src/main/core/securityPolicy'
import { SourceCoordinator } from '../src/main/sources'
import { Store } from '../src/main/store'
import { AppLockVault, SessionVault, SourceVault, type SecretBox, type SourceRecord } from '../src/main/vault'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'argusview-vault-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

/** Simple deterministic reversible SecretBox for testing DPAPI-encrypted persistence. */
function fakeBox(available = true): SecretBox {
  const key = 0x5a
  return {
    available: () => available,
    encrypt: plain => {
      const buf = Buffer.from(plain, 'utf8')
      for (let i = 0; i < buf.length; i++) buf[i] ^= key
      return buf
    },
    decrypt: data => {
      const buf = Buffer.from(data)
      for (let i = 0; i < buf.length; i++) buf[i] ^= key
      return buf.toString('utf8')
    }
  }
}

describe('provider.ts helpers', () => {
  it('builds sanitized namespaced camera keys', () => {
    expect(makeCameraKey('vivint', 'work-account', '12345:678')).toBe('vivint:work-account:12345:678')
    expect(makeCameraKey('rtsp', 'home/main', 'driveway')).toBe('rtsp:home_main:driveway')
  })

  it('provides sensible default capabilities with overrides', () => {
    const full = defaultCapabilities()
    expect(full.continuousStream).toBe(true)
    expect(full.localAiSupported).toBe(true)
    expect(full.cloudHistory).toBe(false)

    const battery = defaultCapabilities({ continuousStream: false, localAiSupported: false, pushEvents: true })
    expect(battery.continuousStream).toBe(false)
    expect(battery.localAiSupported).toBe(false)
    expect(battery.pushEvents).toBe(true)
  })

  it('selects preferred HD/SD streams', () => {
    const streams = [
      { label: 'HD (without Opus)' },
      { label: 'HD' },
      { label: 'SD' }
    ]
    expect(selectStream(streams, true)?.label).toBe('HD')
    expect(selectStream(streams, false)?.label).toBe('SD')
    expect(selectStream([], true)).toBeNull()
  })
})

describe('AppLockVault (decoupled from Vivint)', () => {
  it('creates, verifies, changes PIN and locks out after 5 wrong attempts with zero sources', async () => {
    const dir = makeTempDir()
    let now = 1_700_000_000_000
    const lock = new AppLockVault(join(dir, 'app_lock_vault.bin'), fakeBox(), () => now)

    expect(lock.exists()).toBe(false)
    expect(lock.usable()).toBe(false)
    expect(lock.sessionMarker()).toBe('')

    await expect(lock.createPin('12345')).rejects.toThrow('six-digit PIN')
    const until = await lock.createPin('123456')
    expect(until).toBe(now + SecurityPolicy.SESSION_MS)
    expect(lock.exists()).toBe(true)
    expect(lock.usable()).toBe(true)
    const marker = lock.sessionMarker()
    expect(marker.length).toBeGreaterThan(10)

    // Still usable well past 30 days (no 30-day Vivint expiry on local PIN!)
    now += 90 * 86400000
    expect(lock.usable()).toBe(true)
    expect(lock.sessionMarker()).toBe(marker)

    // Balanced remembered access works after checkPin
    await lock.checkPin('123456')
    expect(lock.rememberedUntil('balanced', 24)).toBe(now + 24 * 3600000)
    expect(lock.rememberedUntil('strict', 24)).toBe(0)
    expect(lock.rememberedUntil('convenience', 24)).toBe(now + SecurityPolicy.SESSION_MS)

    // Manual lock revokes remembered access until PIN is entered again
    lock.revokeAccess()
    expect(lock.rememberedUntil('balanced', 24)).toBe(0)
    expect(lock.rememberedUntil('convenience', 24)).toBe(0)
    expect(lock.notificationUntil()).toBe(0)

    // Five failed attempts trigger 5-minute lockout
    for (let i = 0; i < 4; i++) {
      await expect(lock.checkPin('000000')).rejects.toThrow(`${4 - i} attempt(s) remaining`)
    }
    await expect(lock.checkPin('000000')).rejects.toThrow('Locked for five minutes')
    await expect(lock.checkPin('123456')).rejects.toThrow('PIN locked')

    // After lockout window passes, PIN works and can be changed
    now += SecurityPolicy.LOCKOUT_MS + 1000
    await lock.changePin('123456', '654321')
    expect(lock.sessionMarker()).toBe(marker)
    await expect(lock.checkPin('123456')).rejects.toThrow('Incorrect PIN')
    await expect(lock.checkPin('654321')).resolves.toBe(now + SecurityPolicy.SESSION_MS)
  })
})

describe('SourceVault (encrypted multi-source storage & SecretStore isolation)', () => {
  it('stores, updates, removes multiple sources and isolates per-source secrets', async () => {
    const dir = makeTempDir()
    let now = 1_700_000_000_000
    const vault = new SourceVault(join(dir, 'sources_vault.bin'), fakeBox(), () => now)

    expect(vault.list()).toEqual([])

    const vivintRec: SourceRecord = {
      instanceId: 'vivint-work',
      providerId: 'vivint',
      label: 'Work Vivint',
      enabled: true,
      createdAt: now,
      updatedAt: now,
      issuedAt: now,
      lastSeenAt: now,
      expiresAt: now + SecurityPolicy.SESSION_MS,
      metadata: { status: 'connected' },
      secrets: { access: 'tok-a', refresh: 'ref-a' }
    }
    const rtspRec: SourceRecord = {
      instanceId: 'rtsp-home',
      providerId: 'rtsp',
      label: 'Home RTSP',
      enabled: true,
      createdAt: now,
      updatedAt: now,
      metadata: { host: '192.168.1.50' },
      secrets: { password: 'cam-secret' }
    }

    await vault.upsert(vivintRec)
    await vault.upsert(rtspRec)

    expect(vault.list()).toHaveLength(2)
    expect(vault.byProvider('vivint')).toHaveLength(1)
    expect(vault.byProvider('rtsp')).toHaveLength(1)

    // Scoped SecretStore can only see and mutate its own instanceId
    const workSecrets = vault.secretStore('vivint-work')
    const homeSecrets = vault.secretStore('rtsp-home')

    expect(workSecrets.get('refresh')).toBe('ref-a')
    expect(workSecrets.get('password')).toBeUndefined()
    expect(homeSecrets.get('password')).toBe('cam-secret')
    expect(homeSecrets.get('refresh')).toBeUndefined()

    now += 1000
    await workSecrets.set('access', 'tok-b')
    expect(vault.get('vivint-work')?.secrets.access).toBe('tok-b')
    expect(vault.get('rtsp-home')?.secrets.password).toBe('cam-secret')

    await homeSecrets.delete('password')
    expect(vault.get('rtsp-home')?.secrets.password).toBeUndefined()
    expect(vault.get('vivint-work')?.secrets.refresh).toBe('ref-a')

    // Removing one source leaves the other intact
    expect(await vault.remove('vivint-work')).toBe(true)
    expect(vault.list().map(s => s.instanceId)).toEqual(['rtsp-home'])
    expect(await vault.remove('missing')).toBe(false)

    // Removing the last source cleans up the vault file
    expect(await vault.remove('rtsp-home')).toBe(true)
    expect(vault.exists()).toBe(false)
  })
})

describe('AccessController + SourceCoordinator (Phase 1 decoupled flows)', () => {
  it('opens dashboard directly after first-launch PIN setup with 0 sources', async () => {
    const dir = makeTempDir()
    const now = Date.now()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'app_lock_vault.bin'), box, () => now)
    const sourceVault = new SourceVault(join(dir, 'sources_vault.bin'), box, () => now)
    const sessionVault = new SessionVault(appLock, sourceVault, () => now)
    const security = new Store(join(dir, 'security.json'))
    const alerts = new Store(join(dir, 'alerts.json'))
    const sent: string[] = []
    const coordinator = new SourceCoordinator(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    }, () => now)

    const access = new AccessController(appLock, security, alerts, {
      loadCameras: force => coordinator.listAllCameras(force),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false,
      clearSources: () => sourceVault.clearSync(),
      clearAlertHistory: vi.fn(),
      disableAlerts: vi.fn(),
      onCamerasLoaded: vi.fn(),
      send: ch => sent.push(ch),
      hideWindow: vi.fn()
    }, () => true)

    // First launch prompts for PIN setup instead of Vivint login
    const initial = await access.entry('')
    expect(initial).toEqual({ state: 'setup-pin', message: '' })

    // Creating a PIN opens the dashboard immediately with 0 cameras and temporary settings access
    const opened = await access.setupPin('246810')
    expect(opened.state).toBe('open')
    if (opened.state === 'open') expect(opened.cameras).toEqual([])
    expect(access.canView()).toBe(true)
    expect(access.canSettings()).toBe(true)

    // Locking and unlocking works with 0 sources
    access.lock('Manual lock')
    expect(sent).toContain('access:expired')
    const afterLock = await access.entry('')
    expect(afterLock.state).toBe('pin')

    const unlocked = await access.unlock('246810')
    expect(unlocked.state).toBe('open')
    if (unlocked.state === 'open') expect(unlocked.cameras).toEqual([])
  })

  it('keeps AppLockVault unlocked when a Vivint source expires and reports per-source status', async () => {
    const dir = makeTempDir()
    let now = 1_700_000_000_000
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'app_lock_vault.bin'), box, () => now)
    const sourceVault = new SourceVault(join(dir, 'sources_vault.bin'), box, () => now)
    const sessionVault = new SessionVault(appLock, sourceVault, () => now)
    const coordinator = new SourceCoordinator(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    }, () => now)

    await appLock.createPin('112233')
    await sourceVault.upsert({
      instanceId: 'vivint-home',
      providerId: 'vivint',
      label: 'Home Vivint',
      enabled: true,
      createdAt: now,
      updatedAt: now,
      issuedAt: now,
      lastSeenAt: now,
      expiresAt: now + SecurityPolicy.SESSION_MS,
      metadata: { status: 'connected' },
      secrets: { access: 'a', refresh: 'r', accessUntil: String(now + 3600000) }
    })

    expect(coordinator.listSummaries()[0].status).toBe('connected')
    expect(coordinator.expiringSources()).toHaveLength(0)

    // Day 28 -> expiring soon (<= 3 days remaining)
    now += 28 * 86400000
    const expiring = coordinator.listSummaries()[0]
    expect(expiring.status).toBe('expiring')
    expect(expiring.daysRemaining).toBe(2)
    expect(coordinator.expiringSources()).toHaveLength(1)

    // Day 31 -> cloud source expired, but AppLockVault stays intact and listAllCameras returns []
    now += 3 * 86400000
    const cams = await coordinator.listAllCameras(true)
    expect(cams).toEqual([])
    expect(appLock.exists()).toBe(true)
    expect(appLock.usable()).toBe(true)
    const expired = coordinator.listSummaries()[0]
    expect(expired.status).toBe('expired')
    expect(sourceVault.get('vivint-home')?.secrets).toEqual({})
  })

  it('removes a single source without affecting AppLockVault, while signOut resets everything', async () => {
    const dir = makeTempDir()
    const now = Date.now()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'app_lock_vault.bin'), box, () => now)
    const sourceVault = new SourceVault(join(dir, 'sources_vault.bin'), box, () => now)
    const sessionVault = new SessionVault(appLock, sourceVault, () => now)
    const security = new Store(join(dir, 'security.json'))
    const alerts = new Store(join(dir, 'alerts.json'))
    const coordinator = new SourceCoordinator(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    }, () => now)

    const access = new AccessController(appLock, security, alerts, {
      loadCameras: force => coordinator.listAllCameras(force),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false,
      clearSources: () => sourceVault.clearSync(),
      clearAlertHistory: vi.fn(),
      disableAlerts: vi.fn(),
      onCamerasLoaded: vi.fn(),
      send: vi.fn(),
      hideWindow: vi.fn()
    }, () => true)

    await access.setupPin('123456')
    await sourceVault.upsert({
      instanceId: 'vivint-a',
      providerId: 'vivint',
      label: 'Home Vivint',
      enabled: true,
      createdAt: now,
      updatedAt: now,
      issuedAt: now,
      lastSeenAt: now,
      expiresAt: now + SecurityPolicy.SESSION_MS,
      metadata: { status: 'connected' },
      secrets: { access: 'a', refresh: 'r', accessUntil: String(now + 3600000) }
    })
    await sourceVault.upsert({
      instanceId: 'rtsp-b',
      providerId: 'rtsp',
      label: 'Garage RTSP',
      enabled: true,
      createdAt: now,
      updatedAt: now,
      metadata: { status: 'connected' },
      secrets: { password: 'pw' }
    })

    // Removing one source keeps AppLockVault and the other source intact
    const afterRemove = await coordinator.remove('vivint-a')
    expect(afterRemove.sources.map(s => s.instanceId)).toEqual(['rtsp-b'])
    expect(appLock.exists()).toBe(true)
    expect(access.canView()).toBe(true)

    // Full app reset (signOut) wipes both AppLockVault and SourceVault
    access.signOut()
    expect(appLock.exists()).toBe(false)
    expect(sourceVault.list()).toEqual([])
    expect(await access.entry('')).toEqual({ state: 'setup-pin', message: '' })
  })

  it('never deletes app_lock_vault.bin on transient SecretBox unavailability (prevents PIN bypass)', async () => {
    const dir = makeTempDir()
    let available = true
    const flakyBox: SecretBox = {
      available: () => available,
      encrypt: plain => fakeBox().encrypt(plain),
      decrypt: data => fakeBox().decrypt(data)
    }
    const lock = new AppLockVault(join(dir, 'app_lock_vault.bin'), flakyBox)
    await lock.createPin('123456')
    expect(lock.exists()).toBe(true)

    // Fresh instance with transiently unavailable DPAPI must NOT wipe the vault file
    available = false
    const reloaded = new AppLockVault(join(dir, 'app_lock_vault.bin'), flakyBox)
    await expect(reloaded.checkPin('123456')).rejects.toThrow('unavailable')
    expect(reloaded.exists()).toBe(true)

    // Once DPAPI recovers, the original PIN still unlocks cleanly
    available = true
    await expect(reloaded.checkPin('123456')).resolves.toBeGreaterThan(Date.now())
  })
})
