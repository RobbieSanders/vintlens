// Development-only mock of the preload bridge so the real renderer can be screenshotted
// without real cameras or accounts. Data is fake.
import type { BridgeAddInput, BridgeUpdateInput, CameraCapabilities, EditableBridgeInfo, CameraView, HistoryView, InstalledPluginInfo, OnvifAddInput, PrefValue, RtspCameraInput, SourceSummary } from '../../src/shared/types'

const NVR_CAPS: CameraCapabilities = { continuousStream: true, localAiSupported: true, dvrSupported: true, audio: true, cloudHistory: true, pushEvents: true }
const BATTERY_CAPS: CameraCapabilities = { continuousStream: false, localAiSupported: false, dvrSupported: false, audio: true, cloudHistory: true, pushEvents: true }
const RTSP_CAPS: CameraCapabilities = { continuousStream: true, localAiSupported: true, dvrSupported: true, audio: false, cloudHistory: false, pushEvents: false }
const home = { sourceId: 'rtsp:home-nvr', sourceName: 'Home NVR', providerId: 'rtsp' }
const cloud = { sourceId: 'community-cloud:cloud-home', sourceName: 'Community Cloud', providerId: 'community-cloud' }
const garage = { sourceId: 'bridge:garage-go2rtc', sourceName: 'Garage go2rtc', providerId: 'bridge' }
// Three sources (built-in RTSP + bridge, plus an installed plugin) so the renderer shows multi-source badges and capability-aware controls.
const cameras: CameraView[] = [
  { name: 'Front Door', key: 'community-cloud:cloud-home:doorbell', qualities: ['SD', 'HD'], ...cloud, capabilities: { ...NVR_CAPS, cloudHistory: true, pushEvents: true } },
  { name: 'Driveway', key: 'rtsp:home-nvr:ch1', qualities: ['SD', 'HD'], ...home, capabilities: NVR_CAPS },
  { name: 'Backyard', key: 'community-cloud:cloud-home:backyard', qualities: ['SD'], ...cloud, capabilities: BATTERY_CAPS },
  { name: 'Living Room', key: 'rtsp:home-nvr:ch2', qualities: ['SD', 'HD'], ...home, capabilities: NVR_CAPS },
  { name: 'Garage Bay', key: 'bridge:garage-go2rtc:bay', qualities: ['SD', 'HD'], ...garage, capabilities: RTSP_CAPS },
  { name: 'Workshop', key: 'bridge:garage-go2rtc:workshop', qualities: ['SD'], ...garage, capabilities: RTSP_CAPS }
]
const events: HistoryView[] = [
  { id: 'e1', kind: 'Person seen', camera: 'Front Door', cameraKey: cameras[0].key, sourceId: cloud.sourceId, sourceName: cloud.sourceName, time: Date.now() - 6 * 60000, panel: '1', device: '10', system: false, playable: true, hasThumbnail: false },
  { id: 'e2', kind: 'Doorbell pressed', camera: 'Front Door', cameraKey: cameras[0].key, sourceId: cloud.sourceId, sourceName: cloud.sourceName, time: Date.now() - 42 * 60000, panel: '1', device: '10', system: false, playable: true, hasThumbnail: false },
  { id: 'e3', kind: 'Vehicle seen', camera: 'Backyard', cameraKey: cameras[2].key, sourceId: cloud.sourceId, sourceName: cloud.sourceName, time: Date.now() - 95 * 60000, panel: '1', device: '12', system: false, playable: false, hasThumbnail: false }
]
const prefs: Record<string, Record<string, PrefValue>> = { alerts: {}, security: {}, layout: {}, app: {} }
const now = Date.now()
const sources: SourceSummary[] = [
  { instanceId: 'home-nvr', providerId: 'rtsp', label: 'Home NVR', enabled: true, status: 'connected', cameraCount: 2 },
  { instanceId: 'cloud-home', providerId: 'community-cloud', label: 'Community Cloud', enabled: true, status: 'expiring', expiresAt: now + 2 * 86400000, daysRemaining: 2, cameraCount: 2 },
  { instanceId: 'garage-go2rtc', providerId: 'bridge', label: 'Garage go2rtc', enabled: true, status: 'connected', cameraCount: 2 }
]
// Saved home-hub settings for the in-place Edit dialog (secrets are only ever reported as has*/booleans).
const bridgeConfigs = new Map<string, EditableBridgeInfo>([
  ['garage-go2rtc', { instanceId: 'garage-go2rtc', kind: 'go2rtc', baseUrl: 'http://192.168.1.20:1984', label: 'Garage go2rtc', username: 'admin', hasPassword: true, hasToken: false, rtspPort: 8554, preferWebRtc: false }]
])
const listeners = new Map<string, Set<(p: unknown) => void>>()
const emit = (channel: string, payload: unknown): void => { listeners.get(channel)?.forEach(l => l(payload)) }
const delay = (ms: number): Promise<void> => new Promise(r => window.setTimeout(r, ms))
// One sample connector plugin so the declarative setup form + 2-step verify can be previewed.
const plugins: InstalledPluginInfo[] = [
  {
    id: 'community-cloud', name: 'Community Cloud', version: '1.0.0', author: 'ArgusView community', homepage: 'https://github.com/example/argusview-community-cloud',
    description: 'Sample cloud connector with a 30-day sign-in, cloud history and push alerts.', capabilities: ['rtsp', 'history', 'pushEvents'], status: 'running',
    setupSchema: [
      { name: 'label', type: 'text', label: 'Source name', placeholder: 'Community Cloud' },
      { name: 'email', type: 'email', label: 'Account email', placeholder: 'you@example.com', required: true },
      { name: 'password', type: 'password', label: 'Account password', placeholder: 'Password', required: true, secret: true }
    ]
  },
  {
    id: 'ring-community', name: 'Ring (Community)', version: '0.4.2', author: 'ring-connector contributors', homepage: 'https://github.com/example/argusview-ring',
    description: 'Live view, motion and doorbell alerts from Ring cameras and doorbells.', capabilities: ['webrtc', 'history', 'pushEvents'], status: 'running',
    setupSchema: [
      { name: 'email', type: 'email', label: 'Ring email', placeholder: 'you@example.com', required: true },
      { name: 'password', type: 'password', label: 'Ring password', placeholder: 'Password', required: true, secret: true }
    ]
  }
]
const pluginResult = (installed: InstalledPluginInfo): { installed: InstalledPluginInfo; plugins: InstalledPluginInfo[] } => {
  const idx = plugins.findIndex(p => p.id === installed.id)
  if (idx >= 0) plugins[idx] = installed; else plugins.push(installed)
  emit('plugins:updated', [...plugins])
  return { installed, plugins: [...plugins] }
}
const pendingPlugin: { id: string; label: string } = { id: '', label: '' }
const responses: Record<string, (...args: unknown[]) => unknown> = {
  'plugins:list': () => [...plugins],
  'plugins:pending-install': () => null,
  'plugins:clear-pending-install': () => undefined,
  'plugins:browse-community': () => undefined,
  'plugins:catalog': async () => ({
    sourceUrl: 'https://robbiesanders.github.io/argusview-plugins',
    plugins: [
      {
        id: 'acme-cloud',
        name: 'Acme Cloud Connector',
        brand: 'Acme',
        version: '1.2.0',
        author: 'Community',
        summary: 'Connect your Acme cameras for live viewing and alerts.',
        tags: ['Cloud', 'Live HD/SD'],
        downloadUrl: 'https://robbiesanders.github.io/argusview-plugins/downloads/acme.avplugin',
        unofficial: true
      }
    ]
  }),
  'plugins:install-zip': async () => {
    await delay(900)
    return pluginResult({
      id: 'eufy-community', name: 'Eufy Security', version: '1.1.0', author: 'eufy-bridge', description: 'Eufy HomeBase and standalone cameras over the local P2P bridge.',
      capabilities: ['rtsp', 'pushEvents'], status: 'running',
      setupSchema: [
        { name: 'username', type: 'email', label: 'Eufy account email', placeholder: 'you@example.com', required: true },
        { name: 'password', type: 'password', label: 'Eufy password', required: true, secret: true },
        { name: 'country', type: 'text', label: 'Country code', placeholder: 'US' }
      ]
    })
  },
  'plugins:install-folder': async () => {
    await delay(700)
    return pluginResult({
      id: 'wyze-bridge', name: 'Wyze Bridge', version: '0.9.0-dev', description: 'Development build loaded from a local folder.', capabilities: ['rtsp', 'hls'],
      status: 'crashed', error: 'Plugin process exited with code 1: Cannot find module "./dist/index.js".', setupSchema: [{ name: 'host', type: 'url', label: 'Bridge URL', placeholder: 'http://192.168.1.20:5000', required: true }]
    })
  },
  'plugins:install-url': async url => {
    await delay(1200)
    if (/fail|bad/i.test(String(url))) throw new Error('The download didn’t contain a valid ArgusView plugin manifest (argusview-plugin.json).')
    return pluginResult({
      id: 'unifi-protect', name: 'UniFi Protect', version: '2.0.1', author: 'protect-connector', description: 'Cameras and smart detections from a UniFi Protect console.',
      capabilities: ['rtsp', 'history', 'pushEvents'], status: 'running',
      setupSchema: [
        { name: 'host', type: 'url', label: 'Console address', placeholder: 'https://192.168.1.1', required: true },
        { name: 'username', type: 'text', label: 'Local username', placeholder: 'argusview', required: true },
        { name: 'password', type: 'password', label: 'Password', required: true, secret: true },
        { name: 'label', type: 'text', label: 'Console name', placeholder: 'Dream Machine' }
      ]
    })
  },
  'plugins:uninstall': id => {
    const idx = plugins.findIndex(p => p.id === id)
    if (idx >= 0) plugins.splice(idx, 1)
    for (let s = sources.length - 1; s >= 0; s--) {
      if (sources[s].providerId !== id) continue
      const [gone] = sources.splice(s, 1)
      for (let c = cameras.length - 1; c >= 0; c--) if (cameras[c].sourceId === `${gone.providerId}:${gone.instanceId}`) cameras.splice(c, 1)
    }
    emit('plugins:updated', [...plugins])
    return { plugins: [...plugins], sources: [...sources], cameras: [...cameras] }
  },
  'sources:plugin-connect': async (pluginId, config, label) => {
    await delay(900)
    const cfg = config as Record<string, string>
    if (/wrong/i.test(cfg.password ?? '')) throw new Error('The account rejected that email and password.')
    pendingPlugin.id = String(pluginId); pendingPlugin.label = String(label || pluginId)
    return { status: 'mfa_required', prompt: 'Enter the 6-digit code sent to your phone ending in 42.' }
  },
  'sources:plugin-verify': async (pluginId, code) => {
    await delay(800)
    if (String(code) === '000000') throw new Error('That code didn’t work. Sign in again to get a new one.')
    const id = `${String(pluginId)}-${Date.now().toString(36)}`
    const src = { sourceId: `${String(pluginId)}:${id}`, sourceName: pendingPlugin.label, providerId: String(pluginId) }
    cameras.push({ name: 'Front Porch', key: `${src.sourceId}:porch`, qualities: ['HD'], ...src, capabilities: BATTERY_CAPS })
    cameras.push({ name: 'Side Gate', key: `${src.sourceId}:gate`, qualities: ['HD'], ...src, capabilities: BATTERY_CAPS })
    const source: SourceSummary = { instanceId: id, providerId: String(pluginId), label: pendingPlugin.label, enabled: true, status: 'connected', cameraCount: 2 }
    sources.push(source)
    return { status: 'connected', source, cameras: [...cameras] }
  },
  'sources:plugin-renew': async (_instanceId, config) => {
    await delay(900)
    if (/wrong/i.test((config as Record<string, string>).password ?? '')) throw new Error('The account rejected that email and password.')
    return { status: 'mfa_required', prompt: 'Enter the 6-digit code sent to your phone ending in 42.' }
  },
  'sources:plugin-renew-verify': async (instanceId, code) => {
    await delay(800)
    if (String(code) === '000000') throw new Error('That code didn’t work. Sign in again to get a new one.')
    const source = sources.find(s => s.instanceId === instanceId)
    if (!source) throw new Error('This source no longer exists.')
    Object.assign(source, { status: 'connected', expiresAt: Date.now() + 30 * 86400000, daysRemaining: 30 })
    return { status: 'connected', source: { ...source }, cameras: [...cameras] }
  },
  'sources:cancel-auth': () => { pendingPlugin.id = '' },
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
  'sources:camera-get': (id, cameraKey) => {
    const cam = cameras.find(c => c.key === cameraKey)
    const src = sources.find(s => s.instanceId === id)
    return {
      instanceId: String(id),
      cameraKey: String(cameraKey),
      providerId: src?.providerId === 'onvif' ? 'onvif' : 'rtsp',
      name: cam?.name ?? 'Camera',
      hdUrl: 'rtsp://192.168.1.50:554/stream1',
      sdUrl: cam?.qualities.includes('SD') ? 'rtsp://192.168.1.50:554/stream2' : undefined,
      username: 'admin',
      hasPassword: true,
      groupLabel: src?.label ?? 'RTSP Cameras',
      audio: cam?.capabilities.audio ?? true
    }
  },
  'sources:camera-update': raw => {
    const input = raw as { cameraKey: string; name: string; sdUrl?: string; audio?: boolean }
    const cam = cameras.find(c => c.key === input.cameraKey)
    if (cam) {
      cam.name = input.name.trim() || cam.name
      cam.qualities = input.sdUrl ? ['SD', 'HD'] : ['HD']
      if (typeof input.audio === 'boolean') cam.capabilities.audio = input.audio
    }
    return { sources: [...sources], cameras: [...cameras] }
  },
  'sources:remove-camera': (id, cameraKey) => {
    const camIdx = cameras.findIndex(c => c.key === cameraKey)
    if (camIdx >= 0) cameras.splice(camIdx, 1)
    const srcIdx = sources.findIndex(s => s.instanceId === id)
    if (srcIdx >= 0) {
      const s = sources[srcIdx]
      const left = cameras.filter(c => c.sourceId === s.instanceId || c.sourceId === `${s.providerId}:${s.instanceId}`).length
      if (left === 0) sources.splice(srcIdx, 1)
      else s.cameraCount = left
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
  'history:overview': () => ({
    arm: 'Armed Stay',
    sourceArms: [{ sourceId: 'cloud-1', sourceName: 'Community Cloud', arm: 'Armed Stay' }],
    dvr: false,
    historyAvailable: true,
    events,
    signature: 'x'
  }),
  'stream:open': () => { throw new Error('Unavailable') },
  // Battery / on-demand stills: Backyard returns a picture; other battery cameras have none yet (placeholder).
  'stream:snapshot': async (cameraKey, force) => {
    await delay(force ? 600 : 250)
    const cam = cameras.find(c => c.key === cameraKey)
    if (!cam || cam.key.endsWith(':gate')) return { image: null, capturedAt: Date.now(), cached: false }
    const stamp = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a6a7e"/><stop offset=".55" stop-color="#2c4434"/><stop offset="1" stop-color="#1a2a1e"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><rect x="60" y="150" width="190" height="120" fill="#5b4a3c"/><polygon points="50,150 155,90 260,150" fill="#3e3128"/><rect x="420" y="200" width="160" height="12" fill="#6b5a44"/><text x="16" y="28" fill="#fff" font-family="Segoe UI" font-size="16" opacity=".85">${cam.name.toUpperCase()}  ${stamp}</text></svg>`
    return { image: `data:image/svg+xml;base64,${btoa(svg)}`, capturedAt: Date.now() - (force ? 0 : 20000), cached: !force }
  },
  'stream:webrtc-offer': async () => { await delay(400); throw new Error('WebRTC is not available in the UI preview.') },
  'stream:webrtc-close': () => undefined,
  'sources:bridge-inspect': async (input, existing) => {
    await delay(900)
    const i = input as BridgeAddInput
    const saved = existing && typeof existing === 'object' ? bridgeConfigs.get((existing as { instanceId: string }).instanceId) : undefined
    if (/fail|bad/i.test(i.baseUrl)) throw new Error(`Couldn’t reach ${i.baseUrl} — check the address and that the server is running.`)
    if (i.kind === 'homeassistant' && !i.token && !saved?.hasToken) throw new Error('Home Assistant rejected the access token.')
    const names = i.kind === 'homeassistant' ? ['Front Doorbell', 'Back Patio', 'Nursery'] : i.kind === 'frigate' ? ['driveway', 'front_yard', 'garage', 'side_gate'] : ['porch', 'garage_cam']
    return {
      kind: i.kind, baseUrl: i.baseUrl, serverName: i.kind === 'homeassistant' ? 'Home Assistant 2026.12' : i.kind === 'frigate' ? 'Frigate 0.16' : 'go2rtc 1.9.9',
      cameras: names.map(n => ({ id: n, name: n.replace(/_/g, ' ').replace(/\b\w/g, m => m.toUpperCase()), entityId: i.kind === 'homeassistant' ? `camera.${n.toLowerCase().replace(/ /g, '_')}` : undefined }))
    }
  },
  'sources:bridge-add': async input => {
    await delay(900)
    const i = input as BridgeAddInput
    const id = `bridge-${Date.now().toString(36)}`
    const label = i.label || (i.kind === 'homeassistant' ? 'Home Assistant' : i.kind === 'frigate' ? 'Frigate NVR' : 'Home go2rtc')
    const src = { sourceId: `bridge:${id}`, sourceName: label, providerId: 'bridge' }
    const ha = i.kind === 'homeassistant'
    cameras.push({ name: ha ? 'Front Doorbell' : 'Porch', key: `${src.sourceId}:a`, qualities: ['HD'], ...src, capabilities: ha ? BATTERY_CAPS : { ...RTSP_CAPS, localAiSupported: !i.preferWebRtc, dvrSupported: !i.preferWebRtc } })
    cameras.push({ name: ha ? 'Back Patio' : 'Garage Cam', key: `${src.sourceId}:b`, qualities: ['SD', 'HD'], ...src, capabilities: ha ? BATTERY_CAPS : RTSP_CAPS })
    const source: SourceSummary = { instanceId: id, providerId: 'bridge', label, enabled: true, status: 'connected', cameraCount: 2 }
    sources.push(source)
    bridgeConfigs.set(id, {
      instanceId: id, kind: i.kind, baseUrl: i.baseUrl, label, username: i.username, hasPassword: !!i.password, hasToken: !!i.token,
      rtspPort: i.rtspPort ?? 8554, preferWebRtc: !!i.preferWebRtc
    })
    return { source, cameras: [...cameras] }
  },
  'sources:bridge-get': async instanceId => {
    await delay(150)
    const info = bridgeConfigs.get(String(instanceId))
    if (!info) throw new Error('Stream bridge not found.')
    return { ...info }
  },
  'sources:bridge-update': async input => {
    await delay(900)
    const i = input as BridgeUpdateInput
    const prev = bridgeConfigs.get(i.instanceId)
    if (!prev) throw new Error('Stream bridge not found.')
    if (/fail|bad/i.test(i.baseUrl)) throw new Error(`Couldn’t reach ${i.baseUrl} — check the address and that the server is running.`)
    const label = i.label?.trim() || prev.label
    bridgeConfigs.set(i.instanceId, {
      ...prev, baseUrl: i.baseUrl, label, username: i.username,
      hasPassword: i.password ? true : i.clearPassword ? false : prev.hasPassword,
      hasToken: prev.hasToken || !!i.token,
      rtspPort: i.rtspPort ?? prev.rtspPort, preferWebRtc: i.preferWebRtc ?? prev.preferWebRtc
    })
    const src = sources.find(s => s.instanceId === i.instanceId)
    if (src) src.label = label
    for (const c of cameras) if (c.sourceId === `bridge:${i.instanceId}`) c.sourceName = label
    return { sources: [...sources], cameras: [...cameras] }
  },
  'app:version': () => '0.56.0',
  'update:status': () => ({ state: 'not-configured', version: '', detail: 'Automatic updates are not configured for this build.' })
}
window.argusview = {
  invoke: async (channel: string, ...args: unknown[]) => (responses[channel] ? responses[channel](...args) : undefined),
  send: () => {},
  on: (channel: string, listener: (p: unknown) => void) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set())
    listeners.get(channel)!.add(listener)
    return () => listeners.get(channel)!.delete(listener)
  },
  getFilePath: (file: File) => file.name
}
