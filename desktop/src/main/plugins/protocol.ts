// Phase 4 Plugin Host JSON-RPC protocol & manifest validation.
// Plugins run in isolated child processes (Electron utilityProcess) and never render UI
// or write raw secrets to disk.
import { existsSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { SafeError } from '../core/errors'
import type { Camera, ConnectResult, ProviderEvent, SetupField } from '../core/provider'
import type { PluginCapability } from '../../shared/types'

export const PLUGIN_API_VERSION = 1

export type { PluginCapability }

const VALID_CAPABILITIES = new Set<string>(['rtsp', 'hls', 'webrtc', 'mjpeg', 'history', 'pushEvents'])
const RESERVED_IDS = new Set(['rtsp', 'onvif', 'bridge'])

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
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) {
    throw new SafeError('Plugin manifest "id" must be 2-41 lowercase letters, numbers, or hyphens.')
  }
  if (RESERVED_IDS.has(id)) {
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
  const resolvedEntry = resolve(pluginDir, entry)
  const rel = relative(resolve(pluginDir), resolvedEntry)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new SafeError('Plugin entry path escapes the plugin directory.')
  }
  if (!existsSync(resolvedEntry) || !statSync(resolvedEntry).isFile()) {
    throw new SafeError(`Plugin entry file "${entry}" was not found.`)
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
  | 'fetchHistory'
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
  instanceId: string
  op: 'set' | 'setMany' | 'delete' | 'clear'
  key?: string
  value?: string
  values?: Record<string, string>
}

export interface HostSecretResponseMessage {
  kind: 'secret-res'
  id: number
  error?: string
}

export interface WorkerEventMessage {
  kind: 'event'
  instanceId: string
  event: ProviderEvent
}

export type HostToWorkerMessage = HostRequestMessage | HostSecretResponseMessage
export type WorkerToHostMessage = WorkerResponseMessage | WorkerSecretRequestMessage | WorkerEventMessage

export interface PluginModuleExport {
  setupSchema?(): SetupField[] | Promise<SetupField[]>
  connect(instanceId: string, config: Record<string, string>, secrets: {
    get(key: string): string | undefined
    getAll(): Record<string, string>
    set(key: string, value: string): Promise<void>
    setMany(values: Record<string, string>): Promise<void>
    delete(key: string): Promise<void>
    clear(): Promise<void>
  }): Promise<ConnectResult>
  verify?(instanceId: string, code: string, secrets: {
    get(key: string): string | undefined
    getAll(): Record<string, string>
    set(key: string, value: string): Promise<void>
    setMany(values: Record<string, string>): Promise<void>
    delete(key: string): Promise<void>
    clear(): Promise<void>
  }): Promise<ConnectResult>
  listCameras(instanceId: string, secrets: {
    get(key: string): string | undefined
    getAll(): Record<string, string>
    set(key: string, value: string): Promise<void>
    setMany(values: Record<string, string>): Promise<void>
    delete(key: string): Promise<void>
    clear(): Promise<void>
  }, label?: string): Promise<Camera[]>
  offerWebRtc?(instanceId: string, cameraKey: string, sdpOffer: string, secrets: {
    get(key: string): string | undefined
    getAll(): Record<string, string>
    set(key: string, value: string): Promise<void>
    setMany(values: Record<string, string>): Promise<void>
    delete(key: string): Promise<void>
    clear(): Promise<void>
  }): Promise<string>
  fetchSnapshot?(instanceId: string, cameraKey: string, secrets: {
    get(key: string): string | undefined
    getAll(): Record<string, string>
    set(key: string, value: string): Promise<void>
    setMany(values: Record<string, string>): Promise<void>
    delete(key: string): Promise<void>
    clear(): Promise<void>
  }): Promise<string | null>
  fetchHistory?(instanceId: string, secrets: {
    get(key: string): string | undefined
    getAll(): Record<string, string>
    set(key: string, value: string): Promise<void>
    setMany(values: Record<string, string>): Promise<void>
    delete(key: string): Promise<void>
    clear(): Promise<void>
  }): Promise<ProviderEvent[]>
  disconnect?(instanceId: string): Promise<void>
}
