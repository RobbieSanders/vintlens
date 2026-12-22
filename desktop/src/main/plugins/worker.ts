// Isolated plugin worker process.
// Runs inside Electron utilityProcess (or Node child_process.fork during tests).
// Loads a single external camera plugin and proxies scoped SecretStore writes and push events back to the core host.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import type { Alert, History, SecretStore } from '../core/provider'
import type {
  HostRequestMessage,
  HostSecretResponseMessage,
  HostToWorkerMessage,
  PluginModuleExport,
  WorkerToHostMessage
} from './protocol'

interface ParentPortLike {
  postMessage(msg: unknown): void
  on(event: 'message', listener: (ev: { data: unknown }) => void): void
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort

function post(msg: WorkerToHostMessage): void {
  if (parentPort) parentPort.postMessage(msg)
  else if (typeof process.send === 'function') process.send(msg)
}

let plugin: PluginModuleExport | null = null
let nextSecretReq = 1
const pendingSecrets = new Map<number, { resolve: () => void; reject: (err: Error) => void }>()
/** Live per-instance secret bags for persisted RPCs so long-lived push subscribers always see fresh rotated tokens. */
const instanceSecrets = new Map<string, Record<string, string>>()

function syncInstanceBag(instanceId: string, snapshot: Record<string, string>): Record<string, string> {
  let bag = instanceSecrets.get(instanceId)
  if (!bag) {
    bag = {}
    instanceSecrets.set(instanceId, bag)
  }
  for (const k of Object.keys(bag)) delete bag[k]
  Object.assign(bag, snapshot)
  return bag
}

function secretRpc(
  instanceId: string,
  op: 'set' | 'setMany' | 'delete' | 'clear',
  payload: { callId?: number; key?: string; value?: string; values?: Record<string, string> } = {}
): Promise<void> {
  const id = nextSecretReq++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingSecrets.delete(id)
      reject(new Error('Secret store request timed out.'))
    }, 10000)
    pendingSecrets.set(id, {
      resolve: () => { clearTimeout(timer); resolve() },
      reject: err => { clearTimeout(timer); reject(err) }
    })
    post({ kind: 'secret-req', id, instanceId, op, ...payload })
  })
}

function makeScopedSecrets(instanceId: string, snapshot: Record<string, string>, options: { callId?: number; shared?: boolean } = {}): SecretStore {
  const local: Record<string, string> = options.shared ? syncInstanceBag(instanceId, snapshot) : { ...snapshot }
  const callId = options.callId
  return {
    get: key => local[key],
    getAll: () => ({ ...local }),
    set: async (key, value) => {
      await secretRpc(instanceId, 'set', { callId, key, value })
      local[key] = value
    },
    setMany: async values => {
      await secretRpc(instanceId, 'setMany', { callId, values })
      Object.assign(local, values)
    },
    delete: async key => {
      await secretRpc(instanceId, 'delete', { callId, key })
      delete local[key]
    },
    clear: async () => {
      await secretRpc(instanceId, 'clear', { callId })
      for (const k of Object.keys(local)) delete local[k]
    }
  }
}

async function loadPluginModule(entryPath: string): Promise<PluginModuleExport> {
  let loaded: unknown
  if (entryPath.toLowerCase().endsWith('.mjs')) {
    loaded = await import(pathToFileURL(entryPath).href)
  } else {
    const req = createRequire(entryPath)
    loaded = req(entryPath)
  }
  const mod = (loaded && typeof loaded === 'object' && 'default' in loaded ? (loaded as { default: unknown }).default : loaded) as unknown
  const candidate = typeof mod === 'function' ? await (mod as () => unknown)() : mod
  if (!candidate || typeof candidate !== 'object' || typeof (candidate as PluginModuleExport).listCameras !== 'function' || typeof (candidate as PluginModuleExport).connect !== 'function') {
    throw new Error('Plugin entry must export an object (or factory) implementing connect() and listCameras().')
  }
  return candidate as PluginModuleExport
}

async function handleRequest(req: HostRequestMessage): Promise<void> {
  const p = req.params ?? {}
  try {
    let result: unknown
    switch (req.method) {
      case 'init': {
        const entryPath = String(p.entryPath ?? '')
        if (!entryPath) throw new Error('Missing plugin entryPath.')
        plugin = await loadPluginModule(entryPath)
        result = { ok: true }
        break
      }
      case 'setupSchema': {
        if (!plugin) throw new Error('Plugin not initialized.')
        result = plugin.setupSchema ? await plugin.setupSchema() : []
        break
      }
      case 'connect': {
        if (!plugin) throw new Error('Plugin not initialized.')
        const instanceId = String(p.instanceId ?? '')
        const config = (p.config && typeof p.config === 'object' ? p.config : {}) as Record<string, string>
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: false })
        result = await plugin.connect(instanceId, config, secrets)
        break
      }
      case 'verify': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.verify) throw new Error('This plugin does not support two-step verification.')
        const instanceId = String(p.instanceId ?? '')
        const code = String(p.code ?? '')
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: false })
        result = await plugin.verify(instanceId, code, secrets)
        break
      }
      case 'listCameras': {
        if (!plugin) throw new Error('Plugin not initialized.')
        const instanceId = String(p.instanceId ?? '')
        const label = typeof p.label === 'string' ? p.label : undefined
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: true })
        result = await plugin.listCameras(instanceId, secrets, label)
        break
      }
      case 'offerWebRtc': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.offerWebRtc) throw new Error('This plugin does not support WebRTC signaling.')
        const instanceId = String(p.instanceId ?? '')
        const cameraKey = String(p.cameraKey ?? '')
        const sdpOffer = String(p.sdpOffer ?? '')
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: true })
        result = await plugin.offerWebRtc(instanceId, cameraKey, sdpOffer, secrets)
        break
      }
      case 'fetchSnapshot': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.fetchSnapshot) { result = null; break }
        const instanceId = String(p.instanceId ?? '')
        const cameraKey = String(p.cameraKey ?? '')
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: true })
        result = await plugin.fetchSnapshot(instanceId, cameraKey, secrets)
        break
      }
      case 'fetchOverview': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.fetchOverview) { result = { arm: 'Unknown', dvr: false, historyAvailable: false, events: [] }; break }
        const instanceId = String(p.instanceId ?? '')
        const localTime = !!p.localTime
        const label = typeof p.label === 'string' ? p.label : undefined
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: true })
        result = await plugin.fetchOverview(instanceId, localTime, secrets, label)
        break
      }
      case 'pollAlerts': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.pollAlerts) { result = { cameraArms: {}, events: [], historyResponses: 0, historyFailures: 0, report: '' }; break }
        const instanceId = String(p.instanceId ?? '')
        const localTime = !!p.localTime
        const label = typeof p.label === 'string' ? p.label : undefined
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: true })
        result = await plugin.pollAlerts(instanceId, localTime, secrets, label)
        break
      }
      case 'resolveClipUrl': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.resolveClipUrl) throw new Error('This plugin does not support recorded clip playback.')
        const instanceId = String(p.instanceId ?? '')
        const event = p.event as History
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: true })
        result = await plugin.resolveClipUrl(instanceId, event, secrets)
        break
      }
      case 'fetchThumbnail': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.fetchThumbnail) { result = null; break }
        const instanceId = String(p.instanceId ?? '')
        const event = p.event as History
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { callId: req.id, shared: true })
        result = await plugin.fetchThumbnail(instanceId, event, secrets)
        break
      }
      case 'subscribeEvents': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.subscribeEvents) { result = { ok: false }; break }
        const instanceId = String(p.instanceId ?? '')
        const label = typeof p.label === 'string' ? p.label : undefined
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>, { shared: true })
        await plugin.subscribeEvents(instanceId, secrets, {
          onAlert: alert => post({ kind: 'push-alert', instanceId, alert: alert as Alert }),
          onCameraHint: (cameraKey, time) => post({ kind: 'push-hint', instanceId, cameraKey, time }),
          onStatus: status => post({ kind: 'push-status', instanceId, status })
        }, label)
        result = { ok: true }
        break
      }
      case 'unsubscribeEvents': {
        if (plugin?.unsubscribeEvents) await plugin.unsubscribeEvents(String(p.instanceId ?? ''))
        result = { ok: true }
        break
      }
      case 'disconnect': {
        const instanceId = String(p.instanceId ?? '')
        instanceSecrets.delete(instanceId)
        if (plugin?.disconnect) await plugin.disconnect(instanceId)
        result = { ok: true }
        break
      }
      default:
        throw new Error(`Unknown plugin RPC method: ${String(req.method)}`)
    }
    post({ kind: 'res', id: req.id, result })
  } catch (e) {
    const message = e instanceof Error && e.message ? e.message : 'Plugin operation failed.'
    post({ kind: 'res', id: req.id, error: message })
  }
}

function handleMessage(raw: unknown): void {
  if (!raw || typeof raw !== 'object') return
  const msg = raw as HostToWorkerMessage
  if (msg.kind === 'req') {
    void handleRequest(msg)
  } else if (msg.kind === 'secret-res') {
    const res = msg as HostSecretResponseMessage
    const waiter = pendingSecrets.get(res.id)
    if (!waiter) return
    pendingSecrets.delete(res.id)
    if (res.error) waiter.reject(new Error(res.error))
    else waiter.resolve()
  } else if (msg.kind === 'secrets-sync') {
    if (typeof msg.instanceId === 'string' && msg.secrets && typeof msg.secrets === 'object') {
      syncInstanceBag(msg.instanceId, msg.secrets)
    }
  }
}

if (parentPort) {
  parentPort.on('message', ev => handleMessage(ev.data))
} else {
  process.on('message', msg => handleMessage(msg))
}
