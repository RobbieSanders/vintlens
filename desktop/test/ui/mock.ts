// Development-only mock of the preload bridge so the real renderer can be screenshotted
// without a Vivint account. Data is fake.
import type { PrefValue } from '../../src/shared/types'

const cameras = [
  { name: 'Front Door', key: '1:10', qualities: ['SD', 'HD'] },
  { name: 'Driveway', key: '1:11', qualities: ['SD', 'HD'] },
  { name: 'Backyard', key: '1:12', qualities: ['SD'] },
  { name: 'Living Room', key: '1:13', qualities: ['SD', 'HD'] }
]
const prefs: Record<string, Record<string, PrefValue>> = { alerts: {}, security: {}, layout: {}, app: {} }
const now = Date.now()
const listeners = new Map<string, Set<(p: unknown) => void>>()
const responses: Record<string, (...args: unknown[]) => unknown> = {
  'app:shown': () => true,
  'access:entry': () => ({ state: 'open', cameras, target: null, notificationOnly: false, fromNotification: false }),
  'access:state': () => ({ sessionUntil: now + 2 * 86400000 - 3600000, viewUntil: now + 86400000, settingsUntil: now + 300000, notificationOnly: false }),
  'access:setup-pin': () => ({ state: 'open', cameras, target: null, notificationOnly: false, fromNotification: false }),
  'sources:list': () => [
    { instanceId: 'vivint-home', providerId: 'vivint', label: 'Home Vivint', enabled: true, status: 'expiring', expiresAt: now + 2 * 86400000, daysRemaining: 2 }
  ],
  'prefs:get': () => prefs,
  'prefs:set': (scope, key, value) => { prefs[scope as string][key as string] = value as PrefValue; return prefs },
  'prefs:set-many': (scope, values) => { Object.assign(prefs[scope as string], values as Record<string, PrefValue>); return prefs },
  'prefs:profile': () => prefs,
  'prefs:preview-mode': () => prefs,
  'prefs:alert-cameras': () => cameras.map(c => ({ key: c.key, name: c.name, enabled: true })),
  'prefs:set-alert-cameras': () => prefs,
  'prefs:local-camera-get': () => '',
  'prefs:local-cameras-get': () => ['1:10'],
  'motion:statuses': () => [
    { cameraKey: '1:10', state: 'monitoring', mode: 'AI person', engine: 'Live', fps: 4, inferenceMs: 22, lastFrameAt: now, lastDetectionAt: 0, status: 'Watching', error: '' }
  ],
  'motion:hardware': () => ({
    cpuModel: 'AMD Ryzen 7 7800X3D', cpuThreads: 16, totalRamGb: 32, gpuName: 'NVIDIA GeForce RTX 5070 Ti', hasCapableGpu: true, hasAccurateModel: true,
    recommendedModel: 'accurate', recommendedGpu: true, summary: 'NVIDIA GeForce RTX 5070 Ti · 32 GB memory',
    reason: 'Your NVIDIA GeForce RTX 5070 Ti graphics card can run the most accurate detection, giving you the fewest false alerts while barely using your processor.'
  }),
  'local-events:list': () => ({ items: [], bytes: 0 }),
  'local-events:dir': () => ({ dir: 'C:\\VintLens\\local-events', custom: false }),
  'popout:saved-count': () => 0,
  'popout:restore': () => 0,
  'alerts:dnd': on => { prefs.alerts.dnd = Boolean(on); return prefs },
  'alerts:snooze': () => ({ until: 0 }),
  'history:overview': () => ({ arm: 'Armed Stay', dvr: false, historyAvailable: true, events: [], signature: 'x' }),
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
