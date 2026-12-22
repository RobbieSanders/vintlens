import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyProbeError, parseProbeOutput, validateStreamUrl } from '../src/main/core/streamProbe'
import {
  OnvifProvider,
  buildWsseHeader,
  chooseHdAndSdProfiles,
  inspectOnvifDevice,
  isLanHost,
  normalizeOnvifXaddr,
  parseMediaProfiles,
  parseMediaServiceUri,
  parseProbeMatch,
  parseStreamUri,
  parseSystemDateAndTime,
  type OnvifResolvedDevice
} from '../src/main/providers/onvif'
import { RtspProvider } from '../src/main/providers/rtsp'
import { SourceManager } from '../src/main/sources'
import { AppLockVault, SessionVault, SourceVault, type SecretBox } from '../src/main/vault'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'argusview-providers-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function fakeBox(): SecretBox {
  const key = 0x6b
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

describe('streamProbe URL validation & FFmpeg output parsing', () => {
  it('strips embedded credentials and detects transport', () => {
    const rtsp = validateStreamUrl('rtsp://admin:p%40ss@192.168.1.50:554/h264Preview_01_main')
    expect(rtsp.address).toBe('rtsp://192.168.1.50:554/h264Preview_01_main')
    expect(rtsp.embeddedUser).toBe('admin')
    expect(rtsp.embeddedPass).toBe('p@ss')
    expect(rtsp.transport).toBe('rtsp')

    const hls = validateStreamUrl('http://192.168.1.20:1984/api/stream.m3u8?src=front')
    expect(hls.transport).toBe('hls')
    expect(hls.address).toBe('http://192.168.1.20:1984/api/stream.m3u8?src=front')

    const mjpeg = validateStreamUrl('http://192.168.1.21:8080/video.mjpg')
    expect(mjpeg.transport).toBe('mjpeg')

    expect(() => validateStreamUrl('ftp://192.168.1.50/stream')).toThrow('rtsp://')
    expect(() => validateStreamUrl('rtsp://192.168.1.50/stream\n-i evil')).toThrow('whitespace')
    expect(() => validateStreamUrl('')).toThrow('Enter a stream URL')
  })

  it('parses FFmpeg stream info and classifies common probe errors', () => {
    const stderr = [
      'Input #0, rtsp, from \'rtsp://127.0.0.1:50000/abc\':',
      '  Stream #0:0: Video: h264 (Main), yuv420p(progressive), 2560x1440, 20 fps, 90k tbn',
      '  Stream #0:1: Audio: aac (LC), 16000 Hz, mono, fltp'
    ].join('\n')
    expect(parseProbeOutput(stderr)).toEqual({
      codec: 'H264',
      resolution: '2560x1440',
      hasAudio: true
    })

    const noAudio = '  Stream #0:0: Video: hevc (Main), yuv420p, 1920x1080, 15 fps'
    expect(parseProbeOutput(noAudio)).toEqual({
      codec: 'HEVC',
      resolution: '1920x1080',
      hasAudio: false
    })

    expect(classifyProbeError('Server returned 401 Unauthorized', '')).toContain('Authentication failed')
    expect(classifyProbeError('Server returned 404 Not Found', '')).toContain('404')
    expect(classifyProbeError('Connection refused', '')).toContain('Connection refused')
    expect(classifyProbeError('Operation timed out', '')).toContain('timed out')
  })
})

describe('RtspProvider & SourceManager integration', () => {
  it('groups RTSP cameras by label, isolates credentials in secrets, and lists namespaced ProviderCameras', async () => {
    const dir = makeTempDir()
    const now = Date.now()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'lock.bin'), box, () => now)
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

    const res1 = await manager.addRtspCamera({
      name: 'Front Driveway',
      groupLabel: 'Home',
      hdUrl: 'rtsp://admin:supersecret@192.168.1.50:554/stream1',
      sdUrl: 'rtsp://192.168.1.50:554/stream2',
      audio: true
    })
    expect(res1.source.providerId).toBe('rtsp')
    expect(res1.source.label).toBe('Home')
    expect(res1.source.cameraCount).toBe(1)
    expect(res1.cameras).toHaveLength(1)
    expect(res1.cameras[0].qualities).toEqual(['HD', 'SD'])
    expect(res1.cameras[0].capabilities.localAiSupported).toBe(true)
    expect(res1.cameras[0].capabilities.dvrSupported).toBe(true)

    // Credentials MUST NOT appear in metadata — only in encrypted secrets
    const rawRec = sourceVault.get(res1.source.instanceId)!
    expect(rawRec.metadata.cameras).not.toContain('supersecret')
    expect(Object.values(rawRec.secrets)).toContain('supersecret')

    // Adding a second camera to the same group appends into the same source record
    const res2 = await manager.addRtspCamera({
      name: 'Backyard',
      groupLabel: 'home',
      hdUrl: 'http://192.168.1.20:1984/api/stream.m3u8?src=backyard',
      audio: false
    })
    expect(res2.source.instanceId).toBe(res1.source.instanceId)
    expect(res2.source.cameraCount).toBe(2)
    expect(res2.cameras).toHaveLength(2)

    const all = await manager.listAllCameras(true)
    expect(all).toHaveLength(2)
    expect(all[0].key).toMatch(/^rtsp:rtsp-[a-f0-9]+:cam-[a-f0-9]+$/)
    expect(all[0].streams[0].username).toBe('admin')
    expect(all[0].streams[0].password).toBe('supersecret')
    expect(all[1].capabilities.audio).toBe(false)
    expect(all[1].streams[0].transport).toBe('hls')

    // Direct provider sanity check
    const direct = new RtspProvider(sourceVault)
    expect((await direct.listCameras(res1.source.instanceId, sourceVault.secretStore(res1.source.instanceId))).length).toBe(2)
  })
})

describe('ONVIF discovery, SOAP parsing, WS-Security & OnvifProvider', () => {
  it('validates LAN-only hosts and normalizes IP / XAddr inputs', () => {
    expect(isLanHost('192.168.1.50')).toBe(true)
    expect(isLanHost('10.0.0.5')).toBe(true)
    expect(isLanHost('172.16.4.2')).toBe(true)
    expect(isLanHost('127.0.0.1')).toBe(true)
    expect(isLanHost('reolink.local')).toBe(true)
    expect(isLanHost('8.8.8.8')).toBe(false)
    expect(isLanHost('example.com')).toBe(false)

    expect(normalizeOnvifXaddr('192.168.1.50:8000')).toBe('http://192.168.1.50:8000/onvif/device_service')
    expect(normalizeOnvifXaddr('http://192.168.1.50/onvif/device_service')).toBe('http://192.168.1.50/onvif/device_service')
    expect(() => normalizeOnvifXaddr('http://8.8.8.8/onvif/device_service')).toThrow('local network')
  })

  it('builds a spec-compliant WS-Security SHA-1 PasswordDigest header', () => {
    const nonce = Buffer.from('0123456789abcdef')
    const created = '2026-12-21T18:00:00.000Z'
    const header = buildWsseHeader('admin', 'secret', created, nonce)
    const expectedDigest = createHash('sha1')
      .update(Buffer.concat([nonce, Buffer.from(created, 'utf8'), Buffer.from('secret', 'utf8')]))
      .digest('base64')
    expect(header).toContain('<Username>admin</Username>')
    expect(header).toContain(expectedDigest)
    expect(header).toContain(nonce.toString('base64'))
    expect(buildWsseHeader('', 'secret')).toBe('')
  })

  it('parses WS-Discovery ProbeMatch, GetCapabilities, GetProfiles, and GetStreamUri XML', () => {
    const probeXml = `
      <s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery">
        <s:Body><d:ProbeMatches><d:ProbeMatch>
          <d:Scopes>onvif://www.onvif.org/type/video_encoder onvif://www.onvif.org/name/Reolink_RLC-810A onvif://www.onvif.org/hardware/RLC-810A</d:Scopes>
          <d:XAddrs>http://192.168.1.77:8000/onvif/device_service</d:XAddrs>
        </d:ProbeMatch></d:ProbeMatches></s:Body>
      </s:Envelope>`
    expect(parseProbeMatch(probeXml)).toEqual({
      xaddr: 'http://192.168.1.77:8000/onvif/device_service',
      host: '192.168.1.77',
      port: 8000,
      name: 'Reolink RLC-810A',
      hardware: 'RLC-810A'
    })

    // Non-LAN ProbeMatch is rejected
    expect(parseProbeMatch('<ProbeMatch><XAddrs>http://93.184.216.34/onvif/device_service</XAddrs></ProbeMatch>')).toBeNull()

    const capXml = `<tds:GetCapabilitiesResponse><tds:Capabilities><tt:Media><tt:XAddr>http://192.168.1.77:8000/onvif/media_service</tt:XAddr></tt:Media></tds:Capabilities></tds:GetCapabilitiesResponse>`
    expect(parseMediaServiceUri(capXml, 'http://192.168.1.77:8000/onvif/device_service')).toBe('http://192.168.1.77:8000/onvif/media_service')

    const profilesXml = `
      <trt:GetProfilesResponse>
        <trt:Profiles token="sub_001">
          <tt:Name>subStream</tt:Name>
          <tt:VideoEncoderConfiguration>
            <tt:Encoding>H264</tt:Encoding>
            <tt:Resolution><tt:Width>640</tt:Width><tt:Height>360</tt:Height></tt:Resolution>
          </tt:VideoEncoderConfiguration>
          <tt:AudioEncoderConfiguration><tt:Encoding>AAC</tt:Encoding></tt:AudioEncoderConfiguration>
        </trt:Profiles>
        <trt:Profiles token="main_000">
          <tt:Name>mainStream</tt:Name>
          <tt:VideoEncoderConfiguration>
            <tt:Encoding>H265</tt:Encoding>
            <tt:Resolution><tt:Width>3840</tt:Width><tt:Height>2160</tt:Height></tt:Resolution>
          </tt:VideoEncoderConfiguration>
          <tt:AudioEncoderConfiguration><tt:Encoding>AAC</tt:Encoding></tt:AudioEncoderConfiguration>
        </trt:Profiles>
      </trt:GetProfilesResponse>`
    const profiles = parseMediaProfiles(profilesXml)
    expect(profiles).toHaveLength(2)
    expect(profiles[0].token).toBe('main_000')
    expect(profiles[0].width).toBe(3840)
    expect(profiles[1].token).toBe('sub_001')

    const picked = chooseHdAndSdProfiles(profiles)
    expect(picked.hd?.token).toBe('main_000')
    expect(picked.sd?.token).toBe('sub_001')

    // Prefers an H.265 sub-stream over MJPEG when H.264 isn't offered
    const h265AndMjpeg = chooseHdAndSdProfiles([
      { token: 'main_4k', name: 'Main', width: 3840, height: 2160, encoding: 'H265', hasAudio: true },
      { token: 'sub_1080', name: 'Sub', width: 1920, height: 1080, encoding: 'H265', hasAudio: true },
      { token: 'mjpeg_360', name: 'MJPEG', width: 640, height: 360, encoding: 'JPEG', hasAudio: false }
    ])
    expect(h265AndMjpeg.hd?.token).toBe('main_4k')
    expect(h265AndMjpeg.sd?.token).toBe('sub_1080')

    const uriXml = `<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://192.168.1.77:554/h264Preview_01_main</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse>`
    expect(parseStreamUri(uriXml)).toBe('rtsp://192.168.1.77:554/h264Preview_01_main')
  })

  it('stores ONVIF cameras in SourceVault with encrypted credentials and exposes HD/SD streams', async () => {
    const dir = makeTempDir()
    const box = fakeBox()
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), box)
    const provider = new OnvifProvider(sourceVault)

    const preResolved: OnvifResolvedDevice = {
      xaddr: 'http://192.168.1.77:8000/onvif/device_service',
      name: 'Reolink RLC-810A',
      manufacturer: 'Reolink',
      model: 'RLC-810A',
      profiles: [
        { token: 'main', name: 'mainStream', width: 3840, height: 2160, encoding: 'H265', hasAudio: true },
        { token: 'sub', name: 'subStream', width: 640, height: 360, encoding: 'H264', hasAudio: true }
      ],
      hasHd: true,
      hasSd: true,
      hasAudio: true,
      hdUrl: 'rtsp://192.168.1.77:554/h264Preview_01_main',
      sdUrl: 'rtsp://192.168.1.77:554/h264Preview_01_sub'
    }

    const saved = await provider.addCamera({
      xaddr: preResolved.xaddr,
      name: 'Side Gate',
      username: 'camadmin',
      password: 'onvif-password',
      groupLabel: 'Office'
    }, preResolved)

    expect(saved.providerId).toBe('onvif')
    expect(saved.label).toBe('Office')
    expect(saved.metadata.cameras).not.toContain('onvif-password')

    const cams = await provider.listCameras(saved.instanceId, sourceVault.secretStore(saved.instanceId), saved.label)
    expect(cams).toHaveLength(1)
    expect(cams[0].name).toBe('Side Gate')
    expect(cams[0].key).toMatch(/^onvif:onvif-[a-f0-9]+:cam-[a-f0-9]+$/)
    expect(cams[0].streams.map(s => s.label)).toEqual(['HD', 'SD'])
    expect(cams[0].streams[0].username).toBe('camadmin')
    expect(cams[0].streams[0].password).toBe('onvif-password')
    expect(cams[0].capabilities.localAiSupported).toBe(true)
    expect(cams[0].capabilities.audio).toBe(true)
  })

  it('removes a single camera from a multi-camera RTSP source without removing the rest', async () => {
    const dir = makeTempDir()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'lock.bin'), box)
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), box)
    const sessionVault = new SessionVault(appLock, sourceVault)
    await appLock.createPin('123456')

    const sources = new SourceManager(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    })

    const first = await sources.addRtspCamera({
      name: 'Front Door',
      hdUrl: 'rtsp://192.168.1.50:554/stream1',
      username: 'u1',
      password: 'p1'
    })
    const second = await sources.addRtspCamera({
      name: 'Back Patio',
      hdUrl: 'rtsp://192.168.1.51:554/stream1',
      username: 'u2',
      password: 'p2'
    })
    expect(second.source.instanceId).toBe(first.source.instanceId)
    expect(second.cameras).toHaveLength(2)

    const frontKey = second.cameras.find(c => c.name === 'Front Door')!.key
    const backKey = second.cameras.find(c => c.name === 'Back Patio')!.key

    // Remove only Front Door -> Back Patio and the source remain intact, Front Door secrets deleted
    const afterOne = await sources.removeCamera(first.source.instanceId, frontKey)
    expect(afterOne.sources).toHaveLength(1)
    expect(afterOne.sources[0].cameraCount).toBe(1)
    expect(afterOne.cameras.map(c => c.name)).toEqual(['Back Patio'])
    const rec = sourceVault.get(first.source.instanceId)!
    expect(Object.values(rec.secrets)).not.toContain('p1')
    expect(Object.values(rec.secrets)).toContain('p2')

    // Removing the last remaining camera removes the now-empty source cleanly
    const afterLast = await sources.removeCamera(first.source.instanceId, backKey)
    expect(afterLast.sources).toHaveLength(0)
    expect(afterLast.cameras).toHaveLength(0)
  })

  it('edits an individual RTSP camera without leaking or clobbering saved passwords', async () => {
    const dir = makeTempDir()
    const box = fakeBox()
    const appLock = new AppLockVault(join(dir, 'lock.bin'), box)
    const sourceVault = new SourceVault(join(dir, 'sources.bin'), box)
    const sessionVault = new SessionVault(appLock, sourceVault)
    await appLock.createPin('123456')

    const sources = new SourceManager(sessionVault, {
      onCamerasLoaded: vi.fn(),
      onSourcesChanged: vi.fn(),
      startAlerts: vi.fn(),
      stopAlerts: vi.fn(),
      alertsEnabled: () => false
    })

    const added = await sources.addRtspCamera({
      name: 'Garage',
      hdUrl: 'rtsp://192.168.1.50:554/stream1',
      username: 'camuser',
      password: 'initial-secret',
      audio: true
    })
    const camKey = added.cameras[0].key
    const instanceId = added.source.instanceId

    // getEditableCamera exposes metadata & hasPassword flag, never the plaintext password
    const info = sources.getEditableCamera(instanceId, camKey)
    expect(info).toEqual({
      instanceId,
      cameraKey: camKey,
      providerId: 'rtsp',
      name: 'Garage',
      hdUrl: 'rtsp://192.168.1.50:554/stream1',
      username: 'camuser',
      hasPassword: true,
      groupLabel: 'RTSP Cameras',
      audio: true
    })
    expect(JSON.stringify(info)).not.toContain('initial-secret')

    // Updating name, URL, SD stream & audio while leaving password blank preserves the stored password
    const updated1 = await sources.updateCamera({
      instanceId,
      cameraKey: camKey,
      name: 'Garage Door',
      hdUrl: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      sdUrl: 'rtsp://192.168.1.50:554/stream2',
      username: 'camuser',
      audio: false
    })
    expect(updated1.cameras[0].name).toBe('Garage Door')
    expect(updated1.cameras[0].qualities).toEqual(['HD', 'SD'])
    expect(updated1.cameras[0].capabilities.audio).toBe(false)
    const raw1 = await sources.listAllCameras(true)
    expect(raw1[0].streams[0].address).toBe('https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8')
    expect(raw1[0].streams[0].transport).toBe('hls')
    expect(raw1[0].streams[1].transport).toBe('rtsp')
    expect(raw1[0].streams[0].password).toBe('initial-secret')

    // Rotating password updates it; clearing password removes it completely
    await sources.updateCamera({
      instanceId,
      cameraKey: camKey,
      name: 'Garage Door',
      hdUrl: 'rtsp://192.168.1.55:554/hd',
      username: 'newuser',
      password: 'rotated-secret',
      audio: true
    })
    const raw2 = await sources.listAllCameras(true)
    expect(raw2[0].streams[0].username).toBe('newuser')
    expect(raw2[0].streams[0].password).toBe('rotated-secret')

    await sources.updateCamera({
      instanceId,
      cameraKey: camKey,
      name: 'Garage Door',
      hdUrl: 'rtsp://192.168.1.55:554/hd',
      username: '',
      clearPassword: true,
      audio: true
    })
    const infoCleared = sources.getEditableCamera(instanceId, camKey)
    expect(infoCleared.hasPassword).toBe(false)
    expect(infoCleared.username).toBeUndefined()

    // Duplicate stream URL in the same RTSP group is rejected cleanly instead of duplicating the tile
    await expect(sources.addRtspCamera({
      name: 'Garage Duplicate',
      hdUrl: 'rtsp://192.168.1.55:554/hd'
    })).rejects.toThrow('already in')
  })

  it('handles out-of-range numeric XML entities in ONVIF responses without throwing RangeError', () => {
    const xml = `<ProbeMatch><XAddrs>http://192.168.1.90:8000/onvif/device_service</XAddrs><Scopes>onvif://www.onvif.org/name/Cam&#99999999;Test</Scopes></ProbeMatch>`
    const parsed = parseProbeMatch(xml)
    expect(parsed).not.toBeNull()
    expect(parsed?.host).toBe('192.168.1.90')
  })

  it('parses ONVIF GetSystemDateAndTime and authenticates with clock-skew sync and HTTP Digest retry', async () => {
    const dtXml = `
      <tds:GetSystemDateAndTimeResponse>
        <tds:SystemDateAndTime>
          <tt:UTCDateTime>
            <tt:Time><tt:Hour>14</tt:Hour><tt:Minute>30</tt:Minute><tt:Second>05</tt:Second></tt:Time>
            <tt:Date><tt:Year>2025</tt:Year><tt:Month>6</tt:Month><tt:Day>15</tt:Day></tt:Date>
          </tt:UTCDateTime>
        </tds:SystemDateAndTime>
      </tds:GetSystemDateAndTimeResponse>`
    expect(parseSystemDateAndTime(dtXml)).toBe(Date.UTC(2025, 5, 15, 14, 30, 5))

    const { createServer } = await import('node:http')
    let sawDigest = false
    let sawAdjustedCreated = false
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (body.includes('GetSystemDateAndTime')) {
          res.writeHead(200, { 'Content-Type': 'application/soap+xml' })
          res.end(dtXml)
          return
        }
        const auth = String(req.headers.authorization ?? '')
        if (!auth.startsWith('Digest ')) {
          res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="onvif", nonce="nonce123", qop="auth"' })
          res.end()
          return
        }
        sawDigest = true
        if (body.includes('<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">2025-06-15T14:30:')) {
          sawAdjustedCreated = true
        }
        res.writeHead(200, { 'Content-Type': 'application/soap+xml' })
        if (body.includes('GetDeviceInformation')) {
          res.end('<tds:GetDeviceInformationResponse><tds:Manufacturer>TestCam</tds:Manufacturer><tds:Model>M1</tds:Model></tds:GetDeviceInformationResponse>')
        } else if (body.includes('GetCapabilities')) {
          res.end('<tds:GetCapabilitiesResponse/>')
        } else if (body.includes('GetProfiles')) {
          res.end(`<trt:GetProfilesResponse><trt:Profiles token="main"><tt:Name>Main</tt:Name><tt:VideoEncoderConfiguration><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>1920</tt:Width><tt:Height>1080</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration></trt:Profiles></trt:GetProfilesResponse>`)
        } else {
          res.end('<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://127.0.0.1:554/stream1</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse>')
        }
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    try {
      const inspected = await inspectOnvifDevice(`http://127.0.0.1:${port}/onvif/device_service`, 'admin', 'secret')
      expect(sawDigest).toBe(true)
      expect(sawAdjustedCreated).toBe(true)
      expect(inspected.manufacturer).toBe('TestCam')
      expect(inspected.hdUrl).toBe('rtsp://127.0.0.1:554/stream1')
    } finally {
      await new Promise<void>(r => server.close(() => r()))
    }
  })
})
