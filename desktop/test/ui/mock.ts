// Development-only mock of the preload bridge so the real renderer can be screenshotted
// without a Vivint account. Data is fake.
import type { CameraCapabilities, CameraView, HistoryView, OnvifAddInput, PrefValue, RtspCameraInput, SourceSummary } from '../../src/shared/types'

const VIVINT_CAPS: CameraCapabilities = { continuousStream: true, localAiSupported: true, dvrSupported: true, audio: true, cloudHistory: true, pushEvents: true }
const BATTERY_CAPS: CameraCapabilities = { continuousStream: false, localAiSupported: false, dvrSupported: false, audio: true, cloudHistory: true, pushEvents: true }
const RTSP_CAPS: CameraCapabilities = { continuousStream: true, localAiSupported: true, dvrSupported: true, audio: false, cloudHistory: false, pushEvents: false }
const home = { sourceId: 'vivint:vivint-home', sourceName: 'Home Vivint', providerId: 'vivint' }
const garage = { sourceId: 'rtsp:garage-rtsp', sourceName: 'Garage RTSP', providerId: 'rtsp' }
// Two sources so the renderer shows multi-source badges and capability-aware controls.
const cameras: CameraView[] = [
  { name: 'Front Door', key: 'vivint:vivint-home:1:10', qualities: ['SD', 'HD'], ...home, capabilities: VIVINT_CAPS },
  { name: 'Driveway', key: 'vivint:vivint-home:1:11', qualities: ['SD', 'HD'], ...home, capabilities: VIVINT_CAPS },
  { name: 'Backyard', key: 'vivint:vivint-home:1:12', qualities: ['SD'], ...home, capabilities: BATTERY_CAPS },
  { name: 'Living Room', key: 'vivint:vivint-home:1:13', qualities: ['SD', 'HD'], ...home, capabilities: VIVINT_CAPS },
  { name: 'Garage Bay', key: 'rtsp:garage-rtsp:bay', qualities: ['SD', 'HD'], ...garage, capabilities: RTSP_CAPS },
  { name: 'Workshop', key: 'rtsp:garage-rtsp:workshop', qualities: ['SD'], ...garage, capabilities: RTSP_CAPS }
]
const events: HistoryView[] = [
  { id: 'e1', kind: 'Person seen', camera: 'Front Door', cameraKey: cameras[0].key, sourceId: home.sourceId, sourceName: home.sourceName, time: Date.now() - 6 * 60000, panel: '1', device: '10', system: false, playable: true, hasThumbnail: false },
  { id: 'e2', kind: 'Doorbell pressed', camera: 'Front Door', cameraKey: cameras[0].key, sourceId: home.sourceId, sourceName: home.sourceName, time: Date.now() - 42 * 60000, panel: '1', device: '10', system: false, playable: true, hasThumbnail: false },
  { id: 'e3', kind: 'Vehicle seen', camera: 'Driveway', cameraKey: cameras[1].key, sourceId: home.sourceId, sourceName: home.sourceName, time: Date.now() - 95 * 60000, panel: '1', device: '11', system: false, playable: false, hasThumbnail: false }
]
const prefs: Record<string, Record<string, PrefValue>> = { alerts: {}, security: {}, layout: {}, app: {} }
const now = Date.now()
const sources: SourceSummary[] = [
  { instanceId: 'vivint-home', providerId: 'vivint', label: 'Home Vivint', enabled: true, status: 'expiring', expiresAt: now + 2 * 86400000, daysRemaining: 2, cameraCount: 4 },
  { instanceId: 'garage-rtsp', providerId: 'rtsp', label: 'Garage RTSP', enabled: true, status: 'connected', cameraCount: 2 }
]
const listeners = new Map<string, Set<(p: unknown) => void>>()
const responses: Record<string, (...args: unknown[]) => unknown> = {
  'app:shown': () => true,
  'access:entry': () => ({ state: 'open', cameras, target: null, notificationOnly: false, fromNotification: false }),
  'access:state': () => ({ sessionUntil: now + 2 * 86400000 - 3600000, viewUntil: now + 86400000, settingsUntil: now + 300000, notificationOnly: false }),
  'access:setup-pin': () => ({ state: 'open', cameras, target: null, notificationOnly: false, fromNotification: false }),
  'sources:list': () => [...sources],
  'sources:rtsp-test': input => {
    const i = input as RtspCameraInput
    if (/fail|bad/i.test(i.hdUrl)) return { ok: false, detail: 'Connection refused by 192.168.1.50:554 — check the address, port and that RTSP is enabled on the camera.' }
    return { ok: true, codec: 'h264', resolution: '2560×1440', hasAudio: !/noaudio/i.test(i.hdUrl), latencyMs: 184, detail: 'Opened the HD stream and decoded the first frame.' }
  },
  'sources:rtsp-add': input => {
    const i = input as RtspCameraInput
    const id = `rtsp-${Date.now().toString(36)}`
    const src = { sourceId: `rtsp:${id}`, sourceName: i.groupLabel || i.name, providerId: 'rtsp' }
    cameras.push({ name: i.name, key: `rtsp:${id}:main`, qualities: i.sdUrl ? ['SD', 'HD'] : ['HD'], ...src, capabilities: { ...RTSP_CAPS, audio: i.audio !== false } })
    const source: SourceSummary = { instanceId: id, providerId: 'rtsp', label: src.sourceName, enabled: true, status: 'connected', cameraCount: 1 }
    sources.push(source)
    return { source, cameras: [...cameras] }
  },
  'sources:onvif-discover': async () => {
    await new Promise(r => window.setTimeout(r, 1400))
    return [
      { xaddr: 'http://192.168.1.64/onvif/device_service', host: '192.168.1.64', port: 80, name: 'Reolink RLC-810A', hardware: 'RLC-810A' },
      { xaddr: 'http://192.168.1.71:8000/onvif/device_service', host: '192.168.1.71', port: 8000, name: 'Hikvision DS-2CD2143G2', hardware: 'DS-2CD2143G2-I' },
      { xaddr: 'http://192.168.1.88/onvif/device_service', host: '192.168.1.88', port: 80, name: 'IPC' }
    ]
  },
  'sources:onvif-inspect': async (xaddr, username, password) => {
    await new Promise(r => window.setTimeout(r, 700))
    if (!username || !password) throw new Error('The camera rejected the sign-in. Check the ONVIF username and password.')
    const raw = String(xaddr)
    const url = /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}/onvif/device_service`
    return {
      xaddr: url, name: 'Reolink RLC-810A', manufacturer: 'Reolink', model: 'RLC-810A', hasHd: true, hasSd: true, hasAudio: true,
      profiles: [
        { token: 'main', name: 'MainStream', width: 3840, height: 2160, encoding: 'H265', hasAudio: true },
        { token: 'sub', name: 'SubStream', width: 640, height: 360, encoding: 'H264', hasAudio: true }
      ]
    }
  },
  'sources:onvif-add': input => {
    const i = input as OnvifAddInput
    const id = `onvif-${Date.now().toString(36)}`
    const name = i.name || 'ONVIF camera'
    const src = { sourceId: `onvif:${id}`, sourceName: i.groupLabel || 'Local ONVIF', providerId: 'onvif' }
    cameras.push({ name, key: `onvif:${id}:main`, qualities: ['SD', 'HD'], ...src, capabilities: { ...RTSP_CAPS, audio: true } })
    const source: SourceSummary = { instanceId: id, providerId: 'onvif', label: src.sourceName, enabled: true, status: 'connected', cameraCount: 1 }
    sources.push(source)
    return { source, cameras: [...cameras] }
  },
  'sources:remove': id => {
    const idx = sources.findIndex(s => s.instanceId === id)
    if (idx >= 0) {
      const [s] = sources.splice(idx, 1)
      for (let c = cameras.length - 1; c >= 0; c--) if (cameras[c].sourceId === `${s.providerId}:${s.instanceId}`) cameras.splice(c, 1)
    }
    return { sources: [...sources], cameras: [...cameras] }
  },
  'prefs:get': () => prefs,
  'prefs:set': (scope, key, value) => { prefs[scope as string][key as string] = value as PrefValue; return prefs },
  'prefs:set-many': (scope, values) => { Object.assign(prefs[scope as string], values as Record<string, PrefValue>); return prefs },
  'prefs:profile': () => prefs,
  'prefs:preview-mode': () => prefs,
  'prefs:alert-cameras': () => cameras.map(c => ({ key: c.key, name: c.name, enabled: true })),
  'prefs:set-alert-cameras': () => prefs,
  'prefs:local-camera-get': () => '',
  'prefs:local-cameras-get': () => [cameras[0].key, cameras[4].key],
  'motion:statuses': () => [
    { cameraKey: cameras[0].key, state: 'monitoring', mode: 'AI person', engine: 'Live', fps: 4, inferenceMs: 22, lastFrameAt: now, lastDetectionAt: 0, status: 'Watching', error: '' }
  ],
  'motion:hardware': () => ({
    cpuModel: 'AMD Ryzen 7 7800X3D', cpuThreads: 16, totalRamGb: 32, gpuName: 'NVIDIA GeForce RTX 5070 Ti', hasCapableGpu: true, hasAccurateModel: true,
    recommendedModel: 'accurate', recommendedGpu: true, summary: 'NVIDIA GeForce RTX 5070 Ti · 32 GB memory',
    reason: 'Your NVIDIA GeForce RTX 5070 Ti graphics card can run the most accurate detection, giving you the fewest false alerts while barely using your processor.'
  }),
  'local-events:list': () => ({ items: [], bytes: 0 }),
  'local-events:dir': () => ({ dir: 'C:\\ArgusView\\local-events', custom: false }),
  'popout:saved-count': () => 0,
  'popout:restore': () => 0,
  'alerts:dnd': on => { prefs.alerts.dnd = Boolean(on); return prefs },
  'alerts:snooze': () => ({ until: 0 }),
  'history:overview': () => ({ arm: 'Armed Stay', dvr: false, historyAvailable: true, events, signature: 'x' }),
  'stream:open': () => { throw new Error('Unavailable') },
  'app:version': () => '0.56.0',
  'update:status': () => ({ state: 'not-configured', version: '', detail: 'Automatic updates are not configured for this build.' })
}
window.vintlens = {
  invoke: async (channel: string, ...args: unknown[]) => (responses[channel] ? responses[channel](...args) : undefined),
  send: () => {},
  on: (channel: string, listener: (p: unknown) => void) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set())
    listeners.get(channel)!.add(listener)
    return () => listeners.get(channel)!.delete(listener)
  }
}
