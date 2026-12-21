// Isolated plugin worker process.
// Runs inside Electron utilityProcess (or Node child_process.fork during tests).
// Loads a single external camera plugin and proxies scoped SecretStore writes back to the core host.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import type { SecretStore } from '../core/provider'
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

function secretRpc(
  instanceId: string,
  op: 'set' | 'setMany' | 'delete' | 'clear',
  payload: { key?: string; value?: string; values?: Record<string, string> } = {}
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

function makeScopedSecrets(instanceId: string, snapshot: Record<string, string>): SecretStore {
  const local: Record<string, string> = { ...snapshot }
  return {
    get: key => local[key],
    getAll: () => ({ ...local }),
    set: async (key, value) => {
      await secretRpc(instanceId, 'set', { key, value })
      local[key] = value
    },
    setMany: async values => {
      await secretRpc(instanceId, 'setMany', { values })
      Object.assign(local, values)
    },
    delete: async key => {
      await secretRpc(instanceId, 'delete', { key })
      delete local[key]
    },
    clear: async () => {
      await secretRpc(instanceId, 'clear')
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
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>)
        result = await plugin.connect(instanceId, config, secrets)
        break
      }
      case 'verify': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.verify) throw new Error('This plugin does not support two-step verification.')
        const instanceId = String(p.instanceId ?? '')
        const code = String(p.code ?? '')
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>)
        result = await plugin.verify(instanceId, code, secrets)
        break
      }
      case 'listCameras': {
        if (!plugin) throw new Error('Plugin not initialized.')
        const instanceId = String(p.instanceId ?? '')
        const label = typeof p.label === 'string' ? p.label : undefined
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>)
        result = await plugin.listCameras(instanceId, secrets, label)
        break
      }
      case 'offerWebRtc': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.offerWebRtc) throw new Error('This plugin does not support WebRTC signaling.')
        const instanceId = String(p.instanceId ?? '')
        const cameraKey = String(p.cameraKey ?? '')
        const sdpOffer = String(p.sdpOffer ?? '')
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>)
        result = await plugin.offerWebRtc(instanceId, cameraKey, sdpOffer, secrets)
        break
      }
      case 'fetchSnapshot': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.fetchSnapshot) { result = null; break }
        const instanceId = String(p.instanceId ?? '')
        const cameraKey = String(p.cameraKey ?? '')
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>)
        result = await plugin.fetchSnapshot(instanceId, cameraKey, secrets)
        break
      }
      case 'fetchHistory': {
        if (!plugin) throw new Error('Plugin not initialized.')
        if (!plugin.fetchHistory) { result = []; break }
        const instanceId = String(p.instanceId ?? '')
        const secrets = makeScopedSecrets(instanceId, (p.secrets ?? {}) as Record<string, string>)
        result = await plugin.fetchHistory(instanceId, secrets)
        break
      }
      case 'disconnect': {
        if (plugin?.disconnect) await plugin.disconnect(String(p.instanceId ?? ''))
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
  }
}

if (parentPort) {
  parentPort.on('message', ev => handleMessage(ev.data))
} else {
  process.on('message', msg => handleMessage(msg))
}
