// Process-isolated PluginHost implementing CameraProvider.
// Runs each external plugin in its own child process (Electron utilityProcess in production,
// or Node child_process.fork in tests) over JSON-RPC with strictly scoped SecretStore access.
import { fork, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SafeError } from '../core/errors'
import {
  defaultCapabilities,
  makeCameraKey,
  type AlertBatch,
  type Camera,
  type CameraProvider,
  type ConnectResult,
  type History,
  type Overview,
  type PushEventCallbacks,
  type SecretStore,
  type SetupField
} from '../core/provider'
import type { SourceVault } from '../vault'
import type {
  HostToWorkerMessage,
  PluginManifest,
  SerializedAlertBatch,
  WorkerMethod,
  WorkerSecretRequestMessage,
  WorkerToHostMessage
} from './protocol'

interface WorkerProcess {
  postMessage(msg: HostToWorkerMessage): void
  kill(): void
  onMessage(listener: (msg: unknown) => void): void
  onExit(listener: (code: number) => void): void
}

function defaultWorkerScript(): string {
  const candidates = [
    join(__dirname, 'pluginWorker.js'),
    join(__dirname, '../pluginWorker.js'),
    join(__dirname, 'worker.js'),
    join(__dirname, 'worker.ts')
  ]
  for (const p of candidates) if (existsSync(p)) return p
  return candidates[0]
}

/** Minimal safe OS environment needed for DNS, Winsock, TLS certs, and proxies — zero app secrets. */
export function safeWorkerEnv(fallbackNodeEnv: string): Record<string, string> {
  const allow = [
    'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'windir', 'SYSTEMDRIVE', 'SystemDrive',
    'PATH', 'Path', 'TEMP', 'TMP', 'COMSPEC', 'ComSpec',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
    'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'
  ]
  const env: Record<string, string> = { NODE_ENV: process.env.NODE_ENV ?? fallbackNodeEnv }
  for (const key of allow) {
    const val = process.env[key]
    if (typeof val === 'string' && val.length) env[key] = val
  }
  return env
}

function spawnWorkerProcess(scriptPath: string, pluginId: string, useElectronUtility: boolean): WorkerProcess {
  if (useElectronUtility) {
    try {
      // Dynamic require keeps this module testable under plain Node/Vitest without Electron.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { utilityProcess?: { fork: (p: string, args: string[], opts: Record<string, unknown>) => {
        postMessage(m: unknown): void
        kill(): boolean
        on(ev: string, fn: (...a: unknown[]) => void): void
      } } }
      if (electron?.utilityProcess) {
        const up = electron.utilityProcess.fork(scriptPath, [], {
          serviceName: `argusview-plugin-${pluginId}`,
          env: safeWorkerEnv('production')
        })
        return {
          postMessage: msg => up.postMessage(msg),
          kill: () => { try { up.kill() } catch { /* already gone */ } },
          onMessage: fn => up.on('message', m => fn(m)),
          onExit: fn => up.on('exit', code => fn(typeof code === 'number' ? code : -1))
        }
      }
    } catch { /* fall back to Node child_process.fork */ }
  }

  const child: ChildProcess = fork(scriptPath, [], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: safeWorkerEnv('test')
  })
  return {
    postMessage: msg => { if (child.connected) child.send(msg) },
    kill: () => { try { child.kill('SIGKILL') } catch { /* already gone */ } },
    onMessage: fn => child.on('message', fn),
    onExit: fn => child.on('exit', code => fn(code ?? -1))
  }
}

export interface PluginHostOptions {
  workerScript?: string
  rpcTimeoutMs?: number
  useElectronUtility?: boolean
}

export class PluginHost implements CameraProvider {
  readonly id: string
  readonly name: string
  private proc: WorkerProcess | null = null
  private starting: Promise<void> | null = null
  private nextReq = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private cachedSchema: SetupField[] = []
  private activeSecretStores = new Map<number, { instanceId: string; store: SecretStore }>()
  private pushListeners = new Map<string, PushEventCallbacks>()
  private state: 'stopped' | 'running' | 'crashed' = 'stopped'
  private lastCrashError = ''

  constructor(
    readonly manifest: PluginManifest,
    readonly pluginDir: string,
    private readonly sourceVault: SourceVault,
    private readonly options: PluginHostOptions = {}
  ) {
    this.id = manifest.id
    this.name = manifest.name
  }

  get status(): 'stopped' | 'running' | 'crashed' { return this.state }
  get error(): string { return this.lastCrashError }

  setupSchema(): SetupField[] {
    return [...this.cachedSchema]
  }

  /** Starts the isolated plugin worker, initializes the plugin module, and caches its declarative setupSchema. */
  async start(): Promise<void> {
    if (this.proc && this.state === 'running') return
    if (this.starting) return this.starting

    this.starting = (async () => {
      const workerScript = this.options.workerScript ?? defaultWorkerScript()
      const useElectron = this.options.useElectronUtility ?? !!process.versions.electron
      const proc = spawnWorkerProcess(workerScript, this.id, useElectron)
      this.proc = proc
      this.state = 'running'
      this.lastCrashError = ''

      proc.onMessage(raw => this.onWorkerMessage(raw))
      proc.onExit(code => {
        if (this.proc !== proc) return
        this.proc = null
        this.state = code === 0 ? 'stopped' : 'crashed'
        if (code !== 0) this.lastCrashError = `Plugin "${this.name}" stopped unexpectedly (code ${code}).`
        const err = new SafeError(this.lastCrashError || `Plugin "${this.name}" stopped.`)
        for (const [id, waiter] of this.pending) {
          clearTimeout(waiter.timer)
          waiter.reject(err)
          this.pending.delete(id)
        }
      })

      const entryPath = resolve(this.pluginDir, this.manifest.entry)
      await this.rpc('init', { entryPath })
      const schema = await this.rpc<SetupField[]>('setupSchema')
      this.cachedSchema = Array.isArray(schema) ? schema.filter(f => f && typeof f.name === 'string' && typeof f.label === 'string') : []
    })()

    try {
      await this.starting
    } catch (e) {
      this.dispose()
      this.state = 'crashed'
      this.lastCrashError = e instanceof Error ? e.message : `Plugin "${this.name}" failed to start.`
      throw e
    } finally {
      this.starting = null
    }
  }

  dispose(): void {
    const proc = this.proc
    this.proc = null
    this.state = 'stopped'
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer)
      waiter.reject(new SafeError(`Plugin "${this.name}" stopped.`))
      this.pending.delete(id)
    }
    this.activeSecretStores.clear()
    this.pushListeners.clear()
    proc?.kill()
  }

  private onWorkerMessage(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as WorkerToHostMessage
    if (msg.kind === 'res') {
      const waiter = this.pending.get(msg.id)
      if (!waiter) return
      clearTimeout(waiter.timer)
      this.pending.delete(msg.id)
      if (msg.error) waiter.reject(new SafeError(msg.error))
      else waiter.resolve(msg.result)
    } else if (msg.kind === 'secret-req') {
      void this.handleSecretRequest(msg)
    } else if (msg.kind === 'push-alert') {
      this.pushListeners.get(msg.instanceId)?.onAlert(msg.alert)
    } else if (msg.kind === 'push-hint') {
      this.pushListeners.get(msg.instanceId)?.onCameraHint(msg.cameraKey, msg.time)
    } else if (msg.kind === 'push-status') {
      this.pushListeners.get(msg.instanceId)?.onStatus?.(msg.status)
    }
  }

  /** Pushes updated persisted secrets to the worker (e.g. after source renewal) so live push subscribers stay fresh. */
  syncInstanceSecrets(instanceId: string, secrets: Record<string, string>): void {
    if (!this.proc || this.state !== 'running') return
    this.proc.postMessage({ kind: 'secrets-sync', instanceId, secrets: { ...secrets } })
  }

  /** Enforces strict per-plugin, per-instanceId secret isolation before touching SourceVault. */
  private async handleSecretRequest(req: WorkerSecretRequestMessage): Promise<void> {
    try {
      const rec = this.sourceVault.get(req.instanceId)
      if (rec && rec.providerId !== this.id) {
        throw new Error('Unauthorized secret access for another provider.')
      }
      const scoped = typeof req.callId === 'number' ? this.activeSecretStores.get(req.callId) : undefined
      if (scoped && scoped.instanceId !== req.instanceId) {
        throw new Error('Unauthorized secret access for another source instance.')
      }
      const store = scoped?.store ?? (rec && rec.providerId === this.id ? this.sourceVault.secretStore(req.instanceId) : null)
      if (!store) throw new Error('Unauthorized or unknown source instance.')

      switch (req.op) {
        case 'set':
          if (typeof req.key !== 'string' || typeof req.value !== 'string') throw new Error('Invalid secret write.')
          await store.set(req.key, req.value)
          break
        case 'setMany':
          if (!req.values || typeof req.values !== 'object') throw new Error('Invalid secret batch write.')
          await store.setMany(req.values)
          break
        case 'delete':
          if (typeof req.key !== 'string') throw new Error('Invalid secret delete.')
          await store.delete(req.key)
          break
        case 'clear':
          await store.clear()
          break
      }
      // Keep long-lived push subscribers in the worker in sync when persisted SourceVault secrets changed.
      if (!scoped && this.pushListeners.has(req.instanceId)) {
        const latest = this.sourceVault.get(req.instanceId)
        if (latest && latest.providerId === this.id) this.syncInstanceSecrets(req.instanceId, latest.secrets)
      }
      this.proc?.postMessage({ kind: 'secret-res', id: req.id })
    } catch (e) {
      this.proc?.postMessage({ kind: 'secret-res', id: req.id, error: e instanceof Error ? e.message : 'Secret store error.' })
    }
  }

  private rpc<T>(method: WorkerMethod, params?: Record<string, unknown>, scopedSecret?: { instanceId: string; store: SecretStore }): Promise<T> {
    const proc = this.proc
    if (!proc) return Promise.reject(new SafeError(`Plugin "${this.name}" is not running.`))
    const id = this.nextReq++
    if (scopedSecret) this.activeSecretStores.set(id, scopedSecret)
    const timeoutMs = this.options.rpcTimeoutMs ?? 20000
    const cleanup = (): void => { this.activeSecretStores.delete(id) }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        cleanup()
        reject(new SafeError(`Plugin "${this.name}" timed out during ${method}.`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: v => { cleanup(); resolve(v as T) },
        reject: err => { cleanup(); reject(err) },
        timer
      })
      proc.postMessage({ kind: 'req', id, method, params })
    })
  }

  private async ensureRunning(): Promise<void> {
    if (!this.proc || this.state !== 'running') await this.start()
  }

  async connect(instanceId: string, config: Record<string, string>, secrets: SecretStore): Promise<ConnectResult> {
    await this.ensureRunning()
    return this.rpc<ConnectResult>('connect', { instanceId, config, secrets: secrets.getAll() }, { instanceId, store: secrets })
  }

  async verify(instanceId: string, code: string, secrets: SecretStore): Promise<ConnectResult> {
    await this.ensureRunning()
    return this.rpc<ConnectResult>('verify', { instanceId, code, secrets: secrets.getAll() }, { instanceId, store: secrets })
  }

  async listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<Camera[]> {
    await this.ensureRunning()
    const raw = await this.rpc<Camera[]>('listCameras', { instanceId, label, secrets: secrets.getAll() }, { instanceId, store: secrets })
    if (!Array.isArray(raw)) return []
    return raw
      .filter(c => c && typeof c.name === 'string' && Array.isArray(c.streams))
      .map((c, idx) => {
        const rawId = typeof c.key === 'string' && c.key.trim() ? c.key.trim() : `cam-${idx + 1}`
        const key = rawId.startsWith(`${this.id}:${instanceId}:`) ? rawId : makeCameraKey(this.id, instanceId, rawId)
        return {
          key,
          sourceId: instanceId,
          sourceName: label || c.sourceName || this.name,
          providerId: this.id,
          name: c.name.trim().slice(0, 80) || `Camera ${idx + 1}`,
          streams: c.streams
            .filter(s => s && typeof s.address === 'string' && typeof s.label === 'string')
            .map(s => ({
              label: s.label,
              transport: s.transport ?? 'rtsp',
              address: s.address,
              username: typeof s.username === 'string' ? s.username : '',
              password: typeof s.password === 'string' ? s.password : '',
              ...(s.headers ? { headers: s.headers } : {})
            })),
          capabilities: defaultCapabilities(c.capabilities)
        }
      })
      .filter(c => c.streams.length > 0)
  }

  async offerWebRtc(instanceId: string, cameraKey: string, sdpOffer: string, secrets: SecretStore): Promise<string> {
    await this.ensureRunning()
    const answer = await this.rpc<string>('offerWebRtc', { instanceId, cameraKey, sdpOffer, secrets: secrets.getAll() }, { instanceId, store: secrets })
    return typeof answer === 'string' ? answer : ''
  }

  async fetchSnapshot(instanceId: string, cameraKey: string, secrets: SecretStore): Promise<string | null> {
    await this.ensureRunning()
    const data = await this.rpc<string | null>('fetchSnapshot', { instanceId, cameraKey, secrets: secrets.getAll() }, { instanceId, store: secrets })
    return typeof data === 'string' ? data : null
  }

  async fetchOverview(instanceId: string, localTime: boolean, secrets: SecretStore, label?: string): Promise<Overview> {
    if (!this.manifest.capabilities.includes('history')) {
      return { arm: 'Unknown', dvr: false, historyAvailable: false, events: [] }
    }
    await this.ensureRunning()
    const ov = await this.rpc<Overview>('fetchOverview', { instanceId, localTime, label, secrets: secrets.getAll() }, { instanceId, store: secrets })
    return ov && Array.isArray(ov.events) ? ov : { arm: 'Unknown', dvr: false, historyAvailable: false, events: [] }
  }

  async pollAlerts(instanceId: string, localTime: boolean, secrets: SecretStore, label?: string): Promise<AlertBatch> {
    if (!this.manifest.capabilities.includes('history')) {
      return { cameraArms: new Map(), events: [], historyResponses: 0, historyFailures: 0, report: '' }
    }
    await this.ensureRunning()
    const raw = await this.rpc<SerializedAlertBatch>('pollAlerts', { instanceId, localTime, label, secrets: secrets.getAll() }, { instanceId, store: secrets })
    return {
      cameraArms: new Map(Object.entries(raw?.cameraArms ?? {})),
      events: Array.isArray(raw?.events) ? raw.events : [],
      historyResponses: Number(raw?.historyResponses) || 0,
      historyFailures: Number(raw?.historyFailures) || 0,
      report: typeof raw?.report === 'string' ? raw.report : ''
    }
  }

  async resolveClipUrl(instanceId: string, event: History, secrets: SecretStore): Promise<string> {
    await this.ensureRunning()
    return this.rpc<string>('resolveClipUrl', { instanceId, event, secrets: secrets.getAll() }, { instanceId, store: secrets })
  }

  async fetchThumbnail(instanceId: string, event: History, secrets: SecretStore): Promise<string | null> {
    await this.ensureRunning()
    const data = await this.rpc<string | null>('fetchThumbnail', { instanceId, event, secrets: secrets.getAll() }, { instanceId, store: secrets })
    return typeof data === 'string' ? data : null
  }

  async subscribePush(instanceId: string, secrets: SecretStore, callbacks: PushEventCallbacks, label?: string): Promise<() => void> {
    if (!this.manifest.capabilities.includes('pushEvents')) return () => {}
    await this.ensureRunning()
    this.pushListeners.set(instanceId, callbacks)
    await this.rpc('subscribeEvents', { instanceId, label, secrets: secrets.getAll() })
    return () => {
      this.pushListeners.delete(instanceId)
      if (this.proc && this.state === 'running') {
        void this.rpc('unsubscribeEvents', { instanceId }).catch(() => {})
      }
    }
  }

  async disconnect(instanceId: string): Promise<void> {
    this.pushListeners.delete(instanceId)
    if (!this.proc || this.state !== 'running') return
    try { await this.rpc('disconnect', { instanceId }) } catch { /* best effort */ }
  }
}
