import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AlertPreferences } from '../src/main/alertPrefs'
import * as AlertLogic from '../src/main/core/alertLogic'
import {
  defaultCapabilities,
  makeCameraKey,
  parseCameraKey,
  type Camera,
  type CameraProvider,
  type ConnectResult,
  type History,
  type Overview,
  type SecretStore
} from '../src/main/core/provider'
import { AppSession } from '../src/main/session'
import { SourceManager } from '../src/main/sources'
import { Store } from '../src/main/store'
import { AppLockVault, SessionVault, SourceVault, type SecretBox } from '../src/main/vault'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'argusview-sources-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function fakeBox(): SecretBox {
  const key = 0x3c
  return {
    available: () => true,
    encrypt: plain => {
      const b = Buffer.from(plain, 'utf8')
      for (let i = 0; i < b.length; i++) b[i] ^= key
      return b
    },
    decrypt: data => {
      const b = Buffer.from(data)
      for (let i = 0; i < b.length; i++) b[i] ^= key
      return b.toString('utf8')
    }
  }
}

function mockProvider(id: string, camerasFor: (instanceId: string, secrets: SecretStore, label?: string) => Promise<Camera[]>): CameraProvider {
  return {
    id,
    name: id.toUpperCase(),
    setupSchema: () => [],
    connect: async (): Promise<ConnectResult> => ({ status: 'connected' }),
    listCameras: camerasFor,
    disconnect: async () => {}
  }
}

describe('Phase 2 namespaced keys & AlertLogic.panel', () => {
  it('parses namespaced keys and ignores legacy numeric keys', () => {
    expect(parseCameraKey('vivint:work-1:12:34')).toEqual({
      providerId: 'vivint',
      instanceId: 'work-1',
      cameraId: '12:34'
    })
    expect(parseCameraKey('rtsp:home:front-driveway')).toEqual({
      providerId: 'rtsp',
      instanceId: 'home',
      cameraId: 'front-driveway'
    })
    expect(parseCameraKey('12:34')).toBeNull()
    expect(parseCameraKey('test')).toBeNull()
  })

  it('extracts consistent panel/source scope for legacy and namespaced keys', () => {
    // Legacy compatibility
    expect(AlertLogic.panel('12:34')).toBe('12')
    expect(AlertLogic.panel('12:1700000000:front door:Doorbell pressed')).toBe('12')
    expect(AlertLogic.panel('test')).toBe('')

    // Namespaced Vivint (panel-scoped within source instance)
    expect(AlertLogic.panel('vivint:work:12:34')).toBe('vivint:work:12')
    expect(AlertLogic.panel('vivint:work:12:34:local-motion:1700000')).toBe('vivint:work:12')
    expect(AlertLogic.panel('vivint:work:12:1700000:front door:Doorbell pressed')).toBe('vivint:work:12')
    expect(AlertLogic.panel('vivint:home:12:34')).toBe('vivint:home:12')

    // Namespaced BYO RTSP / ONVIF / Ring (source-scoped)
    expect(AlertLogic.panel('rtsp:home:front-driveway')).toBe('rtsp:home')
    expect(AlertLogic.panel('rtsp:home:front-driveway:local-motion:1700000')).toBe('rtsp:home')
    expect(AlertLogic.panel('ring:cabin:987654')).toBe('ring:cabin')
  })
})

describe('Phase 2 SourceManager multi-provider aggregation', () => {
  it('aggregates cameras across multiple providers and isolates per-source failures', async () => {
    const dir = makeTempDir()
    const now = Date.now()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'app_lock.bin'), box, () => now)
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), box, () => now)
    const sessionVault = new SessionVault(appLock, sourceVault, () => now)
    const manager = new SourceManager(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    }, () => now)

    await appLock.createPin('123456')

    // Register an RTSP provider (24/7 AI + DVR supported) and a battery cloud provider (no 24/7 AI)
    manager.registerProvider(mockProvider('rtsp', async (instanceId, secrets, label) => [{
      key: makeCameraKey('rtsp', instanceId, 'driveway'),
      sourceId: instanceId,
      sourceName: label ?? 'Home RTSP',
      providerId: 'rtsp',
      name: 'Driveway',
      streams: [{ label: 'HD', transport: 'rtsp', address: 'rtsp://192.168.1.50/hd', username: 'admin', password: secrets.get('pw') ?? '' }],
      capabilities: defaultCapabilities()
    }]))

    manager.registerProvider(mockProvider('ring', async (instanceId, _secrets, label) => {
      if (instanceId === 'ring-broken') throw new Error('Cloud unreachable')
      return [{
        key: makeCameraKey('ring', instanceId, '987654'),
        sourceId: instanceId,
        sourceName: label ?? 'Cabin Ring',
        providerId: 'ring',
        name: 'Cabin Porch',
        streams: [{ label: 'HD', transport: 'webrtc', address: 'webrtc://ring/987654', username: '', password: '' }],
        capabilities: defaultCapabilities({ continuousStream: false, localAiSupported: false, dvrSupported: false, cloudHistory: true, pushEvents: true })
      }]
    }))

    await sourceVault.upsert({
      instanceId: 'home-nvr', providerId: 'rtsp', label: 'Home NVR', enabled: true,
      createdAt: now, updatedAt: now, metadata: {}, secrets: { pw: 'secret1' }
    })
    await sourceVault.upsert({
      instanceId: 'cabin-ring', providerId: 'ring', label: 'Cabin Ring', enabled: true,
      createdAt: now, updatedAt: now, metadata: {}, secrets: {}
    })
    await sourceVault.upsert({
      instanceId: 'ring-broken', providerId: 'ring', label: 'Broken Ring', enabled: true,
      createdAt: now, updatedAt: now, metadata: {}, secrets: {}
    })

    const cameras = await manager.listAllCameras(true)
    expect(cameras).toHaveLength(2)
    expect(cameras.map(c => c.key)).toEqual(['rtsp:home-nvr:driveway', 'ring:cabin-ring:987654'])
    expect(cameras[0].streams[0].password).toBe('secret1')
    expect(cameras[0].capabilities.localAiSupported).toBe(true)
    expect(cameras[1].capabilities.localAiSupported).toBe(false)

    // Broken source is marked with error status without blocking healthy sources
    const broken = manager.listSummaries().find(s => s.instanceId === 'ring-broken')
    expect(broken?.status).toBe('error')

    // Second call hits cache
    const preview = await manager.previewInventory()
    expect(preview.cached).toBe(true)
    expect(preview.cameras).toHaveLength(2)
  })
})

describe('Phase 2 AppSession & AlertPreferences capability / namespaced matching', () => {
  it('matches events by namespaced cameraKey and separates thumbnails by sourceId', () => {
    const session = new AppSession()
    const camWork: Camera = {
      key: 'vivint:work:12:34', sourceId: 'work', sourceName: 'Work Vivint', providerId: 'vivint',
      name: 'Front Door', streams: [], capabilities: defaultCapabilities({ cloudHistory: true, pushEvents: true })
    }
    const camHome: Camera = {
      key: 'vivint:home:12:34', sourceId: 'home', sourceName: 'Home Vivint', providerId: 'vivint',
      name: 'Front Door', streams: [], capabilities: defaultCapabilities({ cloudHistory: true, pushEvents: true })
    }
    session.setCameras([camWork, camHome])

    expect(session.camera('vivint:work:12:34')?.sourceName).toBe('Work Vivint')
    expect(session.camera('vivint:home:12:34')?.sourceName).toBe('Home Vivint')
    // Ambiguous legacy key does not guess wrong when 2 sources share panel:device
    expect(session.camera('12:34')).toBeUndefined()

    const evWork: History = {
      kind: 'Person seen', camera: 'Front Door', time: 1_700_000_000_000, panel: '12', device: '34',
      clip: '', thumbnail: 'https://s3.wasabisys.com/x/a.jpg', storageProvider: 'wasabi',
      clipAuth: '', hdAuth: '', historyId: 'hist-1',
      sourceId: 'work', sourceName: 'Work Vivint', cameraKey: 'vivint:work:12:34'
    }
    const evHome: History = { ...evWork, sourceId: 'home', sourceName: 'Home Vivint', cameraKey: 'vivint:home:12:34' }

    const ov: Overview = {
      arm: 'Armed Stay',
      sourceArms: [
        { sourceId: 'work', sourceName: 'Work Vivint', arm: 'Armed Away' },
        { sourceId: 'home', sourceName: 'Home Vivint', arm: 'Disarmed' }
      ],
      dvr: false,
      historyAvailable: true,
      events: [evWork, evHome]
    }
    const view = session.overview(ov, 'session-1')

    expect(view.sourceArms).toEqual([
      { sourceId: 'work', sourceName: 'Work Vivint', arm: 'Armed Away' },
      { sourceId: 'home', sourceName: 'Home Vivint', arm: 'Disarmed' }
    ])
    expect(view.events).toHaveLength(2)
    expect(view.events[0].id).not.toBe(view.events[1].id)
    expect(view.events[0].sourceName).toBe('Work Vivint')
    expect(view.events[1].sourceName).toBe('Home Vivint')
    expect(view.events[0].playable).toBe(true)
    expect(AppSession.thumbKey(evWork)).not.toBe(AppSession.thumbKey(evHome))
  })

  it('filters Local AI cameras by localAiSupported and allows panel-less RTSP local alerts', () => {
    const dir = makeTempDir()
    const store = new Store(join(dir, 'alerts.json'))
    const opts = new AlertPreferences(store)

    const cameras = [
      { key: 'rtsp:home:driveway', name: 'Driveway', capabilities: defaultCapabilities({ localAiSupported: true }) },
      { key: 'ring:home:porch', name: 'Porch', capabilities: defaultCapabilities({ localAiSupported: false }) }
    ]

    expect(opts.effectiveLocalCameras('sess-1', cameras)).toEqual(['rtsp:home:driveway'])

    // Explicit selection still excludes cameras whose capability says localAiSupported === false
    opts.setLocalMotionCameras(['rtsp:home:driveway', 'ring:home:porch'], 'sess-1')
    expect(opts.effectiveLocalCameras('sess-1', cameras)).toEqual(['rtsp:home:driveway'])

    // Panel-less RTSP local AI alert is permitted even when Disarmed alarm filter is off
    store.setMany({ disarmed: false, person: false })
    const rtspLocalAlert = {
      key: 'rtsp:home:driveway:local-motion:1700000000000',
      camera: 'Driveway',
      kind: 'Person seen',
      arm: 'Disarmed',
      time: Date.now(),
      history: null
    }
    expect(opts.matches(rtspLocalAlert)).toBe(true)
  })

  it('does not mark a source as errored on transient clip/thumbnail failures, only on SESSION_EXPIRED', async () => {
    const dir = makeTempDir()
    const box: SecretBox = {
      available: () => true,
      encrypt: plain => Buffer.from(plain, 'utf8'),
      decrypt: data => data.toString('utf8')
    }
    const appLock = new AppLockVault(join(dir, 'lock.bin'), box)
    await appLock.createPin('123456')
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), box)
    const vault = new SessionVault(appLock, sourceVault)
    const sources = new SourceManager(vault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    })

    let mode: '404' | 'expired' = '404'
    const provider: CameraProvider = {
      id: 'cloud-cam',
      name: 'Cloud Cam',
      setupSchema: () => [],
      connect: async () => ({ status: 'connected' }),
      listCameras: async () => [],
      fetchThumbnail: async () => {
        if (mode === '404') throw new Error('HTTP 404 thumbnail not found')
        throw new Error('SESSION_EXPIRED: Sign in again')
      },
      resolveClipUrl: async () => {
        if (mode === '404') throw new Error('Clip link expired')
        throw new Error('SESSION_EXPIRED: Sign in again')
      },
      disconnect: async () => {}
    }
    sources.registerProvider(provider)
    await sourceVault.upsert({
      instanceId: 'cloud-1',
      providerId: 'cloud-cam',
      label: 'Cloud Cam',
      enabled: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      metadata: { status: 'connected', error: '' },
      secrets: { token: 'abc' }
    })
    const ev: History = {
      kind: 'Person seen', camera: 'Porch', time: Date.now(), panel: '1', device: '2',
      clip: '', thumbnail: 'https://example.com/t.jpg', storageProvider: '', clipAuth: '', hdAuth: '',
      historyId: 'h1', sourceId: 'cloud-1', providerId: 'cloud-cam'
    }

    // Transient thumbnail/clip errors must NOT mark the whole source as 'error'.
    expect(await sources.fetchEventThumbnail(ev)).toBeNull()
    expect(sources.listSummaries()[0].status).toBe('connected')
    await expect(sources.resolveClipUrl(ev)).rejects.toThrow('Clip link expired')
    expect(sources.listSummaries()[0].status).toBe('connected')

    // Explicit SESSION_EXPIRED still marks the source expired cleanly.
    mode = 'expired'
    expect(await sources.fetchEventThumbnail(ev)).toBeNull()
    expect(sources.listSummaries()[0].status).toBe('expired')
  })
})
