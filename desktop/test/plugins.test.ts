import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseCommunityCatalog } from '../src/main/plugins/catalog'
import { extractPluginIntentFromArgv, parsePluginIntent } from '../src/main/plugins/deepLink'
import { PluginHost, safeWorkerEnv } from '../src/main/plugins/host'
import { PluginManager, extractZipSafely, isPrivateOrLoopbackHost } from '../src/main/plugins/manager'
import { validateManifest } from '../src/main/plugins/protocol'
import { SourceManager } from '../src/main/sources'
import { AppLockVault, SessionVault, SourceVault, type SecretBox } from '../src/main/vault'

const WORKER_SCRIPT = resolve(__dirname, '../src/main/plugins/worker.ts')

const tempDirs: string[] = []
const activeHosts: PluginHost[] = []
const activeManagers: PluginManager[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'argusview-plugin-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (activeHosts.length) activeHosts.pop()!.dispose()
  while (activeManagers.length) activeManagers.pop()!.disposeAll()
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function fakeBox(): SecretBox {
  const key = 0x42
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

/** Builds a minimal valid uncompressed/deflated .zip buffer in memory for testing. */
function makeZip(entries: Array<{ name: string; content: string | Buffer; deflate?: boolean; spoofUncompressedSize?: number }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const raw = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8')
    const data = entry.deflate ? deflateRawSync(raw) : raw
    const method = entry.deflate ? 8 : 0
    const declaredSize = entry.spoofUncompressedSize ?? raw.length

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(declaredSize, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(declaredSize, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)

    localParts.push(local, data)
    centralParts.push(central)
    offset += local.length + data.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

function writeSamplePlugin(dir: string, id = 'demo-cloud', extraScript = ''): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    id,
    name: 'Demo Cloud',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'index.cjs',
    description: 'Sample isolated test plugin',
    author: '@test',
    capabilities: ['rtsp', 'history']
  }))
  writeFileSync(join(dir, 'index.cjs'), `
    let pendingToken = '';
    module.exports = {
      setupSchema() {
        return [
          { name: 'email', type: 'email', label: 'Email', required: true },
          { name: 'password', type: 'password', label: 'Password', required: true, secret: true }
        ];
      },
      async connect(instanceId, config, secrets) {
        if (config.email === 'crash@test') process.exit(7);
        if (config.email === 'mfa@test') {
          pendingToken = 'tok-' + config.password;
          return { status: 'mfa_required', prompt: 'Enter 6-digit SMS code' };
        }
        await secrets.set('token', 'tok-' + config.password);
        return { status: 'connected', metadata: { account: config.email } };
      },
      async verify(instanceId, code, secrets) {
        if (code !== '123456') return { status: 'error', message: 'Invalid code' };
        await secrets.set('token', pendingToken);
        return { status: 'connected' };
      },
      async listCameras(instanceId, secrets, label) {
        const token = secrets.get('token') || '';
        return [{
          key: 'front-porch',
          name: 'Front Porch',
          sourceName: label || 'Demo Cloud',
          streams: [{ label: 'HD', transport: 'rtsp', address: 'rtsp://192.168.1.99/hd', username: 'u', password: token }],
          capabilities: { continuousStream: true, localAiSupported: true, dvrSupported: true, audio: true, cloudHistory: false, pushEvents: false }
        }];
      },
      async disconnect() {}
      ${extraScript}
    };
  `)
}

describe('Phase 4 plugin manifest & safe ZIP extraction', () => {
  it('preserves OS DNS/TLS env vars in safeWorkerEnv while stripping parent secrets', () => {
    process.env.ARGUS_TEST_SECRET = 'do-not-leak'
    try {
      const env = safeWorkerEnv('production')
      expect(env.ARGUS_TEST_SECRET).toBeUndefined()
      if (process.platform === 'win32') {
        expect(env.SystemRoot || env.SYSTEMROOT || env.WINDIR || env.windir).toBeTruthy()
      }
    } finally {
      delete process.env.ARGUS_TEST_SECRET
    }
  })

  it('validates manifests and rejects reserved IDs and path-escaping entries', () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'index.js'), 'module.exports = {}')

    const valid = validateManifest({
      id: 'ring-unofficial',
      name: 'Ring',
      version: '1.2.3',
      apiVersion: 1,
      entry: 'index.js',
      capabilities: ['webrtc', 'pushEvents', 'invalid-ignored']
    }, dir)
    expect(valid.id).toBe('ring-unofficial')
    expect(valid.capabilities).toEqual(['webrtc', 'pushEvents'])

    expect(() => validateManifest({ id: 'rtsp', name: 'RTSP', version: '1.0.0', apiVersion: 1, entry: 'index.js' }, dir)).toThrow('reserved')
    expect(() => validateManifest({ id: 'bad', name: 'Bad', version: '1.0.0', apiVersion: 2, entry: 'index.js' }, dir)).toThrow('apiVersion')
    expect(() => validateManifest({ id: 'escape', name: 'Esc', version: '1.0.0', apiVersion: 1, entry: '../outside.js' }, dir)).toThrow('escapes')
  })

  it('extracts valid .zip archives and blocks Zip-Slip path traversal', () => {
    const dest = makeTempDir()
    const goodZip = makeZip([
      { name: 'plugin/manifest.json', content: '{"id":"demo"}', deflate: true },
      { name: 'plugin/index.cjs', content: 'module.exports = {}', deflate: false }
    ])
    extractZipSafely(goodZip, dest)
    expect(() => extractZipSafely(makeZip([{ name: '../evil.txt', content: 'nope' }]), makeTempDir())).toThrow('path traversal')
  })

  it('enforces the 60 MB limit against actual inflated bytes even when ZIP header uncompressedSize is spoofed', () => {
    // 61 MB of zeros compresses to ~60 KB with DEFLATE, while the header claims only 16 bytes.
    const bomb = makeZip([
      { name: 'bomb.bin', content: Buffer.alloc(61 * 1024 * 1024), deflate: true, spoofUncompressedSize: 16 }
    ])
    expect(() => extractZipSafely(bomb, makeTempDir())).toThrow('maximum allowed size')

    // Multi-entry cumulative inflated bytes must also be tracked by actual data.length.
    const twoSmallSpoofed = makeZip([
      { name: 'a.bin', content: Buffer.alloc(400, 65), deflate: true, spoofUncompressedSize: 10 },
      { name: 'b.bin', content: Buffer.alloc(400, 66), deflate: true, spoofUncompressedSize: 10 }
    ])
    expect(() => extractZipSafely(twoSmallSpoofed, makeTempDir(), 500)).toThrow('maximum allowed size')
  })

  it('classifies private, link-local, and loopback IPv4/IPv6 hostnames accurately', () => {
    for (const host of [
      'localhost', 'LOCALHOST.', 'sub.localhost', '0.0.0.0',
      '127.0.0.1', '127.255.255.254', '10.0.0.1', '192.168.1.10',
      '172.16.0.1', '172.31.255.254', '169.254.169.254',
      '::1', '[::1]', '::', 'fc00::1', 'fd12:3456:789a::1',
      'fe80::1', '[fe80::1%eth0]', 'febf::1',
      '::ffff:127.0.0.1', '[::ffff:7f00:1]', '[::ffff:10.0.0.1]',
      '[::ffff:169.254.169.254]', '[::ffff:192.168.1.5]', '[::ffff:172.20.0.1]'
    ]) {
      expect(isPrivateOrLoopbackHost(host), `expected private/loopback: ${host}`).toBe(true)
    }

    for (const host of [
      'github.com', 'objects.githubusercontent.com',
      '1.1.1.1', '8.8.8.8', '172.15.255.255', '172.32.0.1', '192.167.1.1',
      '2606:4700:4700::1111', '[2606:4700:4700::1111]', '[::ffff:1.1.1.1]'
    ]) {
      expect(isPrivateOrLoopbackHost(host), `expected public: ${host}`).toBe(false)
    }
  })

  it('parses argusview://install-plugin deep links and local .avplugin files while rejecting unsafe targets', () => {
    const deep = parsePluginIntent('argusview://install-plugin?url=https%3A%2F%2Fgithub.com%2Forg%2Frepo%2Freleases%2Fdownload%2Fv1%2Fmy-cam.avplugin')
    expect(deep).toEqual({
      kind: 'url',
      url: 'https://github.com/org/repo/releases/download/v1/my-cam.avplugin',
      host: 'github.com',
      filename: 'my-cam.avplugin'
    })

    const upper = parsePluginIntent('ARGUSVIEW://INSTALL-PLUGIN/?url=https://example.com/My%20Plugin.zip')
    expect(upper).toEqual({
      kind: 'url',
      url: 'https://example.com/My%20Plugin.zip',
      host: 'example.com',
      filename: 'My Plugin.zip'
    })

    const localWin = parsePluginIntent('"C:\\Users\\demo\\Downloads\\connector.avplugin"')
    expect(localWin).toEqual({
      kind: 'file',
      path: 'C:\\Users\\demo\\Downloads\\connector.avplugin',
      filename: 'connector.avplugin'
    })

    const localPosix = parsePluginIntent('/tmp/community-cam.AVPLUGIN')
    expect(localPosix).toEqual({
      kind: 'file',
      path: '/tmp/community-cam.AVPLUGIN',
      filename: 'community-cam.AVPLUGIN'
    })

    // Unsafe or unrelated inputs must return null
    expect(parsePluginIntent('argusview://other?url=https://github.com/a.zip')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin?url=http://github.com/a.zip')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin?url=file:///C:/a.avplugin')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin?url=https://127.0.0.1/a.avplugin')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin?url=https://localhost/a.avplugin')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin?url=https://169.254.169.254/a.avplugin')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin?url=https://[::1]/a.avplugin')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin?url=https://[fe80::1]/a.avplugin')).toBeNull()
    expect(parsePluginIntent('argusview://install-plugin?url=https://[fd00::1]/a.avplugin')).toBeNull()
    expect(parsePluginIntent('http://example.com/plugin.avplugin')).toBeNull()
    expect(parsePluginIntent('--flag=foo.avplugin')).toBeNull()
    expect(parsePluginIntent('C:\\Users\\demo\\Downloads\\archive.zip')).toBeNull()
    expect(parsePluginIntent('.avplugin')).toBeNull()

    // argv scanning skips executable at index 0 and flags
    expect(extractPluginIntentFromArgv([
      'C:\\Program Files\\ArgusView\\ArgusView.exe',
      '--allow-file-access',
      'C:\\Users\\demo\\Downloads\\cam.avplugin'
    ])).toEqual({
      kind: 'file',
      path: 'C:\\Users\\demo\\Downloads\\cam.avplugin',
      filename: 'cam.avplugin'
    })
    expect(extractPluginIntentFromArgv(['C:\\ignored.avplugin', '--background'])).toBeNull()
  })
})

describe('Phase 4 PluginHost process isolation & PluginManager lifecycle', () => {
  it('runs a plugin in a child process with declarative schema, 2FA, scoped DPAPI secrets, and crash resilience', async () => {
    const dir = makeTempDir()
    const pluginsDir = join(dir, 'plugins')
    const stagingDir = join(dir, 'staging-demo')
    writeSamplePlugin(stagingDir, 'demo-cloud')

    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const loaded: string[] = []
    const unloaded: string[] = []
    const manager = new PluginManager(pluginsDir, sourceVault, {
      onPluginLoaded: host => loaded.push(host.id),
      onPluginUnloaded: id => unloaded.push(id)
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false, rpcTimeoutMs: 10000 })
    activeManagers.push(manager)

    // Install from folder
    const info = await manager.installFromFolder(stagingDir)
    expect(info.id).toBe('demo-cloud')
    expect(info.status).toBe('running')
    expect(info.setupSchema.map(f => f.name)).toEqual(['email', 'password'])
    expect(loaded).toEqual(['demo-cloud'])

    const host = manager.get('demo-cloud')!
    const now = Date.now()
    await sourceVault.upsert({
      instanceId: 'demo-1', providerId: 'demo-cloud', label: 'My Demo', enabled: true,
      createdAt: now, updatedAt: now, metadata: {}, secrets: {}
    })

    // Interactive MFA flow writes token back to SourceVault via scoped secret RPC
    const step1 = await host.connect('demo-1', { email: 'mfa@test', password: 'pw1' }, sourceVault.secretStore('demo-1'))
    expect(step1).toEqual({ status: 'mfa_required', prompt: 'Enter 6-digit SMS code' })

    const step2 = await host.verify('demo-1', '123456', sourceVault.secretStore('demo-1'))
    expect(step2).toEqual({ status: 'connected' })
    expect(sourceVault.get('demo-1')?.secrets.token).toBe('tok-pw1')

    // Cameras returned by plugin are automatically namespaced by the core host
    const cams = await host.listCameras('demo-1', sourceVault.secretStore('demo-1'), 'My Demo')
    expect(cams).toHaveLength(1)
    expect(cams[0].key).toBe('demo-cloud:demo-1:front-porch')
    expect(cams[0].providerId).toBe('demo-cloud')
    expect(cams[0].sourceName).toBe('My Demo')
    expect(cams[0].streams[0].password).toBe('tok-pw1')

    // Plugin crash rejects only that RPC cleanly and auto-restarts on the next call!
    await expect(host.connect('demo-1', { email: 'crash@test', password: 'x' }, sourceVault.secretStore('demo-1'))).rejects.toThrow('stopped unexpectedly')
    expect(host.status).toBe('crashed')

    const recovered = await host.listCameras('demo-1', sourceVault.secretStore('demo-1'), 'My Demo')
    expect(recovered).toHaveLength(1)
    expect(host.status).toBe('running')

    // Uninstall stops worker, cleans up folder, and removes associated SourceVault records
    expect(await manager.uninstall('demo-cloud')).toBe(true)
    expect(unloaded).toEqual(['demo-cloud'])
    expect(manager.list()).toEqual([])
    expect(sourceVault.byProvider('demo-cloud')).toEqual([])
    // Built-in providers cannot be uninstalled through PluginManager
    expect(await manager.uninstall('rtsp')).toBe(false)
  })

  it('isolates concurrent per-call secret stores during renewal and syncs rotated secrets to push subscribers', async () => {
    const dir = makeTempDir()
    const stagingDir = join(dir, 'staging-sync')
    mkdirSync(stagingDir, { recursive: true })
    writeFileSync(join(stagingDir, 'manifest.json'), JSON.stringify({
      id: 'sync-cloud',
      name: 'Sync Cloud',
      version: '1.0.0',
      apiVersion: 1,
      entry: 'index.cjs',
      capabilities: ['rtsp', 'pushEvents']
    }))
    writeFileSync(join(stagingDir, 'index.cjs'), `
      let subSecrets = null;
      let subEmitter = null;
      module.exports = {
        async connect(instanceId, config, secrets) {
          await new Promise(r => setTimeout(r, 60));
          await secrets.set('token', config.nextToken || 'tok-initial');
          return { status: 'connected' };
        },
        async listCameras(instanceId, secrets) {
          return [{
            key: 'cam1',
            name: 'Cam 1',
            streams: [{ label: 'HD', transport: 'rtsp', address: 'rtsp://192.168.1.99/hd', username: 'u', password: secrets.get('token') || '' }]
          }];
        },
        async subscribeEvents(instanceId, secrets, emitter) {
          subSecrets = secrets;
          subEmitter = emitter;
        },
        async fetchSnapshot() {
          // Emit the token currently visible to the long-lived push subscriber
          if (subEmitter && subSecrets) subEmitter.onStatus('token=' + (subSecrets.get('token') || ''));
          return null;
        },
        async disconnect() {}
      };
    `)

    const now = Date.now()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'lock.bin'), box, () => now)
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), box, () => now)
    const sessionVault = new SessionVault(appLock, sourceVault, () => now)
    const sources = new SourceManager(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    }, () => now)
    await appLock.createPin('123456')

    const manager = new PluginManager(join(dir, 'plugins'), sourceVault, {
      onPluginLoaded: host => sources.registerProvider(host),
      onPluginUnloaded: id => sources.unregisterProvider(id)
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false })
    activeManagers.push(manager)

    await manager.installFromFolder(stagingDir)
    const initial = await sources.connectPluginSource('sync-cloud', { nextToken: 'tok-v1' }, 'Sync Account')
    expect(initial.status).toBe('connected')
    if (initial.status !== 'connected') return
    const instanceId = initial.source.instanceId

    const seenStatus: string[] = []
    const unsub = await sources.subscribePushForSource(instanceId, {
      onAlert: () => {},
      onCameraHint: () => {},
      onStatus: s => seenStatus.push(s)
    })

    // Overlap renewPluginSource (staging store) with a concurrent listCameras (vault store)
    const host = manager.get('sync-cloud')!
    const [renewRes, concurrentCams] = await Promise.all([
      sources.renewPluginSource(instanceId, { nextToken: 'tok-v2' }),
      host.listCameras(instanceId, sourceVault.secretStore(instanceId))
    ])
    expect(renewRes.status).toBe('connected')
    expect(concurrentCams).toHaveLength(1)
    // Staging store must not have been clobbered by concurrent listCameras
    expect(sourceVault.get(instanceId)?.secrets.token).toBe('tok-v2')

    // Long-lived push subscriber must now observe the rotated token 'tok-v2'
    await host.fetchSnapshot(instanceId, 'sync-cloud:' + instanceId + ':cam1', sourceVault.secretStore(instanceId))
    await new Promise(r => setTimeout(r, 30))
    expect(seenStatus).toContain('token=tok-v2')

    unsub()
    expect(await sources.removeByProvider('sync-cloud')).toBe(1)
    expect(sourceVault.byProvider('sync-cloud')).toEqual([])
  })

  it('installs a plugin cleanly from both .zip and .avplugin packages', async () => {
    const dir = makeTempDir()
    const zipBuf = makeZip([
      {
        name: 'zip-cam/manifest.json',
        content: JSON.stringify({ id: 'zip-cam', name: 'Zip Cam', version: '0.1.0', apiVersion: 1, entry: 'index.cjs', capabilities: ['rtsp'] }),
        deflate: true
      },
      {
        name: 'zip-cam/index.cjs',
        content: 'module.exports = { setupSchema: () => [{ name: "host", type: "text", label: "Host" }], connect: async () => ({ status: "connected" }), listCameras: async () => [] };',
        deflate: true
      }
    ])
    const zipPath = join(dir, 'sample-plugin.zip')
    const avpluginPath = join(dir, 'sample-plugin.avplugin')
    const badPath = join(dir, 'sample-plugin.txt')
    writeFileSync(zipPath, zipBuf)
    writeFileSync(avpluginPath, zipBuf)
    writeFileSync(badPath, zipBuf)

    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const manager = new PluginManager(join(dir, 'plugins'), sourceVault, {
      onPluginLoaded: vi.fn(),
      onPluginUnloaded: vi.fn()
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false })
    activeManagers.push(manager)

    const installedZip = await manager.installFromZip(zipPath)
    expect(installedZip.id).toBe('zip-cam')
    expect(installedZip.status).toBe('running')
    expect(installedZip.setupSchema).toHaveLength(1)

    const installedAv = await manager.installFromZip(avpluginPath)
    expect(installedAv.id).toBe('zip-cam')
    expect(installedAv.status).toBe('running')

    await expect(manager.installFromZip(badPath)).rejects.toThrow('.avplugin or .zip')
  })

  it('re-validates redirected URLs in installFromUrl against private/loopback IPv4 & IPv6 hosts', async () => {
    const dir = makeTempDir()
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const manager = new PluginManager(join(dir, 'plugins'), sourceVault, {
      onPluginLoaded: vi.fn(),
      onPluginUnloaded: vi.fn()
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false })
    activeManagers.push(manager)

    const pluginBytes = makeZip([
      {
        name: 'url-cam/manifest.json',
        content: JSON.stringify({ id: 'url-cam', name: 'URL Cam', version: '1.0.0', apiVersion: 1, entry: 'index.cjs', capabilities: ['rtsp'] }),
        deflate: true
      },
      {
        name: 'url-cam/index.cjs',
        content: 'module.exports = { setupSchema: () => [], connect: async () => ({ status: "connected" }), listCameras: async () => [] };',
        deflate: true
      }
    ])

    const makeMockResponse = (finalUrl: string, bodyBytes: Buffer = pluginBytes): Response => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(bodyBytes))
          controller.close()
        }
      })
      const resp = new Response(stream, { status: 200, headers: { 'content-length': String(bodyBytes.length) } })
      Object.defineProperty(resp, 'url', { value: finalUrl })
      return resp
    }

    const blockedRedirects = [
      'https://localhost/evil.zip',
      'https://127.0.0.1/evil.zip',
      'https://10.0.0.5/evil.zip',
      'https://192.168.1.20/evil.zip',
      'https://172.16.4.2/evil.zip',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/evil.zip',
      'https://[fc00::1]/evil.zip',
      'https://[fe80::1]/evil.zip',
      'https://[::ffff:127.0.0.1]/evil.zip'
    ]
    for (const target of blockedRedirects) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeMockResponse(target))
      await expect(manager.installFromUrl('https://github.com/org/repo/releases/download/v1/cam.avplugin')).rejects.toThrow('private or local network')
    }

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeMockResponse('http://cdn.example.com/cam.avplugin'))
    await expect(manager.installFromUrl('https://github.com/org/repo/releases/download/v1/cam.avplugin')).rejects.toThrow('insecure URL')

    // Public HTTPS redirect succeeds cleanly (and verifies SHA-256 when provided)
    const validSha = createHash('sha256').update(pluginBytes).digest('hex')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeMockResponse('https://objects.githubusercontent.com/assets/url-cam.avplugin'))
    await expect(manager.installFromUrl('https://github.com/org/repo/releases/download/v1/url-cam.avplugin', '0'.repeat(64))).rejects.toThrow('SHA-256 mismatch')

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeMockResponse('https://objects.githubusercontent.com/assets/url-cam.avplugin'))
    const installed = await manager.installFromUrl('https://github.com/org/repo/releases/download/v1/url-cam.avplugin', validSha)
    expect(installed.id).toBe('url-cam')
    expect(installed.status).toBe('running')
  })

  it('validates and normalizes community catalog entries while filtering unsafe URLs', () => {
    const base = 'https://plugins.example.com'
    const sha = 'a'.repeat(64)
    const res = parseCommunityCatalog({
      plugins: [
        {
          id: 'valid-cam',
          name: 'Valid Cam',
          brand: 'Valid',
          version: '1.2.3',
          author: '@dev',
          summary: 'Works great',
          tags: ['LAN', 'HD'],
          downloadUrl: './downloads/valid.avplugin',
          sha256: sha,
          repoUrl: 'https://github.com/dev/valid-cam',
          unofficial: true
        },
        {
          id: 'valid-cam',
          name: 'Duplicate ID',
          version: '2.0.0',
          summary: 'Should be skipped',
          downloadUrl: 'https://example.com/dup.avplugin'
        },
        {
          id: 'insecure-cam',
          name: 'Insecure',
          version: '1.0.0',
          summary: 'HTTP should be rejected',
          downloadUrl: 'http://example.com/insecure.avplugin'
        },
        {
          id: 'private-cam',
          name: 'Private',
          version: '1.0.0',
          summary: 'Private host should be rejected',
          downloadUrl: 'https://192.168.1.5/evil.avplugin'
        }
      ]
    }, base)

    expect(res.sourceUrl).toBe(base)
    expect(res.plugins).toHaveLength(1)
    expect(res.plugins[0]).toEqual({
      id: 'valid-cam',
      name: 'Valid Cam',
      brand: 'Valid',
      version: '1.2.3',
      author: '@dev',
      summary: 'Works great',
      tags: ['LAN', 'HD'],
      downloadUrl: 'https://plugins.example.com/downloads/valid.avplugin',
      sha256: sha,
      repoUrl: 'https://github.com/dev/valid-cam',
      unofficial: true
    })
  })

  it('connects and verifies a declarative plugin end-to-end through SourceManager without orphan records on failure', async () => {
    const dir = makeTempDir()
    const stagingDir = join(dir, 'staging-ring')
    writeSamplePlugin(stagingDir, 'ring-community')

    const now = Date.now()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'lock.bin'), box, () => now)
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), box, () => now)
    const sessionVault = new SessionVault(appLock, sourceVault, () => now)
    const sources = new SourceManager(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    }, () => now)
    await appLock.createPin('123456')

    const manager = new PluginManager(join(dir, 'plugins'), sourceVault, {
      onPluginLoaded: host => sources.registerProvider(host),
      onPluginUnloaded: id => sources.unregisterProvider(id)
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false })
    activeManagers.push(manager)

    await manager.installFromFolder(stagingDir)

    // Start MFA flow -> no source written to vault yet!
    const mfa = await sources.connectPluginSource('ring-community', { email: 'mfa@test', password: 'pw9' }, 'Home Ring')
    expect(mfa).toEqual({ status: 'mfa_required', prompt: 'Enter 6-digit SMS code' })
    expect(sourceVault.list()).toHaveLength(0)

    // Wrong verification code fails cleanly with zero orphan source records,
    // and keeps the pending MFA session alive so the user can retry the code without re-logging in
    await expect(sources.verifyPluginSource('ring-community', '000000')).rejects.toThrow('Invalid code')
    expect(sourceVault.list()).toHaveLength(0)

    // Retrying immediately with the right code succeeds without calling connectPluginSource again
    const done = await sources.verifyPluginSource('ring-community', '123456')
    expect(done.status).toBe('connected')
    if (done.status === 'connected') {
      expect(done.source.providerId).toBe('ring-community')
      expect(done.source.label).toBe('Home Ring')
      expect(done.cameras).toHaveLength(1)
      expect(done.cameras[0].key).toMatch(/^ring-community:ring-community-[a-f0-9]+:front-porch$/)

      // Generic per-source renewal keeps the same instanceId and rotates the secret token
      const renewStep1 = await sources.renewPluginSource(done.source.instanceId, { email: 'mfa@test', password: 'pw-renewed' })
      expect(renewStep1).toEqual({ status: 'mfa_required', prompt: 'Enter 6-digit SMS code' })
      const renewDone = await sources.renewVerifyPluginSource(done.source.instanceId, '123456')
      expect(renewDone.status).toBe('connected')
      if (renewDone.status === 'connected') {
        expect(renewDone.source.instanceId).toBe(done.source.instanceId)
        expect(sourceVault.get(done.source.instanceId)?.secrets.token).toBe('tok-pw-renewed')
      }
      // Adding a second account with the exact same label auto-deduplicates to "Home Ring (2)"
      await sources.connectPluginSource('ring-community', { email: 'mfa@test', password: 'pw10' }, 'Home Ring')
      const second = await sources.verifyPluginSource('ring-community', '123456')
      expect(second.status).toBe('connected')
      if (second.status === 'connected') {
        expect(second.source.label).toBe('Home Ring (2)')
        expect(second.cameras).toHaveLength(2)
        expect(second.cameras[0].key).not.toBe(second.cameras[1].key)
      }
    }
  })

  it('blocks path traversal in PluginManager.uninstall and manual-redirect SSRF in installFromUrl', async () => {
    const dir = makeTempDir()
    const pluginsDir = join(dir, 'plugins')
    const outsideDir = join(dir, 'recordings')
    mkdirSync(pluginsDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(outsideDir, 'keep.txt'), 'precious')

    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const manager = new PluginManager(pluginsDir, sourceVault, {
      onPluginLoaded: vi.fn(),
      onPluginUnloaded: vi.fn()
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false })
    activeManagers.push(manager)

    expect(await manager.uninstall('../recordings')).toBe(false)
    expect(await manager.uninstall('..')).toBe(false)
    expect(await manager.uninstall('bad/id')).toBe(false)
    expect(join(outsideDir, 'keep.txt')).toBeTruthy()
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(outsideDir, 'keep.txt'))).toBe(true)

    // 302 redirect to loopback must be blocked BEFORE following the redirect
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8080/evil.zip' } })
    )
    await expect(manager.installFromUrl('https://github.com/org/repo/releases/download/v1/cam.avplugin')).rejects.toThrow('insecure URL')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('cleans up brand-new plugins that crash on initial install without leaving orphan folders or hosts', async () => {
    const dir = makeTempDir()
    const pluginsDir = join(dir, 'plugins')
    const brokenStaging = join(dir, 'broken-plugin')
    mkdirSync(brokenStaging, { recursive: true })
    writeFileSync(join(brokenStaging, 'manifest.json'), JSON.stringify({
      id: 'broken-cam',
      name: 'Broken Cam',
      version: '1.0.0',
      apiVersion: 1,
      entry: 'index.cjs',
      capabilities: ['rtsp']
    }))
    writeFileSync(join(brokenStaging, 'index.cjs'), 'throw new Error("boom on load")')

    const sourceVault = new SourceVault(join(dir, 'sources.bin'), fakeBox())
    const manager = new PluginManager(pluginsDir, sourceVault, {
      onPluginLoaded: vi.fn(),
      onPluginUnloaded: vi.fn()
    }, { workerScript: WORKER_SCRIPT, useElectronUtility: false })
    activeManagers.push(manager)

    await expect(manager.installFromFolder(brokenStaging)).rejects.toThrow(/boom on load|failed to initialize/i)
    expect(manager.get('broken-cam')).toBeUndefined()
    expect(manager.list()).toHaveLength(0)
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(pluginsDir, 'broken-cam'))).toBe(false)
  })
})
