import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { selectFfmpegStream, selectStream } from '../src/main/core/provider'
import { validateStreamUrl } from '../src/main/core/streamProbe'
import { SnapshotService } from '../src/main/media/snapshot'
import { WebRtcSessionHub, resolveWhepUrl } from '../src/main/media/webrtcSignaling'
import { PluginManager } from '../src/main/plugins/manager'
import { BridgeProvider, inspectBridge } from '../src/main/providers/bridge'
import { SourceManager } from '../src/main/sources'
import { AppLockVault, SessionVault, SourceVault, type SecretBox } from '../src/main/vault'

const WORKER_SCRIPT = resolve(__dirname, '../src/main/plugins/worker.ts')

const tempDirs: string[] = []
const servers: Server[] = []
const managers: PluginManager[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'argusview-p56-test-'))
  tempDirs.push(dir)
  return dir
}

function fakeBox(): SecretBox {
  const key = 0x71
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

async function startHttpServer(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => handler(req, res, Buffer.concat(chunks).toString('utf8')))
  })
  servers.push(server)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address() as { port: number }
  return `http://127.0.0.1:${addr.port}`
}

afterEach(async () => {
  while (managers.length) managers.pop()!.disposeAll()
  while (servers.length) {
    const s = servers.pop()!
    await new Promise<void>(r => s.close(() => r()))
  }
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('Phase 5: WebRTC signaling proxy (WHEP & plugin SDP) + URL detection', () => {
  it('recognizes WebRTC / WHEP URLs in validateStreamUrl and resolveWhepUrl', () => {
    expect(validateStreamUrl('webrtc://192.168.1.20:1984/api/webrtc?src=front').transport).toBe('webrtc')
    expect(validateStreamUrl('http://192.168.1.20:8889/front/whep').transport).toBe('webrtc')
    expect(validateStreamUrl('https://nvr.local/api/webrtc?src=driveway').transport).toBe('webrtc')
    expect(resolveWhepUrl('webrtc://192.168.1.20:1984/api/webrtc?src=front')).toBe('http://192.168.1.20:1984/api/webrtc?src=front')
    expect(resolveWhepUrl('webrtcs://nvr.local/whep')).toBe('https://nvr.local/whep')
  })

  it('exchanges SDP offer/answer via WHEP with Basic auth and sends HTTP DELETE on close', async () => {
    const seenAuth: string[] = []
    const deletedPaths: string[] = []
    const baseUrl = await startHttpServer((req, res, body) => {
      if (req.method === 'POST' && req.url === '/front/whep') {
        seenAuth.push(req.headers.authorization ?? '')
        if (req.headers.authorization !== 'Basic ' + Buffer.from('cam:pass').toString('base64')) {
          res.writeHead(401)
          res.end('Unauthorized')
          return
        }
        expect(body).toContain('v=0')
        res.writeHead(201, {
          'Content-Type': 'application/sdp',
          Location: '/front/whep/session-42'
        })
        res.end('v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=Answer\r\n')
        return
      }
      if (req.method === 'DELETE' && req.url === '/front/whep/session-42') {
        deletedPaths.push(req.url)
        res.writeHead(200)
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })

    const hub = new WebRtcSessionHub()
    const goodStream = { label: 'HD', transport: 'webrtc' as const, address: `${baseUrl}/front/whep`, username: 'cam', password: 'pass' }

    const res = await hub.offer(goodStream, 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=Offer\r\n', 7)
    expect(res.sdpAnswer).toContain('s=Answer')
    expect(hub.count).toBe(1)
    expect(seenAuth[0]).toBe('Basic ' + Buffer.from('cam:pass').toString('base64'))

    // Wrong credentials return safe auth error
    const badStream = { ...goodStream, password: 'wrong' }
    await expect(hub.offer(badStream, 'v=0\r\ns=Offer\r\n', 7)).rejects.toThrow('authentication failed')

    // Closing owner tears down session and fires WHEP DELETE
    hub.closeOwner(7)
    expect(hub.count).toBe(0)
    await new Promise(r => setTimeout(r, 80))
    expect(deletedPaths).toEqual(['/front/whep/session-42'])
  })

  it('proxies offerWebRtc and fetchSnapshot RPCs across an isolated plugin process', async () => {
    const dir = makeTempDir()
    const staging = join(dir, 'webrtc-plugin')
    mkdirSync(staging, { recursive: true })
    writeFileSync(join(staging, 'manifest.json'), JSON.stringify({
      id: 'cloud-rtc',
      name: 'Cloud RTC',
      version: '1.0.0',
      apiVersion: 1,
      entry: 'index.cjs',
      capabilities: ['webrtc']
    }))
    writeFileSync(join(staging, 'index.cjs'), `
      module.exports = {
        connect: async () => ({ status: 'connected' }),
        listCameras: async () => [],
        offerWebRtc: async (_id, key, sdp) => sdp.replace('Offer', 'PluginAnswer-' + key),
        fetchSnapshot: async () => 'data:image/jpeg;base64,AAAA'
      };
    `)

    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const mgr = new PluginManager(join(dir, 'plugins'), sourceVault, {
      onPluginLoaded: vi.fn(),
      onPluginUnloaded: vi.fn()
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false })
    managers.push(mgr)

    await mgr.installFromFolder(staging)
    const host = mgr.get('cloud-rtc')!
    const ans = await host.offerWebRtc('inst-1', 'cloud-rtc:inst-1:cam1', 'v=0\r\ns=Offer\r\n', sourceVault.secretStore('inst-1'))
    expect(ans).toContain('PluginAnswer-cloud-rtc:inst-1:cam1')

    const snap = await host.fetchSnapshot('inst-1', 'cloud-rtc:inst-1:cam1', sourceVault.secretStore('inst-1'))
    expect(snap).toBe('data:image/jpeg;base64,AAAA')
  })
})

describe('Phase 5: SnapshotService caching & throttling for battery cameras', () => {
  it('caches snapshots within minIntervalMs, supports force refresh, and falls back to last known image', async () => {
    let now = 1_700_000_000_000
    let calls = 0
    const svc = new SnapshotService(() => now)
    const batteryCam = {
      key: 'ring:home:porch', sourceId: 'home', sourceName: 'Home Ring', providerId: 'ring',
      name: 'Porch', streams: [],
      capabilities: { continuousStream: false, localAiSupported: false, dvrSupported: false, audio: true, cloudHistory: true, pushEvents: true }
    }

    const first = await svc.getSnapshot(batteryCam, {
      minIntervalMs: 30000,
      providerSnapshot: async () => { calls++; return 'data:image/jpeg;base64,FIRST' }
    })
    expect(first.image).toBe('data:image/jpeg;base64,FIRST')
    expect(first.cached).toBe(false)
    expect(calls).toBe(1)

    // Within throttle window -> cached hit, battery camera not woken
    now += 10000
    const second = await svc.getSnapshot(batteryCam, {
      minIntervalMs: 30000,
      providerSnapshot: async () => { calls++; return 'data:image/jpeg;base64,SECOND' }
    })
    expect(second.image).toBe('data:image/jpeg;base64,FIRST')
    expect(second.cached).toBe(true)
    expect(calls).toBe(1)

    // Force refresh -> fetches fresh snapshot
    const forced = await svc.getSnapshot(batteryCam, {
      force: true,
      providerSnapshot: async () => { calls++; return 'data:image/jpeg;base64,SECOND' }
    })
    expect(forced.image).toBe('data:image/jpeg;base64,SECOND')
    expect(forced.cached).toBe(false)
    expect(calls).toBe(2)

    // Transient provider failure falls back to last known snapshot instead of blanking
    now += 60000
    const fallback = await svc.getSnapshot(batteryCam, {
      minIntervalMs: 30000,
      providerSnapshot: async () => null
    })
    expect(fallback.image).toBe('data:image/jpeg;base64,SECOND')
    expect(fallback.cached).toBe(true)
  })
})

describe('Phase 6: Stream Bridge provider (go2rtc, Frigate, Home Assistant)', () => {
  it('discovers and connects go2rtc streams with RTSP + WebRTC WHEP descriptors', async () => {
    const baseUrl = await startHttpServer((req, res) => {
      if (req.url === '/api/streams') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ front_door: { producers: [] }, backyard_cam: { producers: [] } }))
        return
      }
      res.writeHead(404); res.end()
    })

    const inspected = await inspectBridge('go2rtc', baseUrl)
    expect(inspected.cameras.map(c => c.id)).toEqual(['backyard_cam', 'front_door'])
    expect(inspected.cameras[1].name).toBe('Front Door')

    const dir = makeTempDir()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'lock.bin'), box)
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), box)
    const sessionVault = new SessionVault(appLock, sourceVault)
    const sources = new SourceManager(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    })
    await appLock.createPin('123456')

    const added = await sources.addBridge({ kind: 'go2rtc', baseUrl, label: 'Home go2rtc', preferWebRtc: true, rtspPort: 8554 })
    expect(added.source.providerId).toBe('bridge')
    expect(added.source.cameraCount).toBe(2)
    expect(added.cameras).toHaveLength(2)

    const rawCams = await sources.listAllCameras(true)
    expect(rawCams[0].streams[0].transport).toBe('webrtc')
    expect(rawCams[0].streams[0].address).toContain('/api/webrtc?src=backyard_cam')
    expect(rawCams[0].streams[1].transport).toBe('rtsp')
    expect(rawCams[0].streams[1].address).toBe('rtsp://127.0.0.1:8554/backyard_cam')
    // When preferWebRtc is true, viewer SD/HD uses WebRTC while FFmpeg pipelines still get RTSP,
    // so Local AI and TimeShift DVR remain supported alongside WebRTC live viewing.
    expect(selectStream(rawCams[0].streams, false)?.transport).toBe('webrtc')
    expect(selectFfmpegStream(rawCams[0].streams, false)?.transport).toBe('rtsp')
    expect(rawCams[0].capabilities.localAiSupported).toBe(true)
    expect(rawCams[0].capabilities.dvrSupported).toBe(true)

    // In-place bridge editing preserves instanceId & camera keys while updating settings
    const editable = sources.getEditableBridge(added.source.instanceId)
    expect(editable.preferWebRtc).toBe(true)
    expect(editable.rtspPort).toBe(8554)
    const updated = await sources.updateBridge({
      instanceId: added.source.instanceId,
      baseUrl,
      label: 'Updated go2rtc',
      rtspPort: 8555,
      preferWebRtc: false
    })
    expect(updated.sources[0].instanceId).toBe(added.source.instanceId)
    expect(updated.sources[0].label).toBe('Updated go2rtc')
    expect(updated.cameras[0].key).toBe(added.cameras[0].key)
    const afterCams = await sources.listAllCameras(true)
    expect(afterCams[0].streams[0].transport).toBe('rtsp')
    expect(afterCams[0].streams[0].address).toBe('rtsp://127.0.0.1:8555/backyard_cam')
  })

  it('uses RTSP for both viewer SD and FFmpeg pipelines when preferWebRtc is false and sends Basic auth on snapshots', async () => {
    const expectedAuth = 'Basic ' + Buffer.from('admin:secret').toString('base64')
    const baseUrl = await startHttpServer((req, res) => {
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401); res.end('Unauthorized'); return
      }
      if (req.url === '/api/streams') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ front_door: { producers: [] } }))
        return
      }
      if (req.url === '/api/frame.jpeg?src=front_door') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' })
        res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
        return
      }
      res.writeHead(404); res.end()
    })

    const dir = makeTempDir()
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const provider = new BridgeProvider(sourceVault)
    const rec = await provider.addBridge({ kind: 'go2rtc', baseUrl, username: 'admin', password: 'secret', preferWebRtc: false })
    const cams = await provider.listCameras(rec.instanceId, sourceVault.secretStore(rec.instanceId), rec.label)
    expect(cams).toHaveLength(1)
    expect(selectStream(cams[0].streams, false)?.transport).toBe('rtsp')
    expect(selectStream(cams[0].streams, true)?.transport).toBe('rtsp')
    expect(selectFfmpegStream(cams[0].streams, false)?.transport).toBe('rtsp')

    const snap = await provider.fetchSnapshot(rec.instanceId, cams[0].key, sourceVault.secretStore(rec.instanceId))
    expect(snap).toMatch(/^data:image\/jpeg;base64,/)
  })

  it('discovers Frigate NVR cameras and fetches latest.jpg snapshots', async () => {
    const baseUrl = await startHttpServer((req, res) => {
      if (req.url === '/api/config') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ cameras: { driveway: {}, garage: {} } }))
        return
      }
      if (req.url === '/api/driveway/latest.jpg') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' })
        res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
        return
      }
      res.writeHead(404); res.end()
    })

    const dir = makeTempDir()
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const provider = new BridgeProvider(sourceVault)
    const rec = await provider.addBridge({ kind: 'frigate', baseUrl, label: 'Frigate' })
    const cams = await provider.listCameras(rec.instanceId, sourceVault.secretStore(rec.instanceId), rec.label)
    expect(cams.map(c => c.name)).toEqual(['Driveway', 'Garage'])
    expect(cams[0].capabilities.localAiSupported).toBe(true)

    const snap = await provider.fetchSnapshot(rec.instanceId, cams[0].key, sourceVault.secretStore(rec.instanceId))
    expect(snap).toMatch(/^data:image\/jpeg;base64,/)
  })

  it('discovers Home Assistant camera.* entities with encrypted Bearer token and on-demand snapshots', async () => {
    const baseUrl = await startHttpServer((req, res) => {
      if (req.headers.authorization !== 'Bearer ha-secret-token') {
        res.writeHead(401); res.end('Unauthorized'); return
      }
      if (req.url === '/api/states') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify([
          { entity_id: 'light.kitchen', attributes: { friendly_name: 'Kitchen Light' } },
          { entity_id: 'camera.ring_front_door', attributes: { friendly_name: 'Ring Front Door' } }
        ]))
        return
      }
      if (req.url === '/api/camera_proxy/camera.ring_front_door') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' })
        res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
        return
      }
      res.writeHead(404); res.end()
    })

    const dir = makeTempDir()
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const provider = new BridgeProvider(sourceVault)
    const rec = await provider.addBridge({ kind: 'homeassistant', baseUrl, token: 'ha-secret-token', label: 'Home Assistant' })

    // Token must live strictly in secrets, never metadata
    expect(JSON.stringify(rec.metadata)).not.toContain('ha-secret-token')
    expect(rec.secrets.token).toBe('ha-secret-token')

    const cams = await provider.listCameras(rec.instanceId, sourceVault.secretStore(rec.instanceId), rec.label)
    expect(cams).toHaveLength(1)
    expect(cams[0].name).toBe('Ring Front Door')
    expect(cams[0].capabilities.continuousStream).toBe(false)

    const snap = await provider.fetchSnapshot(rec.instanceId, cams[0].key, sourceVault.secretStore(rec.instanceId))
    expect(snap).toMatch(/^data:image\/jpeg;base64,/)
  })
})

describe('Phase 6: Plugin SDK harness & standalone Vivint plugin smoke verification', () => {
  it('validates starter-template with plugin-sdk/harness.mjs', async () => {
    const { verifyPlugin } = await import('../plugin-sdk/harness.mjs')
    const starterDir = resolve(__dirname, '../plugin-sdk/starter-template')
    const res = await verifyPlugin(starterDir, {
      mockConfig: { email: 'user@example.com', password: 'pw' }
    })
    expect(res.ok).toBe(true)
    expect(res.manifest.id).toBe('starter-example')
    expect(res.connectResult?.status).toBe('connected')
    expect(res.cameras).toHaveLength(1)
    expect(res.cameras![0].capabilities?.continuousStream).toBe(false)
  })

  it('boots the packed standalone Vivint plugin inside an isolated PluginHost worker when built', async () => {
    const packedDir = resolve(__dirname, '../../plugins/vivint/dist')
    if (!existsSync(join(packedDir, 'manifest.json'))) return

    const dir = makeTempDir()
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const mgr = new PluginManager(join(dir, 'plugins'), sourceVault, {
      onPluginLoaded: vi.fn(),
      onPluginUnloaded: vi.fn()
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false })
    managers.push(mgr)

    const info = await mgr.installFromFolder(packedDir)
    expect(info.id).toBe('vivint')
    expect(info.status).toBe('running')
    expect(info.setupSchema.map(f => f.name)).toEqual(['label', 'email', 'password'])
  })
})
