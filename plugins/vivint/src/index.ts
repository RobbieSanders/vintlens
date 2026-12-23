// Standalone, free, community Vivint connector plugin for ArgusView (apiVersion: 1).
// Runs in an isolated background utilityProcess — no UI code, no raw secret disk writes.
import { safe } from './errors'
import { thumbnailUrl, trusted } from './eventClip'
import { closeChannel, validId } from './historyClipApi'
import { RealtimeSubscriber } from './realtime'
import * as SecurityPolicy from './securityPolicy'
import { VivintClient, type History } from './vivint'

interface SecretStore {
  get(key: string): string | undefined
  getAll(): Record<string, string>
  set(key: string, value: string): Promise<void>
  setMany(values: Record<string, string>): Promise<void>
  delete(key: string): Promise<void>
  clear(): Promise<void>
}

interface PushEmitter {
  onAlert(alert: unknown): void
  onCameraHint(cameraKey: string, time: number): void
  onStatus?(status: string): void
}

const PENDING_TTL_MS = 10 * 60 * 1000
const pending = new Map<string, { client: VivintClient; at: number }>()
const subscriptions = new Map<string, RealtimeSubscriber>()
const renewing = new Map<string, Promise<void>>()
const allowedCamerasCache = new Map<string, { keys: Set<string>; until: number }>()
const allowedCamerasPending = new Map<string, Promise<boolean>>()

const ALLOWED_CACHE_MS = 60000

function purgeStalePending(): void {
  const now = Date.now()
  for (const [id, entry] of pending) {
    if (now - entry.at > PENDING_TTL_MS) {
      entry.client.clear()
      pending.delete(id)
    }
  }
}

function cacheAllowedCameras(instanceId: string, rawKeys: Iterable<string>): void {
  allowedCamerasCache.set(instanceId, { keys: new Set(rawKeys), until: Date.now() + ALLOWED_CACHE_MS })
}

async function isThumbnailCameraAllowed(instanceId: string, event: History, secrets: SecretStore): Promise<boolean> {
  if (!/^[0-9]+$/.test(event.panel) || !/^[0-9]+$/.test(event.device)) return false
  const target = `${event.panel}:${event.device}`
  const hit = allowedCamerasCache.get(instanceId)
  if (hit && hit.until > Date.now() && hit.keys.has(target)) return true
  const reqKey = `${instanceId}:${target}`
  let inflight = allowedCamerasPending.get(reqKey)
  if (!inflight) {
    // Use recordingCameraAllowed() rather than cameras() so thumbnail checks never fetch RTSP panel-login passwords.
    inflight = withClient(instanceId, secrets, async client => {
      const ok = await client.recordingCameraAllowed(event)
      if (ok) {
        const cur = allowedCamerasCache.get(instanceId)
        const next = new Set(cur && cur.until > Date.now() ? cur.keys : [])
        next.add(target)
        cacheAllowedCameras(instanceId, next)
      }
      return ok
    }).finally(() => {
      allowedCamerasPending.delete(reqKey)
    })
    allowedCamerasPending.set(reqKey, inflight)
  }
  return inflight
}

function makeKey(instanceId: string, rawKey: string): string {
  return `vivint:${instanceId}:${rawKey}`
}

/** True only when Vivint explicitly rejected the refresh token / grant (not on transient network, WAF 403, or 5xx/429 errors). */
export function isRefreshRejected(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '')
  if (/temporarily_unavailable|server_error|rate limit|HTTP 429|HTTP 5\d\d|non-JSON/i.test(msg)) return false
  return /\b(invalid_grant|invalid_client|unauthorized_client|access_denied|login_required|interaction_required|HTTP 401)\b|Full sign-in required/i.test(msg)
}

export type RenewTokensFn = (access: string, refresh: string, accessUntil: number) => Promise<{ access: string; refresh: string; accessUntil: number }>

const defaultRenewTokens: RenewTokensFn = async (access, refresh, accessUntil) => {
  const client = new VivintClient()
  try {
    client.restore(access, refresh, accessUntil)
    await client.renew()
    return {
      access: client.access() ?? '',
      refresh: client.refresh() ?? '',
      accessUntil: client.accessUntil()
    }
  } finally {
    client.clear()
  }
}

export async function ensureFreshTokens(
  instanceId: string,
  secrets: SecretStore,
  failedAccessToken?: string,
  renewFn: RenewTokensFn = defaultRenewTokens
): Promise<{ access: string; refresh: string; accessUntil: number }> {
  // Serialize concurrent refreshes so two simultaneous 401s never burn a single-use rotating refresh token.
  while (renewing.has(instanceId)) {
    try { await renewing.get(instanceId) } catch { /* re-check state below */ }
  }
  const refresh = secrets.get('refresh')
  if (!refresh) throw new Error('SESSION_EXPIRED: 30-day Vivint sign-in expired. Renew this source in Settings.')
  const access = secrets.get('access') ?? ''
  const accessUntil = Number(secrets.get('accessUntil') ?? '0') || 0
  // If another caller already rotated past the failed access token, reuse the fresh token instead of renewing again.
  if (failedAccessToken !== undefined) {
    if (access && access !== failedAccessToken && accessUntil > Date.now() + 30000) {
      return { access, refresh, accessUntil }
    }
  } else if (access && accessUntil > Date.now() + 30000) {
    return { access, refresh, accessUntil }
  }

  const task = (async () => {
    let rotated: { access: string; refresh: string; accessUntil: number }
    try {
      rotated = await renewFn(access, refresh, accessUntil)
    } catch (e) {
      if (isRefreshRejected(e)) {
        await secrets.clear()
        throw new Error('SESSION_EXPIRED: Vivint session renewal could not be confirmed. Renew this source in Settings.')
      }
      throw e
    }
    await secrets.setMany({
      access: rotated.access,
      refresh: rotated.refresh || refresh,
      accessUntil: String(rotated.accessUntil)
    })
  })()
  renewing.set(instanceId, task)
  try {
    await task
  } finally {
    if (renewing.get(instanceId) === task) renewing.delete(instanceId)
  }
  return {
    access: secrets.get('access') ?? '',
    refresh: secrets.get('refresh') ?? '',
    accessUntil: Number(secrets.get('accessUntil') ?? '0') || 0
  }
}

async function withClient<T>(instanceId: string, secrets: SecretStore, fn: (client: VivintClient) => Promise<T>): Promise<T> {
  let usedAccess = ''
  const runOnce = async (failedAccess?: string): Promise<T> => {
    const { access, refresh, accessUntil } = await ensureFreshTokens(instanceId, secrets, failedAccess)
    usedAccess = access
    const client = new VivintClient()
    try {
      client.restore(access, refresh, accessUntil)
      return await fn(client)
    } finally {
      client.clear()
    }
  }
  try {
    return await runOnce(undefined)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e ?? '')
    if (/\b(?:HTTP 401|UNAUTHENTICATED)\b/.test(msg) && !msg.startsWith('SESSION_EXPIRED:')) {
      return await runOnce(usedAccess)
    }
    throw e
  }
}

async function finishAuth(instanceId: string, client: VivintClient, secrets: SecretStore, checkCameras: boolean) {
  try {
    if (!client.refresh()) {
      return { status: 'error' as const, message: 'Vivint did not issue a renewable session. Sign in again.' }
    }
    if (checkCameras) await client.cameras()
    await secrets.setMany({
      access: client.access() ?? '',
      refresh: client.refresh() ?? '',
      accessUntil: String(client.accessUntil())
    })
    subscriptions.get(instanceId)?.wakeNow()
    return {
      status: 'connected' as const,
      expiresAt: Date.now() + SecurityPolicy.SESSION_MS
    }
  } finally {
    client.clear()
    if (pending.get(instanceId)?.client === client) pending.delete(instanceId)
  }
}

const MAX_THUMB_BYTES = 2 * 1024 * 1024

const vivintPlugin = {
  setupSchema() {
    return [
      { name: 'label', type: 'text', label: 'Source name', placeholder: 'Home Vivint', required: false },
      { name: 'email', type: 'email', label: 'Vivint email', placeholder: 'you@example.com', required: true },
      { name: 'password', type: 'password', label: 'Vivint password', required: true, secret: true }
    ]
  },

  async connect(instanceId: string, config: Record<string, string>, secrets: SecretStore) {
    purgeStalePending()
    pending.get(instanceId)?.client.clear()
    pending.delete(instanceId)
    const email = (config.email ?? '').trim()
    const password = config.password ?? ''
    if (!email || !password) return { status: 'error', message: 'Enter your Vivint email and password.' }
    const client = new VivintClient()
    pending.set(instanceId, { client, at: Date.now() })
    try {
      const done = await client.login(email, password)
      if (!done) return { status: 'mfa_required', prompt: 'Enter the code from your latest Vivint message.' }
      return await finishAuth(instanceId, client, secrets, true)
    } catch (e) {
      client.clear()
      if (pending.get(instanceId)?.client === client) pending.delete(instanceId)
      return { status: 'error', message: safe(e) }
    }
  },

  async verify(instanceId: string, code: string, secrets: SecretStore) {
    purgeStalePending()
    const entry = pending.get(instanceId)
    const client = entry?.client
    if (!client) return { status: 'error', message: 'Start Vivint sign-in again.' }
    const clean = code.trim()
    if (!/^[0-9]{4,10}$/.test(clean)) return { status: 'error', message: 'Enter the numeric verification code.' }
    try {
      const done = await client.verify(clean)
      if (!done) return { status: 'mfa_required', prompt: 'Enter the next verification code.' }
      return await finishAuth(instanceId, client, secrets, true)
    } catch (e) {
      const msg = safe(e)
      if (/expired|session or challenge rejected|rate limit|start sign-in again/i.test(msg)) {
        client.clear()
        if (pending.get(instanceId)?.client === client) pending.delete(instanceId)
      }
      return { status: 'error', message: msg }
    }
  },

  async listCameras(instanceId: string, secrets: SecretStore, label?: string) {
    return withClient(instanceId, secrets, async client => {
      const raw = await client.cameras()
      cacheAllowedCameras(instanceId, raw.map(c => c.key))
      const sourceName = label || 'Vivint'
      return raw.map(cam => ({
        key: makeKey(instanceId, cam.key),
        sourceId: instanceId,
        sourceName,
        providerId: 'vivint',
        name: cam.name,
        streams: cam.streams.map(s => ({ ...s, transport: 'rtsp' as const })),
        capabilities: {
          continuousStream: true,
          localAiSupported: true,
          dvrSupported: true,
          audio: true,
          cloudHistory: true,
          pushEvents: true
        }
      }))
    })
  },

  async fetchOverview(instanceId: string, localTime: boolean, secrets: SecretStore, label?: string) {
    return withClient(instanceId, secrets, async client => {
      const ov = await client.overview(localTime)
      const sourceName = label || 'Vivint'
      return {
        arm: ov.arm,
        dvr: ov.dvr,
        historyAvailable: ov.historyAvailable,
        report: ov.stats.report(),
        events: ov.events.map(e => ({
          ...e,
          sourceId: instanceId,
          sourceName,
          cameraKey: e.device ? makeKey(instanceId, `${e.panel}:${e.device}`) : makeKey(instanceId, e.panel),
          playable: !e.kind.startsWith('System ') && (trusted(e.clip) !== null || validId(e.historyId)),
          hasThumbnail: !e.kind.startsWith('System ') && thumbnailUrl(e.storageProvider, e.thumbnail) !== null
        }))
      }
    })
  },

  async pollAlerts(instanceId: string, localTime: boolean, secrets: SecretStore, label?: string) {
    return withClient(instanceId, secrets, async client => {
      const batch = await client.alerts(localTime)
      const sourceName = label || 'Vivint'
      const cameraArms: Record<string, string> = {}
      for (const [rawKey, arm] of batch.cameraArms) {
        cameraArms[makeKey(instanceId, rawKey)] = arm
      }
      return {
        cameraArms,
        historyResponses: batch.stats.historyResponses,
        historyFailures: batch.stats.historyFailures,
        report: batch.stats.report(),
        events: batch.events.map(a => {
          const camKey = a.history ? makeKey(instanceId, `${a.history.panel}:${a.history.device}`) : undefined
          return {
            ...a,
            key: `vivint:${instanceId}:${a.key}`,
            sourceId: instanceId,
            cameraKey: camKey,
            history: a.history ? {
              ...a.history,
              sourceId: instanceId,
              sourceName,
              providerId: 'vivint',
              cameraKey: camKey,
              playable: trusted(a.history.clip) !== null || validId(a.history.historyId),
              hasThumbnail: thumbnailUrl(a.history.storageProvider, a.history.thumbnail) !== null
            } : null
          }
        })
      }
    })
  },

  async resolveClipUrl(instanceId: string, event: History, secrets: SecretStore): Promise<string> {
    return withClient(instanceId, secrets, client => client.resolveHistoryClip(event, () => {}))
  },

  async fetchThumbnail(instanceId: string, event: History, secrets: SecretStore): Promise<string | null> {
    const url = thumbnailUrl(event.storageProvider, event.thumbnail)
    if (!url) return null
    const allowed = await isThumbnailCameraAllowed(instanceId, event, secrets)
    if (!allowed) return null
    const response = await fetch(url, {
      headers: { Accept: 'image/jpeg, image/png, image/webp' },
      redirect: 'manual',
      signal: AbortSignal.timeout(20000)
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      return null
    }
    const ct = (response.headers.get('content-type') ?? '').toLowerCase()
    const mime = ct.startsWith('image/png') ? 'image/png'
      : ct.startsWith('image/webp') ? 'image/webp'
        : ct.startsWith('image/jpeg') || ct.startsWith('image/jpg') || ct.startsWith('application/octet-stream') ? 'image/jpeg'
          : ''
    if (!mime) { await response.body?.cancel(); return null }
    const len = Number(response.headers.get('content-length') ?? '0')
    if (len > MAX_THUMB_BYTES) { await response.body?.cancel(); return null }
    const chunks: Uint8Array[] = []
    let total = 0
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > MAX_THUMB_BYTES) { await reader.cancel(); return null }
      chunks.push(value)
    }
    if (!total) return null
    const buf = Buffer.concat(chunks, total)
    return `data:${mime};base64,${buf.toString('base64')}`
  },

  async subscribeEvents(instanceId: string, secrets: SecretStore, emitter: PushEmitter, label?: string): Promise<void> {
    subscriptions.get(instanceId)?.close()
    const sourceName = label || 'Vivint'
    const sub = new RealtimeSubscriber(
      () => withClient(instanceId, secrets, c => c.realtimeConfig()),
      {
        status: msg => emitter.onStatus?.(msg),
        signals: () => {},
        doorbell: (_src, config, ding) => {
          const camKey = makeKey(instanceId, `${ding.panel}:${ding.device}`)
          emitter.onCameraHint(camKey, ding.time)
          void withClient(instanceId, secrets, c => c.realtimeDoorbell(config, ding)).then(raw => {
            if (!raw) return
            emitter.onAlert({
              ...raw,
              key: `vivint:${instanceId}:${raw.key}`,
              sourceId: instanceId,
              cameraKey: camKey,
              history: raw.history ? { ...raw.history, sourceId: instanceId, sourceName, cameraKey: camKey } : null
            })
          }).catch(() => {})
        },
        cameraHint: (_src, panel, device, time) => {
          emitter.onCameraHint(makeKey(instanceId, `${panel}:${device}`), time)
        }
      }
    )
    subscriptions.set(instanceId, sub)
    sub.start()
  },

  async unsubscribeEvents(instanceId: string): Promise<void> {
    subscriptions.get(instanceId)?.close()
    subscriptions.delete(instanceId)
  },

  async disconnect(instanceId: string): Promise<void> {
    pending.get(instanceId)?.client.clear()
    pending.delete(instanceId)
    allowedCamerasCache.delete(instanceId)
    for (const key of [...allowedCamerasPending.keys()]) {
      if (key.startsWith(`${instanceId}:`)) allowedCamerasPending.delete(key)
    }
    subscriptions.get(instanceId)?.close()
    subscriptions.delete(instanceId)
    if (subscriptions.size === 0 && pending.size === 0) closeChannel()
  }
}

export default vivintPlugin
