// Process-isolated PluginHost implementing CameraProvider.
// Runs each external plugin in its own child process (Electron utilityProcess in production,
// or Node child_process.fork in tests) over JSON-RPC with strictly scoped SecretStore access.
import { fork, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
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
  lastStderr(): string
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
    'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'SystemDrive', 'SYSTEMDRIVE',
    'Path', 'PATH', 'TEMP', 'TMP', 'ComSpec', 'COMSPEC',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
    'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'
  ]
  const env: Record<string, string> = { NODE_ENV: process.env.NODE_ENV ?? fallbackNodeEnv }
  const seenLower = new Set<string>(['node_env'])
  for (const key of allow) {
    if (process.platform === 'win32' && seenLower.has(key.toLowerCase())) continue
    const val = process.env[key]
    if (typeof val === 'string' && val.length) {
      env[key] = val
      seenLower.add(key.toLowerCase())
    }
  }
  return env
}

function redactStderr(text: string): string {
  return text
    .replace(/\b(?:rtsps?|https?):\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted]')
    .replace(/(["']?(?:password|pass|token|secret|refresh_token|access_token)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1[redacted]')
    .trim()
}

function sandboxExecArgv(scriptPath: string, pluginDir: string): string[] {
  const major = Number(process.versions.node.split('.')[0] ?? '0')
  if (major < 22) return []
  const permFlag = major >= 24 ? '--permission' : '--experimental-permission'
  // Restrict plugin workers strictly to read-only access inside their own plugin directory & the host worker script directory.
  // No fs-write, no child-process, no worker-threads: plugins cannot read sources_vault.bin, app_lock_vault.bin, or preferences.
  return [
    permFlag,
    `--allow-fs-read=${resolve(pluginDir)}`,
    `--allow-fs-read=${dirname(resolve(scriptPath))}`
  ]
}

function spawnWorkerProcess(scriptPath: string, pluginId: string, pluginDir: string, useElectronUtility: boolean): WorkerProcess {
  let stderrTail = ''
  const appendStderr = (chunk: string | Buffer): void => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500)
  }
  const execArgv = sandboxExecArgv(scriptPath, pluginDir)
  if (useElectronUtility) {
    try {
      // Dynamic require keeps this module testable under plain Node/Vitest without Electron.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { utilityProcess?: { fork: (p: string, args: string[], opts: Record<string, unknown>) => {
        postMessage(m: unknown): void
        kill(): boolean
        stderr?: { on(ev: 'data', fn: (chunk: Buffer) => void): void }
        on(ev: string, fn: (...a: unknown[]) => void): void
      } } }
      if (electron?.utilityProcess) {
        const up = electron.utilityProcess.fork(scriptPath, [], {
          serviceName: `argusview-plugin-${pluginId}`,
          stdio: 'pipe',
          env: safeWorkerEnv('production'),
          execArgv
        })
        up.stderr?.on('data', appendStderr)
        return {
          postMessage: msg => up.postMessage(msg),
          kill: () => { try { up.kill() } catch { /* already gone */ } },
          onMessage: fn => up.on('message', m => fn(m)),
          onExit: fn => up.on('exit', code => fn(typeof code === 'number' ? code : -1)),
          lastStderr: () => redactStderr(stderrTail)
        }
      }
    } catch { /* fall back to Node child_process.fork */ }
  }

  const child: ChildProcess = fork(scriptPath, [], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: safeWorkerEnv('test'),
    execArgv
  })
  child.stderr?.on('data', appendStderr)
  return {
    postMessage: msg => {
      if (!child.connected) throw new Error('Plugin worker IPC channel is closed.')
      child.send(msg)
    },
    kill: () => { try { child.kill('SIGKILL') } catch { /* already gone */ } },
    onMessage: fn => child.on('message', fn),
    onExit: fn => child.on('exit', code => fn(code ?? -1)),
    lastStderr: () => redactStderr(stderrTail)
  }
}

export interface PluginHostOptions {
  workerScript?: string
  rpcTimeoutMs?: number
  useElectronUtility?: boolean
}

const SLOW_METHODS = new Set<WorkerMethod>(['connect', 'verify', 'listCameras', 'fetchOverview', 'resolveClipUrl'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export class PluginHost implements CameraProvider {
  readonly id: string
  readonly name: string
  private proc: WorkerProcess | null = null
  private procExitWaiters: Array<() => void> = []
  private starting: Promise<void> | null = null
  private disposeGen = 0
  private nextReq = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private cachedSchema: SetupField[] = []
  private exportedMethods = new Set<string>()
  private activeSecretStores = new Map<number, { instanceId: string; store: SecretStore; persisted: boolean }>()
  private secretVersions = new Map<string, number>()
  private pushListeners = new Map<string, { callbacks: PushEventCallbacks; label?: string }>()
  private restartTimer: NodeJS.Timeout | null = null
  private restartAttempts = 0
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

  supportsMethod(method: string): boolean {
    return this.exportedMethods.has(method)
  }

  hasCapability(cap: PluginManifest['capabilities'][number]): boolean {
    return this.manifest.capabilities.includes(cap)
  }

  setupSchema(): SetupField[] {
    return [...this.cachedSchema]
  }

  private bumpSecretVersion(instanceId: string): number {
    const next = (this.secretVersions.get(instanceId) ?? 0) + 1
    this.secretVersions.set(instanceId, next)
    return next
  }

  private currentSecretVersion(instanceId: string): number {
    return this.secretVersions.get(instanceId) ?? 0
  }

  /** Starts the isolated plugin worker, initializes the plugin module, and caches its declarative setupSchema. */
  async start(): Promise<void> {
    if (this.proc && this.state === 'running') return
    if (this.starting) return this.starting

    const gen = this.disposeGen
    this.starting = (async () => {
      const workerScript = this.options.workerScript ?? defaultWorkerScript()
      const useElectron = this.options.useElectronUtility ?? !!process.versions.electron
      const proc = spawnWorkerProcess(workerScript, this.id, this.pluginDir, useElectron)
      this.proc = proc
      this.state = 'running'
      this.lastCrashError = ''

      proc.onMessage(raw => this.onWorkerMessage(raw))
      proc.onExit(code => {
        const waiters = this.procExitWaiters.splice(0)
        for (const fn of waiters) fn()
        if (this.proc !== proc) return
        this.proc = null
        this.state = code === 0 ? 'stopped' : 'crashed'
        if (code !== 0) {
          const detail = proc.lastStderr().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? ''
          this.lastCrashError = detail
            ? `Plugin "${this.name}" stopped unexpectedly (code ${code}): ${detail.slice(0, 180)}`
            : `Plugin "${this.name}" stopped unexpectedly (code ${code}).`
        }
        const err = new SafeError(this.lastCrashError || `Plugin "${this.name}" stopped.`)
        for (const [id, waiter] of this.pending) {
          clearTimeout(waiter.timer)
          waiter.reject(err)
          this.pending.delete(id)
        }
        // Auto-restart with bounded backoff when active push listeners depend on this worker.
        if (code !== 0 && gen === this.disposeGen && this.pushListeners.size > 0 && this.restartAttempts < 5 && !this.restartTimer) {
          const delay = Math.min(30000, 2000 * (1 << this.restartAttempts))
          this.restartAttempts++
          this.restartTimer = setTimeout(() => {
            this.restartTimer = null
            if (gen === this.disposeGen && this.pushListeners.size > 0 && (!this.proc || this.state !== 'running')) {
              void this.start().catch(() => {})
            }
          }, delay)
          this.restartTimer.unref?.()
        }
      })

      const entryPath = resolve(this.pluginDir, this.manifest.entry)
      const initRes = await this.rpc<{ ok?: boolean; methods?: string[] }>('init', { entryPath })
      if (gen !== this.disposeGen) return
      this.restartAttempts = 0
      this.exportedMethods = new Set(Array.isArray(initRes?.methods) ? initRes.methods.filter(m => typeof m === 'string') : [])
      const schema = await this.rpc<SetupField[]>('setupSchema')
      if (gen !== this.disposeGen) return
      this.cachedSchema = Array.isArray(schema) ? schema.filter(f => f && typeof f.name === 'string' && typeof f.label === 'string') : []

      // Re-attach any active push subscriptions that survived a worker crash + auto-restart (skip expired sources).
      if (this.pushListeners.size > 0 && this.manifest.capabilities.includes('pushEvents')) {
        const now = Date.now()
        for (const [instanceId, entry] of this.pushListeners) {
          const rec = this.sourceVault.get(instanceId)
          if (!rec || rec.providerId !== this.id || !rec.enabled) continue
          if (rec.metadata.status === 'expired' || (rec.expiresAt && rec.expiresAt <= now)) continue
          const version = this.currentSecretVersion(instanceId)
          void this.rpc('subscribeEvents', { instanceId, label: entry.label, secrets: rec.secrets, secretsVersion: version }).catch(() => {})
        }
      }
    })()

    const currentStart = this.starting
    try {
      await currentStart
    } catch (e) {
      if (gen !== this.disposeGen) return
      this.dispose()
      this.state = 'crashed'
      this.lastCrashError = e instanceof Error ? e.message : `Plugin "${this.name}" failed to start.`
      throw e
    } finally {
      if (this.starting === currentStart) this.starting = null
    }
  }

  dispose(): void {
    this.disposeGen++
    this.starting = null
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null }
    this.restartAttempts = 0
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

  /** Stops the worker and waits briefly for OS exit so Windows releases file handles before uninstall/update. */
  async disposeAsync(timeoutMs = 1500): Promise<void> {
    const proc = this.proc
    if (!proc) {
      this.dispose()
      return
    }
    await new Promise<void>(resolveWait => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveWait()
      }
      const timer = setTimeout(done, timeoutMs)
      this.procExitWaiters.push(done)
      this.dispose()
    })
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
      const key = typeof msg.alert?.key === 'string' ? msg.alert.key : ''
      if (!key || key === 'test' || key.startsWith('test:')) return
      this.pushListeners.get(msg.instanceId)?.callbacks.onAlert(msg.alert)
    } else if (msg.kind === 'push-hint') {
      this.pushListeners.get(msg.instanceId)?.callbacks.onCameraHint(msg.cameraKey, msg.time)
    } else if (msg.kind === 'push-status') {
      this.pushListeners.get(msg.instanceId)?.callbacks.onStatus?.(msg.status)
    }
  }

  /** Pushes updated persisted secrets to the worker (e.g. after source renewal) so live push subscribers stay fresh. */
  syncInstanceSecrets(instanceId: string, secrets: Record<string, string>): void {
    const version = this.bumpSecretVersion(instanceId)
    if (!this.proc || this.state !== 'running') return
    try {
      this.proc.postMessage({ kind: 'secrets-sync', instanceId, secrets: { ...secrets }, version })
    } catch { /* worker already exited */ }
  }

  /** Enforces strict per-plugin, per-instanceId secret isolation before touching SourceVault. */
  private async handleSecretRequest(req: WorkerSecretRequestMessage): Promise<void> {
    try {
      const rec = this.sourceVault.get(req.instanceId)
      if (rec && rec.providerId !== this.id) {
        throw new Error('Unauthorized secret access for another provider.')
      }
      let store: SecretStore | null = null
      let isPersisted = false
      if (typeof req.callId === 'number') {
        // Never fall through to SourceVault when a callId-scoped RPC timed out or is unknown.
        const scoped = this.activeSecretStores.get(req.callId)
        if (!scoped) throw new Error('RPC call expired or unknown.')
        if (scoped.instanceId !== req.instanceId) {
          throw new Error('Unauthorized secret access for another source instance.')
        }
        store = scoped.store
        isPersisted = scoped.persisted
      } else {
        // Unscoped secret requests are only allowed for active long-lived push subscribers of this plugin.
        if (rec && rec.providerId === this.id && this.pushListeners.has(req.instanceId)) {
          store = this.sourceVault.secretStore(req.instanceId)
          isPersisted = true
        }
      }
      if (!store) throw new Error('Unauthorized or unknown source instance.')

      switch (req.op) {
        case 'set':
          if (typeof req.key !== 'string' || !req.key || req.key.length > 128 || FORBIDDEN_KEYS.has(req.key) || typeof req.value !== 'string' || req.value.length > 16384) {
            throw new Error('Invalid secret write.')
          }
          await store.set(req.key, req.value)
          break
        case 'setMany': {
          if (!req.values || typeof req.values !== 'object' || Array.isArray(req.values)) {
            throw new Error('Invalid secret batch write.')
          }
          const entries = Object.entries(req.values)
          if (entries.length > 64) throw new Error('Too many secrets in batch write.')
          const clean = Object.create(null) as Record<string, string>
          for (const [k, v] of entries) {
            if (!k || k.length > 128 || FORBIDDEN_KEYS.has(k) || typeof v !== 'string' || v.length > 16384) {
              throw new Error('Invalid secret batch write.')
            }
            clean[k] = v
          }
          await store.setMany(clean)
          break
        }
        case 'delete':
          if (typeof req.key !== 'string' || !req.key || req.key.length > 128 || FORBIDDEN_KEYS.has(req.key)) {
            throw new Error('Invalid secret delete.')
          }
          await store.delete(req.key)
          break
        case 'clear':
          await store.clear()
          break
        default:
          throw new Error('Invalid secret operation.')
      }

      let version: number | undefined
      if (isPersisted) {
        version = this.bumpSecretVersion(req.instanceId)
        if (this.pushListeners.has(req.instanceId)) {
          const latest = this.sourceVault.get(req.instanceId)
          if (latest && latest.providerId === this.id) {
            try {
              this.proc?.postMessage({ kind: 'secrets-sync', instanceId: req.instanceId, secrets: { ...latest.secrets }, version })
            } catch { /* worker already exited */ }
          }
        }
      }
      try {
        this.proc?.postMessage({ kind: 'secret-res', id: req.id, ...(version !== undefined ? { version } : {}) })
      } catch { /* worker already exited */ }
    } catch (e) {
      try {
        this.proc?.postMessage({ kind: 'secret-res', id: req.id, error: e instanceof Error ? e.message : 'Secret store error.' })
      } catch { /* worker already exited */ }
    }
  }

  private rpc<T>(
    method: WorkerMethod,
    params?: Record<string, unknown>,
    scopedSecret?: { instanceId: string; store: SecretStore; persisted: boolean }
  ): Promise<T> {
    const proc = this.proc
    if (!proc) return Promise.reject(new SafeError(`Plugin "${this.name}" is not running.`))
    const id = this.nextReq++
    if (scopedSecret) this.activeSecretStores.set(id, scopedSecret)
    const timeoutMs = this.options.rpcTimeoutMs ?? (SLOW_METHODS.has(method) ? 45000 : 20000)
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
      try {
        proc.postMessage({ kind: 'req', id, method, params })
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        cleanup()
        reject(new SafeError(err instanceof Error ? err.message : `Plugin "${this.name}" IPC failed.`))
      }
    })
  }

  private async ensureRunning(): Promise<void> {
    if (!this.proc || this.state !== 'running') await this.start()
  }

  async connect(instanceId: string, config: Record<string, string>, secrets: SecretStore): Promise<ConnectResult> {
    await this.ensureRunning()
    return this.rpc<ConnectResult>('connect', { instanceId, config, secrets: secrets.getAll() }, { instanceId, store: secrets, persisted: false })
  }

  async verify(instanceId: string, code: string, secrets: SecretStore): Promise<ConnectResult> {
    await this.ensureRunning()
    return this.rpc<ConnectResult>('verify', { instanceId, code, secrets: secrets.getAll() }, { instanceId, store: secrets, persisted: false })
  }

  async listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<Camera[]> {
    await this.ensureRunning()
    const raw = await this.rpc<Camera[]>(
      'listCameras',
      { instanceId, label, secrets: secrets.getAll(), secretsVersion: this.currentSecretVersion(instanceId) },
      { instanceId, store: secrets, persisted: true }
    )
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
            .filter(s => {
              if (!s || typeof s.address !== 'string' || typeof s.label !== 'string') return false
              const addr = s.address.trim()
              if (!addr || addr.length > 2048 || /[\x00-\x1f\x7f\s]/.test(addr)) return false
              try {
                const u = new URL(addr)
                if (!['rtsp:', 'rtsps:', 'http:', 'https:', 'webrtc:', 'webrtcs:'].includes(u.protocol)) return false
              } catch { return false }
              return true
            })
            .map(s => {
              const transport = s.transport === 'hls' || s.transport === 'mjpeg' || s.transport === 'webrtc' || s.transport === 'rtsp'
                ? s.transport
                : 'rtsp'
              let headers: Record<string, string> | undefined
              if (s.headers && typeof s.headers === 'object' && !Array.isArray(s.headers)) {
                const clean: Record<string, string> = {}
                for (const [hk, hv] of Object.entries(s.headers).slice(0, 16)) {
                  const k = hk.trim()
                  if (!k || k.length > 128 || /[\r\n:\x00-\x1f]/.test(k) || typeof hv !== 'string') continue
                  const v = hv.replace(/[\r\n\x00-\x1f]+/g, ' ').trim().slice(0, 2048)
                  if (v) clean[k] = v
                }
                if (Object.keys(clean).length) headers = clean
              }
              return {
                label: s.label.trim().slice(0, 64),
                transport,
                address: s.address.trim(),
                username: typeof s.username === 'string' ? s.username.slice(0, 256) : '',
                password: typeof s.password === 'string' ? s.password.slice(0, 512) : '',
                ...(headers ? { headers } : {})
              }
            }),
          capabilities: defaultCapabilities(c.capabilities)
        }
      })
      .filter(c => c.streams.length > 0)
  }

  private sanitizeImageDataUrl(data: unknown): string | null {
    if (typeof data !== 'string' || data.length > 3 * 1024 * 1024) return null
    return /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data) ? data : null
  }

  async offerWebRtc(instanceId: string, cameraKey: string, sdpOffer: string, secrets: SecretStore): Promise<string> {
    await this.ensureRunning()
    const answer = await this.rpc<string>(
      'offerWebRtc',
      { instanceId, cameraKey, sdpOffer, secrets: secrets.getAll(), secretsVersion: this.currentSecretVersion(instanceId) },
      { instanceId, store: secrets, persisted: true }
    )
    return typeof answer === 'string' ? answer : ''
  }

  async fetchSnapshot(instanceId: string, cameraKey: string, secrets: SecretStore): Promise<string | null> {
    await this.ensureRunning()
    const data = await this.rpc<string | null>(
      'fetchSnapshot',
      { instanceId, cameraKey, secrets: secrets.getAll(), secretsVersion: this.currentSecretVersion(instanceId) },
      { instanceId, store: secrets, persisted: true }
    )
    return this.sanitizeImageDataUrl(data)
  }

  async fetchOverview(instanceId: string, localTime: boolean, secrets: SecretStore, label?: string): Promise<Overview> {
    if (!this.manifest.capabilities.includes('history')) {
      return { arm: 'Unknown', dvr: false, historyAvailable: false, events: [] }
    }
    await this.ensureRunning()
    const ov = await this.rpc<Overview>(
      'fetchOverview',
      { instanceId, localTime, label, secrets: secrets.getAll(), secretsVersion: this.currentSecretVersion(instanceId) },
      { instanceId, store: secrets, persisted: true }
    )
    return ov && Array.isArray(ov.events) ? ov : { arm: 'Unknown', dvr: false, historyAvailable: false, events: [] }
  }

  async pollAlerts(instanceId: string, localTime: boolean, secrets: SecretStore, label?: string): Promise<AlertBatch> {
    if (!this.manifest.capabilities.includes('history')) {
      return { cameraArms: new Map(), events: [], historyResponses: 0, historyFailures: 0, report: '' }
    }
    await this.ensureRunning()
    const raw = await this.rpc<SerializedAlertBatch>(
      'pollAlerts',
      { instanceId, localTime, label, secrets: secrets.getAll(), secretsVersion: this.currentSecretVersion(instanceId) },
      { instanceId, store: secrets, persisted: true }
    )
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
    return this.rpc<string>(
      'resolveClipUrl',
      { instanceId, event, secrets: secrets.getAll(), secretsVersion: this.currentSecretVersion(instanceId) },
      { instanceId, store: secrets, persisted: true }
    )
  }

  async fetchThumbnail(instanceId: string, event: History, secrets: SecretStore): Promise<string | null> {
    await this.ensureRunning()
    const data = await this.rpc<string | null>(
      'fetchThumbnail',
      { instanceId, event, secrets: secrets.getAll(), secretsVersion: this.currentSecretVersion(instanceId) },
      { instanceId, store: secrets, persisted: true }
    )
    return this.sanitizeImageDataUrl(data)
  }

  async subscribePush(instanceId: string, secrets: SecretStore, callbacks: PushEventCallbacks, label?: string): Promise<() => void> {
    if (!this.manifest.capabilities.includes('pushEvents')) return () => {}
    await this.ensureRunning()
    this.pushListeners.set(instanceId, { callbacks, label })
    try {
      await this.rpc('subscribeEvents', { instanceId, label, secrets: secrets.getAll(), secretsVersion: this.currentSecretVersion(instanceId) })
    } catch (err) {
      this.pushListeners.delete(instanceId)
      throw err
    }
    return () => {
      this.pushListeners.delete(instanceId)
      if (this.proc && this.state === 'running') {
        void this.rpc('unsubscribeEvents', { instanceId }).catch(() => {})
      }
    }
  }

  async disconnect(instanceId: string): Promise<void> {
    this.pushListeners.delete(instanceId)
    this.secretVersions.delete(instanceId)
    if (!this.proc || this.state !== 'running') return
    try { await this.rpc('disconnect', { instanceId }) } catch { /* best effort */ }
  }
}
