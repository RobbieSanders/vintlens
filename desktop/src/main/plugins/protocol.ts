// Phase 4 Plugin Host JSON-RPC protocol & manifest validation.
// Plugins run in isolated child processes (Electron utilityProcess) and never render UI
// or write raw secrets to disk.
import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { SafeError } from '../core/errors'
import type { Alert, Camera, ConnectResult, History, Overview, PushEventCallbacks, SecretStore, SetupField } from '../core/provider'
import type { PluginCapability } from '../../shared/types'

export const PLUGIN_API_VERSION = 1

export type { PluginCapability }

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/
export const RESERVED_PLUGIN_IDS = new Set(['rtsp', 'onvif', 'bridge'])
const VALID_CAPABILITIES = new Set<string>(['rtsp', 'hls', 'webrtc', 'mjpeg', 'history', 'pushEvents', 'panelLess'])

export interface PluginManifest {
  id: string
  name: string
  version: string
  apiVersion: 1
  entry: string
  description?: string
  author?: string
  homepage?: string
  capabilities: PluginCapability[]
}

export function validateManifest(raw: unknown, pluginDir: string): PluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SafeError('Plugin manifest.json is missing or invalid.')
  }
  const obj = raw as Record<string, unknown>

  const id = typeof obj.id === 'string' ? obj.id.trim().toLowerCase() : ''
  if (!PLUGIN_ID_RE.test(id)) {
    throw new SafeError('Plugin manifest "id" must be 2-41 lowercase letters, numbers, or hyphens.')
  }
  if (RESERVED_PLUGIN_IDS.has(id)) {
    throw new SafeError(`Plugin id "${id}" is reserved for a built-in provider.`)
  }

  const name = typeof obj.name === 'string' ? obj.name.trim() : ''
  if (!name || name.length > 64) {
    throw new SafeError('Plugin manifest "name" must be 1-64 characters.')
  }

  const version = typeof obj.version === 'string' ? obj.version.trim() : ''
  if (!/^[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.]+)?$/.test(version)) {
    throw new SafeError('Plugin manifest "version" must be a valid semantic version (e.g. 1.0.0).')
  }

  if (obj.apiVersion !== PLUGIN_API_VERSION) {
    throw new SafeError(`Unsupported plugin apiVersion (expected ${PLUGIN_API_VERSION}).`)
  }

  const entry = typeof obj.entry === 'string' ? obj.entry.trim() : ''
  if (!entry || isAbsolute(entry) || !/\.(c|m)?js$/i.test(entry)) {
    throw new SafeError('Plugin manifest "entry" must be a relative .js/.cjs/.mjs file.')
  }
  const resolvedDir = resolve(pluginDir)
  const resolvedEntry = resolve(resolvedDir, entry)
  const rel = relative(resolvedDir, resolvedEntry)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel)) {
    throw new SafeError('Plugin entry path escapes the plugin directory.')
  }
  if (!existsSync(resolvedEntry) || !statSync(resolvedEntry).isFile()) {
    throw new SafeError(`Plugin entry file "${entry}" was not found.`)
  }
  try {
    const realDir = realpathSync(resolvedDir)
    const realEntry = realpathSync(resolvedEntry)
    const realRel = relative(realDir, realEntry)
    if (!realRel || realRel === '..' || realRel.startsWith(`..${sep}`) || realRel.startsWith('../') || isAbsolute(realRel)) {
      throw new SafeError('Plugin entry path escapes the plugin directory.')
    }
  } catch (e) {
    if (e instanceof SafeError) throw e
    throw new SafeError(`Plugin entry file "${entry}" could not be verified.`)
  }

  const capsRaw = Array.isArray(obj.capabilities) ? obj.capabilities : []
  const capabilities = [...new Set(capsRaw.filter((c): c is PluginCapability => typeof c === 'string' && VALID_CAPABILITIES.has(c)))]

  const description = typeof obj.description === 'string' ? obj.description.trim().slice(0, 240) : undefined
  const author = typeof obj.author === 'string' ? obj.author.trim().slice(0, 80) : undefined
  const homepage = typeof obj.homepage === 'string' && /^https:\/\//i.test(obj.homepage.trim())
    ? obj.homepage.trim().slice(0, 240)
    : undefined

  return {
    id,
    name,
    version,
    apiVersion: 1,
    entry,
    ...(description ? { description } : {}),
    ...(author ? { author } : {}),
    ...(homepage ? { homepage } : {}),
    capabilities
  }
}

// ---- JSON-RPC message types between PluginHost (main process) and PluginWorker (child process) ----

export type WorkerMethod =
  | 'init'
  | 'setupSchema'
  | 'connect'
  | 'verify'
  | 'listCameras'
  | 'offerWebRtc'
  | 'fetchSnapshot'
  | 'fetchOverview'
  | 'pollAlerts'
  | 'resolveClipUrl'
  | 'fetchThumbnail'
  | 'subscribeEvents'
  | 'unsubscribeEvents'
  | 'disconnect'

export interface HostRequestMessage {
  kind: 'req'
  id: number
  method: WorkerMethod
  params?: Record<string, unknown>
}

export interface WorkerResponseMessage {
  kind: 'res'
  id: number
  result?: unknown
  error?: string
}

export interface WorkerSecretRequestMessage {
  kind: 'secret-req'
  id: number
  callId?: number
  instanceId: string
  op: 'set' | 'setMany' | 'delete' | 'clear'
  key?: string
  value?: string
  values?: Record<string, string>
}

export interface HostSecretResponseMessage {
  kind: 'secret-res'
  id: number
  version?: number
  error?: string
}

export interface HostSecretsSyncMessage {
  kind: 'secrets-sync'
  instanceId: string
  secrets: Record<string, string>
  version?: number
}

export interface WorkerPushAlertMessage {
  kind: 'push-alert'
  instanceId: string
  alert: Alert
}

export interface WorkerPushHintMessage {
  kind: 'push-hint'
  instanceId: string
  cameraKey: string
  time: number
}

export interface WorkerPushStatusMessage {
  kind: 'push-status'
  instanceId: string
  status: string
}

export type HostToWorkerMessage = HostRequestMessage | HostSecretResponseMessage | HostSecretsSyncMessage
export type WorkerToHostMessage =
  | WorkerResponseMessage
  | WorkerSecretRequestMessage
  | WorkerPushAlertMessage
  | WorkerPushHintMessage
  | WorkerPushStatusMessage

export interface SerializedAlertBatch {
  cameraArms: Record<string, string>
  events: Alert[]
  historyResponses: number
  historyFailures: number
  report: string
}

export interface PluginModuleExport {
  setupSchema?(): SetupField[] | Promise<SetupField[]>
  connect(instanceId: string, config: Record<string, string>, secrets: SecretStore): Promise<ConnectResult>
  verify?(instanceId: string, code: string, secrets: SecretStore): Promise<ConnectResult>
  listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<Camera[]>
  offerWebRtc?(instanceId: string, cameraKey: string, sdpOffer: string, secrets: SecretStore): Promise<string>
  fetchSnapshot?(instanceId: string, cameraKey: string, secrets: SecretStore): Promise<string | null>
  fetchOverview?(instanceId: string, localTime: boolean, secrets: SecretStore, label?: string): Promise<Overview>
  pollAlerts?(instanceId: string, localTime: boolean, secrets: SecretStore, label?: string): Promise<SerializedAlertBatch>
  resolveClipUrl?(instanceId: string, event: History, secrets: SecretStore): Promise<string>
  fetchThumbnail?(instanceId: string, event: History, secrets: SecretStore): Promise<string | null>
  subscribeEvents?(instanceId: string, secrets: SecretStore, emitter: PushEventCallbacks, label?: string): Promise<void>
  unsubscribeEvents?(instanceId: string): Promise<void>
  disconnect?(instanceId: string): Promise<void>
}
