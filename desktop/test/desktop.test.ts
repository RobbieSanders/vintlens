// Tests for desktop-only logic: RTSP relay authentication, live GOP caching and safe reports.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TimeShiftPlaylist } from '../src/main/core/timeShiftPlaylist'
import { Store, migrateKeys } from '../src/main/store'
import { AlertPreferences } from '../src/main/alertPrefs'
import { RENAMED_ALERT_KEYS, RENAMED_PREFIXES, prefValueMaxLength } from '../src/shared/prefKeys'
import { MAX_POLYGON_POINTS, MAX_ZONE_SHAPES, serializeZone } from '../src/shared/zones'
import { describe, expect, it } from 'vitest'
import { fragmentStartsWithKeyframe, parseVideoTrackId } from '../src/main/media/liveStreams'
import { clearDirectHost, hardwareProbeArgs, isFormatError, isLocalLanHost, longProbeSeconds, markConversion, markDirect, markLongProbe, needsConversion, needsHttpRelay, needsLongProbe, rtspInput, setHttpRelay, setRelay, setStreamFixStore, shouldDecode, usesRelay, type StreamFix } from '../src/main/media/ffmpeg'
import { HttpRelay } from '../src/main/media/httpRelay'
import { authorization } from '../src/main/media/rtspRelay'
import { MediaRegistry } from '../src/main/media/registry'
import { ChunkQueue, LiveStreamHub } from '../src/main/media/liveStreams'
import { AppSession } from '../src/main/session'
import { selectStream } from '../src/main/core/provider'
import { cameraView } from '../src/main/access'
import { setHdStatus } from '../src/main/media/ffmpeg'
import { LocalEventStore } from '../src/main/motion/localEvents'
import { classifyAiHardware } from '../src/main/motion/hardware'
import { buildWebhookRequest, validWebhookUrl } from '../src/main/webhooks'
import { WebhookSecretVault } from '../src/main/vault'
import { parseWhepIceLinks } from '../src/main/media/webrtcSignaling'
import { choosePopupDisplay, loadWindowBounds, nextPopoutBounds } from '../src/main/windowBounds'
import { clampPan, clampZoom } from '../src/shared/zoom'
import { sanitize } from '../src/shared/reports'

const md5 = (v: string): string => createHash('md5').update(v).digest('hex')

describe('RTSP relay authorization', () => {
  it('answers Basic challenges', () => {
    expect(authorization('Basic realm="cam"', 'DESCRIBE', 'rtsp://10.0.0.5/live', 'user', 'p@ss;w', 1)).toBe('Basic ' + Buffer.from('user:p@ss;w').toString('base64'))
  })
  it('computes RFC 2617 Digest responses without qop', () => {
    const header = authorization('Digest realm="IPCAM", nonce="abc123"', 'DESCRIBE', 'rtsp://10.0.0.5:554/Main', 'admin', 'secret', 1)!
    const expected = md5(`${md5('admin:IPCAM:secret')}:abc123:${md5('DESCRIBE:rtsp://10.0.0.5:554/Main')}`)
    expect(header).toContain(`response="${expected}"`)
    expect(header).toContain('uri="rtsp://10.0.0.5:554/Main"')
    expect(header).not.toContain('qop=')
  })
  it('includes qop, nc and cnonce when requested', () => {
    const header = authorization('Digest realm="r", nonce="n", qop="auth", opaque="o"', 'SETUP', 'rtsp://h/t', 'u', 'p', 2)!
    const cnonce = /cnonce="([0-9a-f]+)"/.exec(header)![1]
    expect(header).toContain('nc=00000002')
    expect(header).toContain('opaque="o"')
    expect(header).toContain(`response="${md5(`${md5('u:r:p')}:n:00000002:${cnonce}:auth:${md5('SETUP:rtsp://h/t')}`)}"`)
  })
  it('supports SHA-256 digest and refuses unsupported digest algorithms', () => {
    expect(authorization('Digest realm="r", nonce="n", algorithm=SHA-256', 'DESCRIBE', 'rtsp://h/', 'u', 'p', 1)).toContain('algorithm=SHA-256')
    expect(authorization('Digest realm="r", nonce="n", algorithm=SHA-512-256-sess', 'DESCRIBE', 'rtsp://h/', 'u', 'p', 1)).toBeNull()
  })
})

function box(type: string, ...children: Buffer[]): Buffer {
  const body = Buffer.concat(children)
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + body.length); header.write(type, 4, 'latin1')
  return Buffer.concat([header, body])
}
function fullBox(type: string, flags: number, payload: Buffer): Buffer {
  const vf = Buffer.alloc(4); vf.writeUInt32BE(flags & 0xffffff)
  return box(type, vf, payload)
}
const u32 = (...values: number[]): Buffer => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4)); return b }

describe('live GOP cache', () => {
  it('detects key frames from trun first-sample flags', () => {
    const tfhd = fullBox('tfhd', 0x020000, u32(1))
    const key = box('moof', box('traf', tfhd, fullBox('trun', 0x000005, u32(3, 0, 0x02000000))))
    const delta = box('moof', box('traf', tfhd, fullBox('trun', 0x000005, u32(3, 0, 0x01010000))))
    expect(fragmentStartsWithKeyframe(key)).toBe(true)
    expect(fragmentStartsWithKeyframe(delta)).toBe(false)
  })
  it('falls back to tfhd default sample flags', () => {
    const tfhdKey = fullBox('tfhd', 0x020020, u32(1, 0x02000000))
    const tfhdDelta = fullBox('tfhd', 0x020020, u32(1, 0x01010000))
    const trun = fullBox('trun', 0x000001, u32(2, 0))
    expect(fragmentStartsWithKeyframe(box('moof', box('traf', tfhdKey, trun)))).toBe(true)
    expect(fragmentStartsWithKeyframe(box('moof', box('traf', tfhdDelta, trun)))).toBe(false)
  })
  it('handles truncated tfhd/trun boxes and 0-sample trun without throwing', () => {
    const emptyTrun = fullBox('trun', 0x000401, u32(0, 0))
    const shortTfhd = fullBox('tfhd', 0x020020, u32(1))
    const shortTrun = fullBox('trun', 0x000004, u32(1))
    expect(fragmentStartsWithKeyframe(box('moof', box('traf', shortTfhd, emptyTrun)))).toBe(false)
    expect(fragmentStartsWithKeyframe(box('moof', box('traf', shortTfhd, shortTrun)))).toBe(false)
  })
  it('ignores audio track sync fragments when videoTrackId is known', () => {
    const tkhd = (id: number): Buffer => fullBox('tkhd', 0, Buffer.concat([u32(0, 0, id, 0, 0)]))
    const hdlr = (kind: string): Buffer => fullBox('hdlr', 0, Buffer.concat([u32(0), Buffer.from(kind, 'latin1'), u32(0, 0, 0)]))
    const moov = box('moov',
      box('trak', tkhd(2), box('mdia', hdlr('soun'))),
      box('trak', tkhd(1), box('mdia', hdlr('vide')))
    )
    expect(parseVideoTrackId(moov)).toBe(1)
    const audioKey = box('moof', box('traf', fullBox('tfhd', 0x020000, u32(2)), fullBox('trun', 0x000005, u32(1, 0, 0x02000000))))
    const videoKey = box('moof', box('traf', fullBox('tfhd', 0x020000, u32(1)), fullBox('trun', 0x000005, u32(1, 0, 0x02000000))))
    expect(fragmentStartsWithKeyframe(audioKey, 1)).toBe(false)
    expect(fragmentStartsWithKeyframe(videoKey, 1)).toBe(true)
  })
  it('MediaRegistry updates dir owner and releases it on owner teardown', async () => {
    const registry = new MediaRegistry(new LiveStreamHub())
    const token = registry.registerDir('/tmp', n => n === 'event.m3u8', -1, undefined, () => '#EXTM3U')
    registry.setDirOwner(token, 42)
    const before = await registry.handle(new Request(registry.dirUrl(token, 'event.m3u8')))
    expect(before.status).toBe(200)
    registry.releaseOwner(42)
    const after = await registry.handle(new Request(registry.dirUrl(token, 'event.m3u8')))
    expect(after.status).toBe(404)
  })
  it('MediaRegistry handles HEAD requests and ignores invalid bytes=- range without returning 206', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-reg-'))
    const file = join(dir, 'clip.mp4')
    writeFileSync(file, Buffer.from('0123456789'))
    const registry = new MediaRegistry(new LiveStreamHub())
    const token = registry.registerFile(file, 7)
    const head = await registry.handle(new Request(registry.fileUrl(token), { method: 'HEAD' }))
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('10')
    expect(await head.text()).toBe('')
    const badRange = await registry.handle(new Request(registry.fileUrl(token), { headers: { Range: 'bytes=-' } }))
    expect(badRange.status).toBe(200)
    expect(await badRange.text()).toBe('0123456789')
  })
})

describe('preference key migration', () => {
  it('moves version-suffixed keys to plain names once without overwriting', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-prefs-'))
    const alerts = new Store(join(dir, 'a.json'))
    alerts.setMany({ detectionEngine54: 'Live', aiQuality52: 'HD', aiZone: 'Ignore top 20%', aiZone52: 'Full frame' })
    migrateKeys(alerts, RENAMED_ALERT_KEYS)
    expect(alerts.str('detectionEngine', '')).toBe('Live')
    expect(alerts.str('aiQuality', '')).toBe('HD')
    expect(alerts.str('aiZone', '')).toBe('Ignore top 20%')
    expect(alerts.has('detectionEngine54') || alerts.has('aiZone52')).toBe(false)
    const app = new Store(join(dir, 'b.json'))
    app.setMany({ 'singleHD43:1:10': true, transcodeVideo: false })
    migrateKeys(app, {}, RENAMED_PREFIXES)
    expect(app.bool('singleHD:1:10', false)).toBe(true)
    expect(app.has('singleHD43:1:10')).toBe(false)
  })

  it('allows up to 4096 bytes for aiZone and per-camera aiZone:* multi-polygon payloads', () => {
    expect(prefValueMaxLength('aiZone')).toBe(4096)
    expect(prefValueMaxLength('aiZone:rtsp:cam-1')).toBe(4096)
    expect(prefValueMaxLength('webhookUrl')).toBe(2048)
    expect(prefValueMaxLength('otherKey')).toBe(1024)
    const polygons = Array.from({ length: MAX_ZONE_SHAPES }, (_, s) =>
      Array.from({ length: MAX_POLYGON_POINTS }, (_, p) => {
        const angle = (p / MAX_POLYGON_POINTS) * Math.PI * 2
        const cx = 0.15 + (s % 3) * 0.3, cy = 0.25 + Math.floor(s / 3) * 0.45
        return { x: Number((cx + Math.cos(angle) * 0.111).toFixed(3)), y: Number((cy + Math.sin(angle) * 0.111).toFixed(3)) }
      })
    )
    const serialized = serializeZone({ mode: 'include', rects: [], polygons })
    expect(serialized.length).toBeGreaterThan(1024)
    expect(serialized.length).toBeLessThanOrEqual(prefValueMaxLength('aiZone:rtsp:cam-1'))
  })
})

describe('per-camera AI settings', () => {
  it('overrides sensitivity, object types and always-alert per camera with global fallbacks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-camai-'))
    const store = new Store(join(dir, 'alerts.json'))
    store.setMany({
      localMotionSensitivity: 'Normal',
      aiDetectAnimal: false,
      localAlwaysAlert: false,
      disarmed: false,
      'localMotionSensitivity:1:33': 'High',
      'aiDetectAnimal:1:46': true,
      'localAlwaysAlert:1:33': true
    })
    const opts = new AlertPreferences(store)
    expect(opts.camText('localMotionSensitivity', '1:33', 'Normal')).toBe('High')
    expect(opts.camText('localMotionSensitivity', '1:46', 'Normal')).toBe('Normal')
    expect(opts.camBool('aiDetectAnimal', '1:46', false)).toBe(true)
    expect(opts.camBool('aiDetectAnimal', '1:33', false)).toBe(false)
    expect(opts.matches({ key: '1:33:local-motion:1', camera: 'Driveway', kind: 'Person seen', arm: 'Disarmed', time: 1, history: null })).toBe(true)
    expect(opts.matches({ key: '1:46:local-motion:2', camera: 'Backyard', kind: 'Animal seen', arm: 'Disarmed', time: 2, history: null })).toBe(false)
    // Panel-less NVR plugins emit neutral arm 'Always' and deliver alerts under default disarmed=false settings.
    expect(opts.matches({ key: 'nvr:inst1:ev1', camera: 'Front Porch', kind: 'Doorbell pressed', arm: 'Always', time: 3, history: null })).toBe(true)

    // Stable camera.key preference keeps settings across renames & prevents collisions on duplicate camera names.
    opts.setCameraEnabled('rtsp:home:cam-a', 'rtsp:home', 'Porch', false)
    opts.setCameraEnabled('rtsp:home:cam-b', 'rtsp:home', 'Porch', true)
    expect(opts.cameraEnabled('rtsp:home', 'Renamed Porch', 'rtsp:home:cam-a')).toBe(false)
    expect(opts.cameraEnabled('rtsp:home', 'Porch', 'rtsp:home:cam-b')).toBe(true)
  })

  it('migrates plaintext webhookUrl/webhookSecret into encrypted WebhookSecretVault and builds Discord multipart JPEG snapshots', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-whvault-'))
    const store = new Store(join(dir, 'alerts.json'))
    store.setMany({ webhookUrl: 'https://discord.com/api/webhooks/1/secret-token', webhookSecret: 's3cr3t' })
    const fakeBox = {
      available: () => true,
      encrypt: (p: string) => Buffer.from('ENC:' + p, 'utf8'),
      decrypt: (b: Buffer) => b.toString('utf8').replace(/^ENC:/, '')
    }
    const whVault = new WebhookSecretVault(join(dir, 'webhook_vault.bin'), fakeBox)
    const opts = new AlertPreferences(store, whVault)
    expect(store.has('webhookUrl')).toBe(false)
    expect(store.has('webhookSecret')).toBe(false)
    expect(opts.webhookConfig().url).toBe('https://discord.com/api/webhooks/1/secret-token')
    expect(opts.webhookConfig().secret).toBe('s3cr3t')

    const discordReq = buildWebhookRequest(
      { enabled: true, url: 'https://discord.com/api/webhooks/1/tok', format: 'discord', secret: '', includeSnapshot: true },
      { kind: 'Person seen', camera: 'Porch', cameraKey: 'rtsp:1:1', arm: 'Always', time: 1700000000000, source: 'Local', snapshotDataUrl: 'data:image/jpeg;base64,/9j/2w==' }
    )
    expect(discordReq.body instanceof FormData).toBe(true)
    const payloadJson = JSON.parse(String((discordReq.body as FormData).get('payload_json')))
    expect(payloadJson.embeds[0].image.url).toBe('attachment://detection.jpg')

    const links = parseWhepIceLinks('<stun:stun.example.com:3478>; rel="ice-server", <turn:turn.example.com:3478>; rel="ice-server"; username="u"; credential="p"')
    expect(links).toEqual([
      { urls: 'stun:stun.example.com:3478' },
      { urls: 'turn:turn.example.com:3478', username: 'u', credential: 'p' }
    ])
  })
})

describe('safe report sanitizer', () => {
  it('replaces camera names and masks identifiers including IPv6 without mangling timestamps', () => {
    const text = sanitize('12:34:56 Front Door: First frame · Live monitoring Back Yard · rtsp://10.0.0.5/live · me@example.com · 192.168.1.20:554 · [fe80::1%eth0]:7441 · 2001:4860:4860::8888 · token abcdefghijklmnopqrstuvwxyz0123456789', ['Front Door', 'Back Yard'])
    expect(text).not.toMatch(/Front Door|Back Yard|rtsp|example\.com|192\.168|fe80|2001:4860|abcdefghijklmnop/)
    expect(text).toContain('12:34:56')
    expect(text).toMatch(/Camera \d: First frame/)
    expect(text).toContain('[url]')
    expect(text).toContain('[email]')
  })

  it('guards webhook request against non-finite timestamps and Store against __proto__ keys', () => {
    const req = buildWebhookRequest(
      { enabled: true, url: 'https://example.com/hook', format: 'json', secret: '', includeSnapshot: false },
      { kind: 'Person seen', camera: 'Porch', cameraKey: 'rtsp:1:1', arm: 'Disarmed', time: Number.NaN, source: 'Local' }
    )
    expect(typeof req.body).toBe('string')
    expect(() => JSON.parse(req.body as string)).not.toThrow()

    const dir = mkdtempSync(join(tmpdir(), 'vl-store-proto-'))
    const store = new Store(join(dir, 's.json'))
    store.set('__proto__', 'polluted')
    store.set('constructor', 'bad')
    expect(store.has('__proto__')).toBe(false)
    expect(store.has('constructor')).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('stream probing', () => {
  it('treats an unidentified stream as a format error, not a relay failure', () => {
    expect(isFormatError('[out#0/mp4] Could not write header (incorrect codec parameters ?): Invalid argument / Error opening output file pipe:1. / Error opening output files: Invalid argument')).toBe(true)
    expect(isFormatError('Error opening input files: Invalid data found when processing input')).toBe(false)
    expect(isFormatError('Connection refused')).toBe(false)
  })
  it('remembers streams that need a long probe', () => {
    const hd = { label: 'HD', address: 'rtsp://camera/hd', username: 'u', password: 'p' }
    expect(needsLongProbe(hd)).toBe(false)
    markLongProbe(hd)
    expect(needsLongProbe(hd)).toBe(true)
    expect(needsLongProbe({ ...hd, address: 'rtsp://camera/sd', label: 'SD' })).toBe(false)
  })
})

describe('per-camera stream fixes', () => {
  it('lengthen the probe step by step, persist, and never store the address', () => {
    let saved: Record<string, StreamFix> = {}
    setStreamFixStore({}, v => { saved = v })
    const hd = { label: 'HD', address: 'rtsp://10.1.2.3/hd', username: 'viewer', password: 'p' }
    markLongProbe(hd); expect(longProbeSeconds(hd)).toBe(2.5)
    markLongProbe(hd); expect(longProbeSeconds(hd)).toBe(6)
    markLongProbe(hd); markLongProbe(hd); expect(longProbeSeconds(hd)).toBe(10)
    markConversion(hd); expect(needsConversion(hd)).toBe(true)
    expect(JSON.stringify(saved)).not.toMatch(/10\.1\.2\.3|viewer/)
    setStreamFixStore(saved, () => {})
    expect(needsConversion(hd)).toBe(true)
    expect(needsLongProbe({ ...hd, address: 'rtsp://10.1.2.3/sd', label: 'SD' })).toBe(false)
  })
  it('expire after 30 days so a fixed camera is re-checked', () => {
    const hd = { label: 'HD', address: 'rtsp://cam/hd', username: 'u', password: 'p' }
    let saved: Record<string, StreamFix> = {}
    setStreamFixStore({}, v => { saved = v })
    markConversion(hd)
    for (const fix of Object.values(saved)) fix.at -= 31 * 86400000
    setStreamFixStore(saved, () => {})
    expect(needsConversion(hd)).toBe(false)
  })
})

describe('window placement helpers', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 }
  const secondary = { x: 1920, y: 0, width: 2560, height: 1400 }

  it('restores saved window bounds on a connected monitor and preserves maximized', () => {
    const saved = JSON.stringify({ x: 2100, y: 120, width: 1440, height: 900, maximized: true })
    expect(loadWindowBounds(saved, [primary, secondary])).toEqual({ x: 2100, y: 120, width: 1440, height: 900, maximized: true })
  })

  it('drops off-screen coordinates when a secondary monitor is disconnected', () => {
    const saved = JSON.stringify({ x: 2200, y: 120, width: 1400, height: 850, maximized: false })
    expect(loadWindowBounds(saved, [primary])).toEqual({ width: 1400, height: 850, maximized: false })
  })

  it('clamps corrupt or oversized window dimensions safely', () => {
    expect(loadWindowBounds('not-json', [primary])).toEqual({ width: 1280, height: 800, maximized: false })
    const huge = JSON.stringify({ x: 1700, y: 900, width: 5000, height: 3000 })
    expect(loadWindowBounds(huge, [primary])).toEqual({ x: 0, y: 0, width: 1920, height: 1040, maximized: false })
  })

  it('cascades pop-out windows instead of stacking them on identical coordinates', () => {
    const first = nextPopoutBounds([], primary)
    const second = nextPopoutBounds([first], primary)
    const third = nextPopoutBounds([first, second], primary)
    expect(second.x).not.toBe(first.x)
    expect(second.y).not.toBe(first.y)
    expect(third.x).not.toBe(second.x)
    expect(third.y).not.toBe(second.y)
  })

  it('picks the requested monitor for alert popups and falls back to primary', () => {
    expect(choosePopupDisplay([primary, secondary], primary, { x: 2500, y: 400 }, 'Primary display')).toEqual(primary)
    expect(choosePopupDisplay([primary, secondary], primary, { x: 2500, y: 400 }, 'Display with cursor')).toEqual(secondary)
    expect(choosePopupDisplay([primary, secondary], primary, { x: 500, y: 400 }, 'Secondary display')).toEqual(secondary)
    expect(choosePopupDisplay([primary], primary, { x: 500, y: 400 }, 'Secondary display')).toEqual(primary)
  })
})

describe('digital zoom and pan helpers', () => {
  it('clamps zoom within 1x to 4x and snaps near 1x', () => {
    expect(clampZoom(0.5)).toBe(1)
    expect(clampZoom(1.03)).toBe(1)
    expect(clampZoom(2.25)).toBe(2.25)
    expect(clampZoom(9)).toBe(4)
  })
  it('clamps pan to keep the video filling the stage', () => {
    expect(clampPan({ x: 50, y: 50 }, 1, 1000, 600)).toEqual({ x: 0, y: 0 })
    expect(clampPan({ x: 999, y: -999 }, 2, 1000, 600)).toEqual({ x: 500, y: -300 })
    expect(clampPan({ x: 120, y: -80 }, 2, 1000, 600)).toEqual({ x: 120, y: -80 })
  })
})

describe('MediaRegistry virtual DVR manifest', () => {
  it('serves in-memory playback.m3u8 without touching disk', async () => {
    const registry = new MediaRegistry(new LiveStreamHub())
    const playlist = '#EXTM3U\n#EXT-X-VERSION:7\n#EXTINF:2.000,\nsegment-00000001.m4s\n'
    const token = registry.registerDir(join(tmpdir(), 'nonexistent-dvr-dir'), name => name === 'playback.m3u8', 1, 'tok1', name => (name === 'playback.m3u8' ? playlist : null))
    const res = await registry.handle(new Request(registry.dirUrl(token, 'playback.m3u8')))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/vnd.apple.mpegurl')
    expect(await res.text()).toBe(playlist)
  })
})

describe('AppSession thumbnail disk cache and pruning', () => {
  it('persists thumbnails across restarts and deletes expired ones automatically', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-thumbs-'))
    const sample = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')
    const make = (id: string, time: number) => ({
      kind: 'Person seen', camera: 'Driveway', time, panel: '1', device: '10',
      clip: '', thumbnail: 'https://example.com/t.jpg', storageProvider: 'wasabi', clipAuth: '', hdAuth: '', historyId: id
    })
    const e1 = make('a1', 1000), e2 = make('a2', 2000)
    const s1 = new AppSession(dir)
    s1.storeThumb(e1, 'sess-1', sample)
    s1.storeThumb(e2, 'sess-1', sample)

    // Simulated restart: fresh AppSession instance loads from disk cache.
    const s2 = new AppSession(dir)
    expect(s2.cachedThumb(e1, 'sess-1')).toBe(sample)
    expect(s2.cachedThumb(e1, 'other-sess')).toBeNull()

    // Overview refresh drops e1, keeping only e2: e1's disk file is pruned automatically.
    s2.overview({ arm: 'Disarmed', dvr: false, historyAvailable: true, events: [e2] }, 'sess-1')
    const s3 = new AppSession(dir)
    expect(s3.cachedThumb(e1, 'sess-1')).toBeNull()
    expect(s3.cachedThumb(e2, 'sess-1')).toBe(sample)

    // Sign-out wipes everything.
    s3.clear()
    expect(new AppSession(dir).cachedThumb(e2, 'sess-1')).toBeNull()
  })

  it('produces stable event IDs across refreshes and keeps previous refresh events resolvable', () => {
    const session = new AppSession()
    const e1 = { kind: 'Person seen', camera: 'Front Door', time: 1700000001000, panel: '1', device: '10', clip: '', thumbnail: '', storageProvider: 'wasabi', clipAuth: '', hdAuth: '', historyId: 'h-1' }
    const e2 = { ...e1, time: 1700000002000, historyId: 'h-2' }
    const first = session.overview({ arm: 'Disarmed', dvr: false, historyAvailable: true, events: [e1] })
    const second = session.overview({ arm: 'Disarmed', dvr: false, historyAvailable: true, events: [e1, e2] })
    expect(second.events[0].id).toBe(first.events[0].id)
    const third = session.overview({ arm: 'Disarmed', dvr: false, historyAvailable: true, events: [e2] })
    // Event removed in the newest poll is still resolvable for one refresh cycle so mid-refresh clicks succeed.
    expect(session.event(first.events[0].id)?.historyId).toBe('h-1')
    expect(third.events[0].id).toBe(second.events[1].id)
  })
})

describe('stream selection & HD hiding with Opus streams', () => {
  it('prefers primary stream over without-Opus variant and hides unavailable HD cleanly', () => {
    setStreamFixStore({}, () => {})
    const streams = [
      { label: 'SD (without Opus option)', address: 'rtsp://10.0.0.2/sd', username: 'u', password: 'p' },
      { label: 'SD', address: 'rtsp://10.0.0.2/sd,audio=opus', username: 'u', password: 'p' },
      { label: 'HD (without Opus option)', address: 'rtsp://10.0.0.2/hd', username: 'u', password: 'p' },
      { label: 'HD', address: 'rtsp://10.0.0.2/hd,audio=opus', username: 'u', password: 'p' }
    ]
    expect(selectStream(streams, false)?.address).toBe('rtsp://10.0.0.2/sd,audio=opus')
    const primaryHd = selectStream(streams, true)!
    expect(primaryHd.address).toBe('rtsp://10.0.0.2/hd,audio=opus')
    const baseCam = {
      name: 'Doorbell',
      key: 'vivint:home:1:10',
      sourceId: 'home',
      sourceName: 'Home Vivint',
      providerId: 'vivint',
      capabilities: { continuousStream: true, localAiSupported: true, dvrSupported: true, audio: true, cloudHistory: true, pushEvents: true },
      streams
    }
    expect(cameraView(baseCam).qualities).toEqual(['SD', 'HD'])
    setHdStatus(primaryHd, 'unavailable')
    expect(cameraView(baseCam).qualities).toEqual(['SD'])
  })

  it('keeps HD available when only a non-preferred fallback HD stream is marked unavailable', () => {
    setStreamFixStore({}, () => {})
    const preferredHd = { label: 'HD', transport: 'webrtc' as const, address: 'http://10.0.0.9:1984/api/webrtc?src=cam1', username: '', password: '' }
    const fallbackHd = { label: 'HD (RTSP)', transport: 'rtsp' as const, address: 'rtsp://10.0.0.9:8554/cam1', username: '', password: '' }
    const sd = { label: 'SD', transport: 'rtsp' as const, address: 'rtsp://10.0.0.9:8554/cam1_sd', username: '', password: '' }
    const cam = {
      name: 'Bridge Cam',
      key: 'bridge:b1:cam1',
      sourceId: 'b1',
      sourceName: 'go2rtc',
      providerId: 'bridge',
      capabilities: { continuousStream: true, localAiSupported: true, dvrSupported: true, audio: true, cloudHistory: false, pushEvents: false },
      streams: [preferredHd, fallbackHd, sd]
    }
    setHdStatus(fallbackHd, 'unavailable')
    expect(cameraView(cam).qualities).toEqual(['HD', 'SD'])
  })
})

describe('alert snooze', () => {
  it('suppresses matching alerts while snoozed and resumes when cleared', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-snooze-'))
    const store = new Store(join(dir, 'alerts.json'))
    store.setMany({ disarmed: true, person: true })
    const opts = new AlertPreferences(store)
    const alert = { key: '1:10:event', camera: 'Driveway', kind: 'Person seen', arm: 'Disarmed', time: Date.now(), history: null }
    expect(opts.matches(alert)).toBe(true)
    opts.setSnoozeUntil(Date.now() + 60000)
    expect(opts.snoozedNow()).toBe(true)
    expect(opts.matches(alert)).toBe(false)
    opts.setSnoozeUntil(0)
    expect(opts.snoozedNow()).toBe(false)
    expect(opts.matches(alert)).toBe(true)
  })
  it('supports per-camera snooze without blocking other cameras', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-camsnooze-'))
    const store = new Store(join(dir, 'alerts.json'))
    store.setMany({ disarmed: true, person: true })
    const opts = new AlertPreferences(store)
    const living = { key: '1:10:local-motion:1', camera: 'Living Room', kind: 'Person seen', arm: 'Disarmed', time: Date.now(), history: null }
    const porch = { key: '1:11:local-motion:2', camera: 'Porch', kind: 'Person seen', arm: 'Disarmed', time: Date.now(), history: null }
    opts.setCameraSnoozeUntil('1:10', Date.now() + 60000)
    expect(opts.cameraSnoozedNow('1:10')).toBe(true)
    expect(opts.matches(living)).toBe(false)
    expect(opts.matches(porch)).toBe(true)
    opts.setCameraSnoozeUntil('1:10', 0)
    expect(opts.matches(living)).toBe(true)
  })
  it('unifies Local AI preview mode with the single Popups preview setting', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-preview-'))
    const opts = new AlertPreferences(new Store(join(dir, 'alerts.json')))
    opts.setPreviewMode('Live camera')
    expect(opts.localPreviewMode()).toBe('Snapshot + Live video')
    opts.setPreviewMode('Prefer recording (snapshot/live fallback)')
    expect(opts.localPreviewMode()).toBe('Recorded video')
    opts.setPreviewMode('Event snapshot')
    expect(opts.localPreviewMode()).toBe('Snapshot')
    opts.setPreviewMode('Text only')
    expect(opts.localPreviewMode()).toBe('Text only')
  })
  it('filters popups by source while keeping doorbell rings active in Smart detection mode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-popupsrc-'))
    const store = new Store(join(dir, 'alerts.json'))
    const opts = new AlertPreferences(store)
    const aiAlert = { key: '1:10:local-motion:1', camera: 'Driveway', kind: 'Person seen', arm: 'Disarmed', time: Date.now(), history: null }
    const camAlert = { key: '1:evt-1', camera: 'Driveway', kind: 'Person seen', arm: 'Disarmed', time: Date.now(), history: null }
    const doorbellAlert = { key: '1:evt-2', camera: 'Doorbell', kind: 'Doorbell pressed', arm: 'Disarmed', time: Date.now(), history: null }

    expect(opts.popupSource()).toBe('both')
    expect(opts.popupAllowedFor(aiAlert)).toBe(true)
    expect(opts.popupAllowedFor(camAlert)).toBe(true)
    expect(opts.popupAllowedFor(doorbellAlert)).toBe(true)

    store.set('popupSource', 'ai')
    expect(opts.popupAllowedFor(aiAlert)).toBe(true)
    expect(opts.popupAllowedFor(camAlert)).toBe(false)
    expect(opts.popupAllowedFor(doorbellAlert)).toBe(true)

    store.set('popupSource', 'camera')
    expect(opts.popupAllowedFor(aiAlert)).toBe(false)
    expect(opts.popupAllowedFor(camAlert)).toBe(true)
    expect(opts.popupAllowedFor(doorbellAlert)).toBe(true)
  })
})

describe('MediaRegistry malformed URLs', () => {
  it('returns 400 on malformed percent-encoding instead of throwing', async () => {
    const registry = new MediaRegistry(new LiveStreamHub())
    const response = await registry.handle(new Request('vlmedia://live/%ZZ'))
    expect(response.status).toBe(400)
  })
})

describe('ChunkQueue (O(1) stream framing)', () => {
  it('peeks uint32, finds newlines, and consumes exact lengths across split chunks', () => {
    const q = new ChunkQueue()
    q.push(Buffer.from([0x00, 0x01]))
    q.push(Buffer.from([0x02, 0x03, 0x41, 0x42, 0x0a, 0x58, 0x59]))
    expect(q.length).toBe(9)
    expect(q.peekUInt32BE()).toBe(0x00010203)
    expect(q.indexOfNewline()).toBe(6)
    expect(q.take(4)).toEqual(Buffer.from([0x00, 0x01, 0x02, 0x03]))
    expect(q.indexOfNewline()).toBe(2)
    expect(q.take(3).toString('latin1')).toBe('AB\n')
    expect(q.take(2).toString('latin1')).toBe('XY')
    expect(q.length).toBe(0)
  })
})

describe('drawZone include mode', () => {
  it('dims outside active zones via offscreen destination-out mask without clearing video pixels', () => {
    const src = readFileSync(join(__dirname, '..', 'src/renderer/src/components/boxes.ts'), 'utf8')
    expect(src).toContain("destination-out")
    expect(src).not.toContain('ctx.clearRect(')
  })
})

describe('LocalEventStore', () => {
  it('records, lists, removes and clears local AI events on disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vl-localevents-'))
    const store = new LocalEventStore(dir)
    const id = store.record({
      time: 1700000000000, camera: 'Driveway', cameraKey: '1:11', kind: 'Vehicle seen',
      confidence: 88, arm: 'Disarmed', pixels: null, width: 640, height: 360,
      boxes: [{ left: 10, top: 20, right: 200, bottom: 180, confidence: 88, label: 'vehicle' }], capMb: 250
    })
    expect(store.list()).toHaveLength(1)
    expect(store.get(id)?.kind).toBe('Vehicle seen')
    // Reloading from disk preserves saved events.
    const reloaded = new LocalEventStore(dir)
    expect(reloaded.list()).toHaveLength(1)
    reloaded.remove(id)
    expect(reloaded.list()).toHaveLength(0)
    reloaded.record({
      time: 1700000001000, camera: 'Porch', cameraKey: '1:10', kind: 'Person seen',
      confidence: 91, arm: 'Armed Stay', pixels: null, width: 640, height: 360, boxes: [], capMb: 250
    })
    reloaded.clear()
    expect(new LocalEventStore(dir).list()).toHaveLength(0)
  })

  it('never deletes unrelated user files when configured with a custom archive folder', () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'vl-root-'))
    const userVideosDir = mkdtempSync(join(tmpdir(), 'vl-user-videos-'))
    const personalFile = join(userVideosDir, 'family-vacation.mp4')
    writeFileSync(personalFile, 'do-not-delete')

    const store = new LocalEventStore(rootDir, userVideosDir)
    const id = store.record({
      time: 1700000002000, camera: 'Porch', cameraKey: '1:10', kind: 'Person seen',
      confidence: 90, arm: 'Disarmed', pixels: null, width: 640, height: 360, boxes: [], capMb: 250
    })
    expect(existsSync(personalFile)).toBe(true)
    expect(store.get(id)).toBeDefined()

    // Clearing the archive must remove ArgusView index/events but keep user's own files untouched.
    store.clear()
    expect(existsSync(personalFile)).toBe(true)
    expect(readFileSync(personalFile, 'utf8')).toBe('do-not-delete')
    expect(new LocalEventStore(rootDir, userVideosDir).list()).toHaveLength(0)
  })
})

describe('TimeShiftPlaylist 60-minute buffer capacity', () => {
  it('parses 1800-segment (60-minute, >64 KB) HLS playlists without failing', () => {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-MAP:URI="init.mp4"']
    for (let i = 1; i <= 1800; i++) {
      lines.push('#EXTINF:2.000000,', `segment-${String(i).padStart(8, '0')}.m4s`)
    }
    const text = lines.join('\n') + '\n'
    expect(text.length).toBeGreaterThan(65536)
    const parsed = TimeShiftPlaylist.parse(text, 1800)
    expect(parsed.segments).toHaveLength(1800)
    expect(parsed.initSegment).toBe('init.mp4')
  })
})

describe('webhooks', () => {
  it('validates http/https URLs and builds JSON, Discord and ntfy payloads safely', () => {
    expect(validWebhookUrl('https://ntfy.sh/test')?.hostname).toBe('ntfy.sh')
    expect(validWebhookUrl('http://192.168.1.50:8123/api/webhook/argusview')?.port).toBe('8123')
    expect(validWebhookUrl('file:///etc/passwd')).toBeNull()
    expect(validWebhookUrl('not a url')).toBeNull()

    const ev = { kind: 'Person lingering', camera: 'Driveway', cameraKey: '1:11', arm: 'Armed Stay', time: 1700000000000, source: 'ArgusView live detection', confidence: 92, snapshotDataUrl: 'data:image/jpeg;base64,AAAA' }
    const jsonReq = buildWebhookRequest({ enabled: true, url: 'http://ha.local/hook', format: 'json', secret: 's3cr3t', includeSnapshot: true }, ev)
    expect(jsonReq.headers['X-ArgusView-Secret']).toBe('s3cr3t')
    const parsed = JSON.parse(jsonReq.body as string)
    expect(parsed.event).toBe('Person lingering')
    expect(parsed.snapshot).toBe('data:image/jpeg;base64,AAAA')

    const discordReq = buildWebhookRequest({ enabled: true, url: 'https://discord.com/api/webhooks/1/2', format: 'discord', secret: '', includeSnapshot: false }, ev)
    expect(JSON.parse(discordReq.body as string).embeds[0].title).toBe('Person lingering')

    const ntfyReq = buildWebhookRequest({ enabled: true, url: 'https://ntfy.sh/home', format: 'ntfy', secret: '', includeSnapshot: false }, ev)
    expect(ntfyReq.headers.Priority).toBe('high')
    expect(ntfyReq.body).toContain('Driveway')

    const ntfySnap = buildWebhookRequest({ enabled: true, url: 'https://ntfy.sh/home', format: 'ntfy', secret: '', includeSnapshot: true }, ev)
    expect(ntfySnap.headers['Content-Type']).toBe('image/jpeg')
    expect(ntfySnap.headers.Filename).toBe('argusview-detection.jpg')
    expect(ntfySnap.headers.Message).toContain('Driveway')
    expect(ntfySnap.body).toBeInstanceOf(Uint8Array)
    expect((ntfySnap.body as Uint8Array).length).toBe(3)

    // Non-Latin-1 characters (emoji, smart quotes, em-dash, CRLF) must be stripped from HTTP headers.
    const unicodeEv = { ...ev, camera: 'Bob’s Porch 🎥\r\nInjected: bad' }
    const unicodeNtfy = buildWebhookRequest({ enabled: true, url: 'https://ntfy.sh/home', format: 'ntfy', secret: 'tok\r\n🚀', includeSnapshot: true }, unicodeEv)
    for (const [k, val] of Object.entries(unicodeNtfy.headers)) {
      expect(/^[\x20-\x7e]*$/.test(val), `header ${k} must be printable ASCII`).toBe(true)
    }
  })
})

describe('AI hardware auto-detection', () => {
  it('recommends Accurate (D-FINE-M) + DirectML GPU on NVIDIA/AMD systems', () => {
    const profile = classifyAiHardware({
      cpuModel: 'AMD Ryzen 7 7800X3D', cpuThreads: 16, totalRamGb: 32,
      gpuDevices: [{ vendorId: 0x10de, active: true }],
      glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)',
      hasAccurateModel: true
    })
    expect(profile.hasCapableGpu).toBe(true)
    expect(profile.gpuName).toContain('RTX 4070')
    expect(profile.recommendedModel).toBe('accurate')
    expect(profile.recommendedGpu).toBe(true)
  })
  it('recommends Accurate (D-FINE-M) on CPU for fast multi-core PCs without a discrete GPU', () => {
    const profile = classifyAiHardware({
      cpuModel: 'Intel Core i7-13700', cpuThreads: 16, totalRamGb: 16,
      gpuDevices: [{ vendorId: 0x1414, description: 'Microsoft Basic Render Driver' }],
      hasAccurateModel: true
    })
    expect(profile.hasCapableGpu).toBe(false)
    expect(profile.recommendedModel).toBe('accurate')
    expect(profile.recommendedGpu).toBe(false)
  })
  it('recommends Fast (YOLOX-s) on compact/low-RAM PCs', () => {
    const profile = classifyAiHardware({
      cpuModel: 'Intel N100', cpuThreads: 4, totalRamGb: 4,
      gpuDevices: [{ vendorId: 0x8086, description: 'Intel UHD Graphics' }],
      hasAccurateModel: true
    })
    expect(profile.recommendedModel).toBe('fast')
    expect(profile.recommendedGpu).toBe(false)
  })
})

describe('HttpRelay & MJPEG stream handling', () => {
  it('injects Authorization headers via loopback proxy and forces raw decode without -re for MJPEG', async () => {
    const { createServer } = await import('node:http')
    let seenAuth = ''
    const upstream = createServer((req, res) => {
      seenAuth = String(req.headers.authorization ?? '')
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' })
      res.end('ok-stream')
    })
    await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r))
    const upPort = (upstream.address() as { port: number }).port

    const relay = new HttpRelay()
    await relay.start()
    setHttpRelay(relay)
    try {
      const haStream = {
        label: 'SD',
        transport: 'mjpeg' as const,
        address: `http://127.0.0.1:${upPort}/api/camera_proxy_stream/camera.porch`,
        username: '',
        password: '',
        headers: { Authorization: 'Bearer super-secret-ha-token' }
      }
      expect(needsHttpRelay(haStream)).toBe(true)
      expect(shouldDecode(haStream)).toBe(true)

      const args = rtspInput(haStream, { realtime: true })
      expect(args).not.toContain('-re')
      const inputUrl = args[args.indexOf('-i') + 1]
      expect(inputUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/)
      expect(inputUrl).not.toContain('super-secret-ha-token')

      const res = await fetch(inputUrl)
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('ok-stream')
      expect(seenAuth).toBe('Bearer super-secret-ha-token')

      // Relative HLS segments & query params resolve cleanly under /<token>/
      const segUrl = new URL('segment_0.m4s?seq=1', inputUrl).toString()
      const segRes = await fetch(segUrl)
      expect(segRes.status).toBe(200)
      const rootQueryRes = await fetch(`${inputUrl.slice(0, -1)}?token=keep`)
      expect(rootQueryRes.status).toBe(200)

      // Embedded credentials in URL also trigger HttpRelay
      expect(needsHttpRelay({ label: 'SD', transport: 'hls', address: `http://user:pass@127.0.0.1:${upPort}/live.m3u8`, username: '', password: '' })).toBe(true)
    } finally {
      setHttpRelay(null)
      relay.stop()
      await new Promise<void>(r => upstream.close(() => r()))
    }
  })

  it('probes hardware encoders with rawvideo/pipe:0 instead of lavfi/testsrc2', () => {
    for (const enc of ['h264_nvenc', 'h264_amf', 'h264_qsv']) {
      const args = hardwareProbeArgs(enc)
      expect(args).not.toContain('lavfi')
      expect(args.join(' ')).not.toContain('testsrc2')
      expect(args).toContain('rawvideo')
      expect(args).toContain('pipe:0')
      expect(args).toContain(enc)
    }
  })

  it('classifies local IPv4/IPv6 LAN hosts strictly and rejects public IPv6', () => {
    expect(isLocalLanHost('192.168.1.10')).toBe(true)
    expect(isLocalLanHost('10.0.0.5')).toBe(true)
    expect(isLocalLanHost('::1')).toBe(true)
    expect(isLocalLanHost('[::1]')).toBe(true)
    expect(isLocalLanHost('[fc00::1]')).toBe(true)
    expect(isLocalLanHost('[fd12:3456::1]')).toBe(true)
    expect(isLocalLanHost('[fe80::1%eth0]')).toBe(true)
    expect(isLocalLanHost('[::ffff:192.168.1.5]')).toBe(true)
    expect(isLocalLanHost('[::ffff:c0a8:105]')).toBe(true)
    expect(isLocalLanHost('nvr-home')).toBe(true)
    expect(isLocalLanHost('camera.local')).toBe(true)

    expect(isLocalLanHost('2001:4860:4860::8888')).toBe(false)
    expect(isLocalLanHost('[2606:4700::1111]')).toBe(false)
    expect(isLocalLanHost('[::ffff:8.8.8.8]')).toBe(false)
    expect(isLocalLanHost('[::ffff:808:808]')).toBe(false)
    expect(isLocalLanHost('cam.example.com')).toBe(false)
    expect(isLocalLanHost('8.8.8.8')).toBe(false)

    const publicV6Args = rtspInput({ label: 'HD', transport: 'rtsp', address: 'rtsps://[2001:4860:4860::8888]:7441/live', username: '', password: '' })
    expect(publicV6Args).not.toContain('-tls_verify')
    const localV6Args = rtspInput({ label: 'HD', transport: 'rtsp', address: 'rtsps://[fe80::1]:7441/live', username: '', password: '' })
    expect(localV6Args).toContain('-tls_verify')
  })

  it('does not switch a camera to direct mode on FFmpeg auth/network/session-limit errors', () => {
    const fakeRelay = { ready: true, register: () => 'rtsp://127.0.0.1:1/tok', start: async () => {}, stop: () => {} } as unknown as Parameters<typeof setRelay>[0]
    setRelay(fakeRelay)
    const cam = { label: 'HD', transport: 'rtsp' as const, address: 'rtsp://192.168.1.55:554/live', username: 'u', password: 'p' }
    clearDirectHost('192.168.1.55')
    try {
      for (const err of ['401 Unauthorized', '453 Not Enough Bandwidth', 'Connection refused', 'Connection timed out', '503 Service Unavailable']) {
        markDirect('192.168.1.55', `no video through relay (${err})`)
        expect(usesRelay(cam)).toBe(true)
      }
      markDirect('192.168.1.55', 'unsupported camera authentication')
      expect(usesRelay(cam)).toBe(false)
    } finally {
      clearDirectHost('192.168.1.55')
      setRelay(null)
    }
  })

  it('strips enableSrtp on RTSPS URLs and applies -tls_verify 0 only for local LAN hosts', async () => {
    const { validateStreamUrl } = await import('../src/main/core/streamProbe')
    const cleaned = validateStreamUrl('rtsps://192.168.1.1:7441/AbCdEf123?enableSrtp')
    expect(cleaned.address).toBe('rtsps://192.168.1.1:7441/AbCdEf123')
    expect(cleaned.transport).toBe('rtsp')

    const lanArgs = rtspInput({ label: 'HD', transport: 'rtsp', address: 'rtsps://192.168.1.1:7441/AbCdEf123?enableSrtp', username: '', password: '' })
    expect(lanArgs).toContain('-tls_verify')
    expect(lanArgs[lanArgs.indexOf('-tls_verify') + 1]).toBe('0')
    expect(lanArgs[lanArgs.indexOf('-i') + 1]).toBe('rtsps://192.168.1.1:7441/AbCdEf123')

    const publicArgs = rtspInput({ label: 'HD', transport: 'rtsp', address: 'rtsps://cam.example.com:7441/live', username: '', password: '' })
    expect(publicArgs).not.toContain('-tls_verify')
  })
})
