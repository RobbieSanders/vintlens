import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { describe, it } from 'node:test'
import { cleanRtspsUrl, isLanHost, mapUniFiEventKind, mergeCookies, normalizeConsoleUrl, sanitizeApiKey, type SecretStore } from '../src/client'
import { EventDeduplicator, UniFiEventsSubscriber, buildMaskedWsFrame, decodeProtectUpdatePacket, parseIntegrationEventMessage } from '../src/eventsWs'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import unifiPlugin from '../src/index'

function makeSecretStore(initial: Record<string, string> = {}): SecretStore {
  const bag: Record<string, string> = { ...initial }
  return {
    get: k => bag[k],
    getAll: () => ({ ...bag }),
    set: async (k, v) => { bag[k] = v },
    setMany: async vals => { Object.assign(bag, vals) },
    delete: async k => { delete bag[k] },
    clear: async () => { for (const k of Object.keys(bag)) delete bag[k] }
  }
}

describe('UniFi Protect URL & event helpers', () => {
  it('enforces local LAN console addresses and strips ?enableSrtp from RTSPS URLs', () => {
    assert.equal(isLanHost('192.168.1.1'), true)
    assert.equal(isLanHost('10.0.0.5'), true)
    assert.equal(isLanHost('udm.local'), true)
    assert.equal(isLanHost('::1'), true)
    assert.equal(isLanHost('[fe80::1%eth0]'), true)
    assert.equal(isLanHost('[fd12::1]'), true)
    assert.equal(isLanHost('[::ffff:192.168.1.5]'), true)
    assert.equal(isLanHost('evil.example.com'), false)
    assert.equal(isLanHost('2001:4860:4860::8888'), false)
    assert.equal(isLanHost('[::ffff:8.8.8.8]'), false)
    assert.equal(isLanHost('169.254.169.254'), false)

    assert.throws(() => sanitizeApiKey('valid\r\nX-Injected: 1'), /invalid characters/i)
    assert.equal(mergeCookies('TOKEN=old; OTHER=keep', ['TOKEN=new; Path=/; HttpOnly']), 'TOKEN=new; OTHER=keep')

    assert.equal(normalizeConsoleUrl('192.168.1.1').toString(), 'https://192.168.1.1/')
    assert.throws(() => normalizeConsoleUrl('https://evil.example.com'), /local network/)

    assert.equal(
      cleanRtspsUrl('rtsps://192.168.1.1:7441/AbCdEf123456?enableSrtp'),
      'rtsps://192.168.1.1:7441/AbCdEf123456'
    )
    assert.equal(cleanRtspsUrl('rtsps://public.example.com:7441/stream'), null)
  })

  it('maps UniFi Protect event types and Integration v1 WebSocket frames', () => {
    assert.equal(mapUniFiEventKind('ring'), 'Doorbell pressed')
    assert.equal(mapUniFiEventKind('smartDetectZone', ['person']), 'Person seen')
    assert.equal(mapUniFiEventKind('smartDetectZone', ['vehicle']), 'Vehicle seen')
    assert.equal(mapUniFiEventKind('smartDetectZone', ['animal']), 'Animal seen')
    assert.equal(mapUniFiEventKind('smartDetectLoiterZone', ['person']), 'Person lingering')
    assert.equal(mapUniFiEventKind('motion'), 'Motion detected')

    const parsed = parseIntegrationEventMessage(JSON.stringify({
      type: 'add',
      item: { modelKey: 'event', id: 'evt-1', device: 'cam-door', type: 'ring', start: 1700000000000 }
    }))
    assert.deepEqual(parsed, { id: 'evt-1', cameraId: 'cam-door', kind: 'Doorbell pressed', time: 1700000000000 })

    // Classic /proxy/protect/ws/updates binary packet (including zlib-deflated payload block)
    const packBlock = (obj: unknown, compress: boolean): Buffer => {
      const raw = Buffer.from(JSON.stringify(obj), 'utf8')
      const data = compress ? deflateSync(raw) : raw
      const hdr = Buffer.alloc(8)
      hdr[0] = 1; hdr[1] = 1; hdr[2] = compress ? 1 : 0; hdr[3] = 0
      hdr.writeUInt32BE(data.length, 4)
      return Buffer.concat([hdr, data])
    }
    const packet = Buffer.concat([
      packBlock({ action: 'add', modelKey: 'event', id: 'local-ws-1' }, false),
      packBlock({ id: 'local-ws-1', camera: 'cam-porch', type: 'smartDetectZone', smartDetectTypes: ['person'], start: 1700000001234 }, true)
    ])
    assert.deepEqual(decodeProtectUpdatePacket(packet), {
      id: 'local-ws-1',
      cameraId: 'cam-porch',
      kind: 'Person seen',
      time: 1700000001234
    })
  })
})

describe('UniFi Protect Official Integration API v1 (API Key)', () => {
  it('connects with API key, auto-enables RTSPS streams, lists HD/SD cameras, and fetches snapshots', async () => {
    let createdStreams = false
    const server = createServer((req, res) => {
      if (req.headers['x-api-key'] !== 'unifi-test-key') {
        res.writeHead(401); res.end('Unauthorized'); return
      }
      if (req.url === '/proxy/protect/integration/v1/meta/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ applicationVersion: '5.2.0' }))
        return
      }
      if (req.url === '/proxy/protect/integration/v1/cameras') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify([
          { id: 'cam1', name: 'G4 Doorbell Pro', state: 'CONNECTED', featureFlags: { hasMic: true } }
        ]))
        return
      }
      if (req.url === '/proxy/protect/integration/v1/cameras/cam1/rtsps-stream') {
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(createdStreams ? {
            high: 'rtsps://127.0.0.1:7441/highAlias?enableSrtp',
            medium: 'rtsps://127.0.0.1:7441/medAlias?enableSrtp'
          } : {}))
          return
        }
        if (req.method === 'POST') {
          createdStreams = true
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            high: 'rtsps://127.0.0.1:7441/highAlias?enableSrtp',
            medium: 'rtsps://127.0.0.1:7441/medAlias?enableSrtp'
          }))
          return
        }
      }
      if (req.url?.startsWith('/proxy/protect/integration/v1/cameras/cam1/snapshot')) {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' })
        res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
        return
      }
      res.writeHead(404); res.end()
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port

    try {
      const secrets = makeSecretStore()
      const conn = await unifiPlugin.connect('inst-1', { host: `http://127.0.0.1:${port}`, apiKey: 'unifi-test-key' }, secrets)
      assert.equal(conn.status, 'connected')
      assert.equal(createdStreams, true)

      const cams = await unifiPlugin.listCameras('inst-1', secrets, 'Home UNVR')
      assert.equal(cams.length, 1)
      assert.equal(cams[0].name, 'G4 Doorbell Pro')
      assert.equal(cams[0].streams.length, 2)
      assert.equal(cams[0].streams[0].label, 'HD')
      assert.equal(cams[0].streams[0].address, 'rtsps://127.0.0.1:7441/highAlias')
      assert.equal(cams[0].streams[1].label, 'SD')
      assert.equal(cams[0].streams[1].address, 'rtsps://127.0.0.1:7441/medAlias')
      assert.equal(cams[0].capabilities.pushEvents, true)
      assert.equal(cams[0].capabilities.localAiSupported, true)

      const snap = await unifiPlugin.fetchSnapshot('inst-1', cams[0].key, secrets)
      assert.ok(snap?.startsWith('data:image/jpeg;base64,'))
    } finally {
      await new Promise<void>(r => server.close(() => r()))
    }
  })
})

describe('UniFi Protect Classic Local Account (username/password)', () => {
  it('logs in via /api/auth/login, reads bootstrap HD/SD channels, and fetches NVR events & thumbnails', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/api/auth/login' && req.method === 'POST') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': ['TOKEN=jwt-local-token; Path=/; HttpOnly'],
          'X-CSRF-Token': 'csrf-123'
        })
        res.end(JSON.stringify({ unique_id: 'u1' }))
        return
      }
      if (!String(req.headers.cookie ?? '').includes('TOKEN=jwt-local-token')) {
        res.writeHead(401); res.end('Unauthorized'); return
      }
      if (req.url === '/proxy/protect/api/bootstrap') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          nvr: { host: '127.0.0.1', ports: { rtsps: 7441, rtsp: 7447 } },
          cameras: [{
            id: 'cam-driveway',
            name: 'G5 Bullet Driveway',
            state: 'CONNECTED',
            featureFlags: { hasMic: true },
            channels: [
              { id: 0, name: 'High', isRtspEnabled: true, rtspAlias: 'hd-alias', width: 2688, height: 1512 },
              { id: 1, name: 'Medium', isRtspEnabled: true, rtspAlias: 'sd-alias', width: 1280, height: 720 },
              { id: 2, name: 'Low', isRtspEnabled: false, rtspAlias: null, width: 640, height: 360 }
            ]
          }]
        }))
        return
      }
      if (req.url?.startsWith('/proxy/protect/api/events?')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify([
          { id: 'ev99', type: 'smartDetectZone', smartDetectTypes: ['vehicle'], camera: 'cam-driveway', start: Date.now() - 5000, thumbnail: 'e-ev99' }
        ]))
        return
      }
      if (req.url?.startsWith('/proxy/protect/api/events/ev99/thumbnail')) {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' })
        res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
        return
      }
      res.writeHead(404); res.end()
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port

    try {
      const secrets = makeSecretStore()
      const conn = await unifiPlugin.connect('inst-2', { host: `http://127.0.0.1:${port}`, username: 'argus', password: 'pw' }, secrets)
      assert.equal(conn.status, 'connected')

      const cams = await unifiPlugin.listCameras('inst-2', secrets, 'Office UDM')
      assert.equal(cams.length, 1)
      assert.equal(cams[0].streams[0].address, 'rtsps://127.0.0.1:7441/hd-alias')
      assert.equal(cams[0].streams[1].address, 'rtsps://127.0.0.1:7441/sd-alias')
      assert.equal(cams[0].capabilities.cloudHistory, true)

      const ov = await unifiPlugin.fetchOverview('inst-2', false, secrets, 'Office UDM')
      assert.equal(ov.historyAvailable, true)
      assert.equal(ov.events.length, 1)
      assert.equal(ov.events[0].kind, 'Vehicle seen')
      assert.equal(ov.events[0].camera, 'G5 Bullet Driveway')

      const thumb = await unifiPlugin.fetchThumbnail('inst-2', ov.events[0], secrets)
      assert.ok(thumb?.startsWith('data:image/jpeg;base64,'))

      const polled = await unifiPlugin.pollAlerts('inst-2', false, secrets, 'Office UDM')
      assert.equal(polled.historyResponses, 1)
      assert.equal(polled.events[0].arm, 'Always')
    } finally {
      await new Promise<void>(r => server.close(() => r()))
    }
  })

  it('handles API-key-only pollAlerts cleanly, falls back for 2-channel cameras, and decodes fragmented WS frames + control frame caps', async () => {
    // 1. Control frame cap (RFC 6455 <= 125 bytes) never throws RangeError
    const pong = buildMaskedWsFrame(0xA, Buffer.alloc(200, 0x41))
    assert.equal(pong[1] & 0x7f, 125)

    // 2. Deduplicator blocks repeated updates but permits Motion -> Person upgrade
    const dedup = new EventDeduplicator()
    assert.deepEqual(dedup.accept({ id: 'e1', kind: 'Motion detected' }), { emit: true })
    assert.deepEqual(dedup.accept({ id: 'e1', kind: 'Motion detected' }), { emit: false })
    assert.deepEqual(dedup.accept({ id: 'e1', kind: 'Person seen' }), { emit: true, suffix: 'Person seen' })
    assert.deepEqual(dedup.accept({ id: 'e1', kind: 'Person seen' }), { emit: false })

    // 3. 2-channel camera fallback + API-key-only pollAlerts neutral response + fragmented WebSocket message
    const receivedEvents: Array<{ id: string; cameraId: string; kind: string; time: number; alertKeySuffix?: string }> = []
    const server = createServer((req, res) => {
      if (req.url === '/proxy/protect/integration/v1/meta/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return
      }
      if (req.url === '/proxy/protect/integration/v1/cameras') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify([{ id: 'cam2ch', name: 'G4 Instant', state: 'CONNECTED' }]))
        return
      }
      if (req.url === '/proxy/protect/integration/v1/cameras/cam2ch/rtsps-stream') {
        if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return }
        let body = ''
        req.on('data', c => { body += c })
        req.on('end', () => {
          const parsed = JSON.parse(body) as { qualities: string[] }
          if (parsed.qualities.includes('medium')) { res.writeHead(400); res.end('no medium'); return }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ high: 'rtsps://127.0.0.1:7441/hi2ch', low: 'rtsps://127.0.0.1:7441/lo2ch' }))
        })
        return
      }
      res.writeHead(404); res.end()
    })
    const wsSockets = new Set<import('node:stream').Duplex>()
    server.on('upgrade', (req, socket) => {
      wsSockets.add(socket)
      socket.on('close', () => wsSockets.delete(socket))
      const key = String(req.headers['sec-websocket-key'] ?? '')
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      const msg = Buffer.from(JSON.stringify({
        type: 'add',
        item: { modelKey: 'event', id: 'ws-frag-1', device: 'cam2ch', type: 'smartDetectLine', smartDetectTypes: ['person'], start: Date.now() }
      }), 'utf8')
      const mid = Math.floor(msg.length / 2)
      const part1 = msg.subarray(0, mid)
      const part2 = msg.subarray(mid)
      const frame = (b0: number, payload: Buffer): Buffer => {
        if (payload.length < 126) return Buffer.concat([Buffer.from([b0, payload.length]), payload])
        const h = Buffer.alloc(4); h[0] = b0; h[1] = 126; h.writeUInt16BE(payload.length, 2)
        return Buffer.concat([h, payload])
      }
      // Fragment 1: FIN=0, opcode=0x1 (text)
      socket.write(frame(0x01, part1))
      // Fragment 2: FIN=1, opcode=0x0 (continuation)
      socket.write(frame(0x80, part2))
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port

    let sub: UniFiEventsSubscriber | null = null
    try {
      const secrets = makeSecretStore()
      const conn = await unifiPlugin.connect('inst-3', { host: `http://127.0.0.1:${port}`, apiKey: 'key-2ch' }, secrets)
      assert.equal(conn.status, 'connected')
      const pollRes = await unifiPlugin.pollAlerts('inst-3', false, secrets, 'UNVR')
      assert.equal(pollRes.historyResponses, 1)
      assert.equal(pollRes.historyFailures, 0)

      sub = new UniFiEventsSubscriber(new URL(`http://127.0.0.1:${port}`), () => secrets.get('apiKey') ?? '', {
        onStatus: () => {},
        onEvent: ev => receivedEvents.push(ev)
      })
      sub.start()
      for (let i = 0; i < 40 && receivedEvents.length === 0; i++) await new Promise(r => setTimeout(r, 25))
      assert.equal(receivedEvents.length, 1)
      assert.equal(receivedEvents[0].id, 'ws-frag-1')
      assert.equal(receivedEvents[0].kind, 'Person seen')
    } finally {
      sub?.close()
      for (const s of wsSockets) s.destroy()
      server.closeAllConnections?.()
      await new Promise<void>(r => server.close(() => r()))
    }
  })
})
