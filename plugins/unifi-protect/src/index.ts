// Standalone, free, community Ubiquiti UniFi Protect connector plugin for ArgusView (apiVersion: 1).
// Runs in an isolated background utilityProcess — no UI code, no raw secret disk writes.
// Supports Official UniFi Protect Integration API v1 (API Key, Protect 5.x+) AND Classic Local UniFi OS accounts.
import { UniFiProtectClient, clearSharedSession, normalizeConsoleUrl, sanitizeApiKey, type SecretStore, type UniFiCamera } from './client'
import { UniFiEventsSubscriber, UniFiLocalUpdatesSubscriber } from './eventsWs'

interface PushEmitter {
  onAlert(alert: unknown): void
  onCameraHint(cameraKey: string, time: number): void
  onStatus?(status: string): void
}

interface HistoryLike {
  historyId: string
  device: string
  sourceId?: string
}

const subscriptions = new Map<string, UniFiEventsSubscriber | UniFiLocalUpdatesSubscriber>()
const cameraNameCache = new Map<string, Map<string, string>>()

function makeKey(instanceId: string, camId: string): string {
  return `unifi-protect:${instanceId}:${camId}`
}

function clientFromSecrets(instanceId: string, secrets: SecretStore): UniFiProtectClient {
  const host = secrets.get('host') ?? ''
  if (!host) throw new Error('SESSION_EXPIRED: UniFi Protect connection details missing. Reconnect in Settings.')
  return new UniFiProtectClient(
    host,
    secrets.get('apiKey') ?? '',
    secrets.get('username') ?? '',
    secrets.get('password') ?? '',
    secrets.get('cookie') ?? '',
    secrets.get('csrf') ?? '',
    instanceId,
    secrets.get('certFingerprint') ?? ''
  )
}

async function persistSession(client: UniFiProtectClient, secrets: SecretStore): Promise<void> {
  const updates: Record<string, string> = {}
  if (client.sessionCookie && client.sessionCookie !== secrets.get('cookie')) updates.cookie = client.sessionCookie
  if (client.sessionCsrf && client.sessionCsrf !== secrets.get('csrf')) updates.csrf = client.sessionCsrf
  if (client.certFingerprint && !secrets.get('certFingerprint')) updates.certFingerprint = client.certFingerprint
  if (Object.keys(updates).length) await secrets.setMany(updates)
}

function mapCameras(instanceId: string, raw: UniFiCamera[], sourceName: string, hasHistory: boolean, hasPush: boolean) {
  const names = new Map<string, string>()
  for (const c of raw) names.set(c.id, c.name)
  cameraNameCache.set(instanceId, names)

  return raw.map(cam => ({
    key: makeKey(instanceId, cam.id),
    sourceId: instanceId,
    sourceName,
    providerId: 'unifi-protect',
    name: cam.name,
    streams: cam.streams,
    capabilities: {
      continuousStream: true,
      localAiSupported: true,
      dvrSupported: true,
      audio: cam.hasAudio,
      cloudHistory: hasHistory,
      pushEvents: hasPush
    }
  }))
}

const unifiProtectPlugin = {
  setupSchema() {
    return [
      { name: 'label', type: 'text', label: 'Console name', placeholder: 'Home UniFi Protect', required: false },
      { name: 'host', type: 'text', label: 'UniFi Console IP or hostname', placeholder: '192.168.1.1', required: true },
      { name: 'apiKey', type: 'password', label: 'Integration API Key (Protect 5.x+, recommended)', placeholder: 'From Protect → Settings → Control Plane → Integrations', required: false, secret: true },
      { name: 'username', type: 'text', label: 'Local username (only if not using API Key)', placeholder: 'argusview', required: false },
      { name: 'password', type: 'password', label: 'Local password (only if not using API Key)', placeholder: 'Password', required: false, secret: true }
    ]
  },

  async connect(instanceId: string, config: Record<string, string>, secrets: SecretStore) {
    const rawHost = (config.host ?? '').trim()
    const apiKey = (config.apiKey ?? '').trim()
    const username = (config.username ?? '').trim()
    const password = config.password ?? ''

    if (!rawHost) return { status: 'error', message: 'Enter your UniFi Console IP address (for example, 192.168.1.1).' }
    if (!apiKey && (!username || !password)) {
      return { status: 'error', message: 'Enter either a UniFi Protect API Key (recommended) or a local UniFi username and password.' }
    }

    let baseUrl: URL
    let cleanKey = ''
    try {
      baseUrl = normalizeConsoleUrl(rawHost)
      if (apiKey) cleanKey = sanitizeApiKey(apiKey)
    } catch (e) {
      return { status: 'error', message: e instanceof Error ? e.message : 'Invalid UniFi Console address.' }
    }

    const client = new UniFiProtectClient(baseUrl.toString(), cleanKey, username, password, '', '', instanceId)
    try {
      if (cleanKey) {
        await client.verifyApiKey()
      }
      if (username && password) {
        await client.loginLocal()
      }
      // Verify we can actually list at least one RTSP(S)-capable camera.
      let cams: UniFiCamera[]
      if (cleanKey) {
        cams = await client.listCamerasViaApiKey()
      } else {
        const boot = await client.fetchBootstrap()
        cams = boot.cameras
      }
      if (!cams.length) {
        return {
          status: 'error',
          message: cleanKey
            ? 'Connected to UniFi Protect, but no cameras with RTSPS streams were found.'
            : 'Connected to UniFi Protect, but no cameras have RTSPS enabled yet. Enable RTSPS in Protect → Camera → Settings → Advanced, or use a Protect 5.x+ API Key to enable it automatically.'
        }
      }

      const toStore: Record<string, string> = { host: baseUrl.toString() }
      if (cleanKey) toStore.apiKey = cleanKey
      if (username && password) {
        toStore.username = username
        toStore.password = password
      }
      if (client.sessionCookie) toStore.cookie = client.sessionCookie
      if (client.sessionCsrf) toStore.csrf = client.sessionCsrf
      if (client.certFingerprint) toStore.certFingerprint = client.certFingerprint
      // Clear stale keys from a previous auth mode before storing the new credentials.
      await secrets.clear()
      await secrets.setMany(toStore)
      cameraNameCache.set(instanceId, new Map(cams.map(c => [c.id, c.name])))
      subscriptions.get(instanceId)?.wakeNow()
      return { status: 'connected' }
    } catch (e) {
      return { status: 'error', message: e instanceof Error && e.message ? e.message : 'Could not connect to UniFi Protect.' }
    }
  },

  async listCameras(instanceId: string, secrets: SecretStore, label?: string) {
    const client = clientFromSecrets(instanceId, secrets)
    const sourceName = label || 'UniFi Protect'
    const cams = client.hasApiKey
      ? await client.listCamerasViaApiKey()
      : (await client.fetchBootstrap()).cameras
    await persistSession(client, secrets)
    return mapCameras(instanceId, cams, sourceName, client.hasLocalCreds, client.hasApiKey)
  },

  async fetchSnapshot(instanceId: string, cameraKey: string, secrets: SecretStore): Promise<string | null> {
    const camId = cameraKey.split(':').slice(2).join(':')
    if (!camId) return null
    const client = clientFromSecrets(instanceId, secrets)
    const snap = client.hasApiKey
      ? await client.fetchSnapshotViaApiKey(camId)
      : await client.fetchSnapshotLocal(camId)
    await persistSession(client, secrets)
    return snap
  },

  async fetchOverview(instanceId: string, _localTime: boolean, secrets: SecretStore, label?: string) {
    const client = clientFromSecrets(instanceId, secrets)
    if (!client.hasLocalCreds) {
      return { arm: 'Always', dvr: false, historyAvailable: false, events: [] }
    }
    const sourceName = label || 'UniFi Protect'
    let names = cameraNameCache.get(instanceId)
    if (!names || !names.size) {
      const boot = await client.fetchBootstrap()
      names = boot.cameraNameById
      cameraNameCache.set(instanceId, names)
    }
    const rawEvents = await client.fetchEventsLocal(Date.now() - 24 * 3600000, 80, names)
    await persistSession(client, secrets)
    return {
      arm: 'Always',
      dvr: false,
      historyAvailable: true,
      report: `UniFi Protect local events: ${rawEvents.length}`,
      events: rawEvents.map(e => ({
        kind: e.kind,
        camera: e.cameraName,
        time: e.time,
        panel: instanceId,
        device: e.cameraId,
        clip: '',
        thumbnail: e.id,
        storageProvider: 'unifi-protect',
        clipAuth: '',
        hdAuth: '',
        historyId: e.id,
        sourceId: instanceId,
        sourceName,
        providerId: 'unifi-protect',
        cameraKey: makeKey(instanceId, e.cameraId),
        playable: false,
        hasThumbnail: e.hasThumbnail
      }))
    }
  },

  async pollAlerts(instanceId: string, _localTime: boolean, secrets: SecretStore, label?: string) {
    const client = clientFromSecrets(instanceId, secrets)
    if (!client.hasLocalCreds) {
      // API-Key-only mode delivers alerts over WebSocket push; return a healthy neutral response so AlertService never backs off.
      const cameraArms: Record<string, string> = {}
      const cached = cameraNameCache.get(instanceId)
      if (cached) for (const camId of cached.keys()) cameraArms[makeKey(instanceId, camId)] = 'Always'
      return { cameraArms, events: [], historyResponses: 1, historyFailures: 0, report: 'UniFi Protect real-time push mode (API Key)' }
    }
    const sourceName = label || 'UniFi Protect'
    let names = cameraNameCache.get(instanceId)
    if (!names || !names.size) {
      const boot = await client.fetchBootstrap()
      names = boot.cameraNameById
      cameraNameCache.set(instanceId, names)
    }
    const rawEvents = await client.fetchEventsLocal(Date.now() - 10 * 60000, 30, names)
    await persistSession(client, secrets)
    const cameraArms: Record<string, string> = {}
    for (const camId of names.keys()) cameraArms[makeKey(instanceId, camId)] = 'Always'
    return {
      cameraArms,
      historyResponses: 1,
      historyFailures: 0,
      report: `UniFi Protect events polled: ${rawEvents.length}`,
      events: rawEvents.map(e => {
        const camKey = makeKey(instanceId, e.cameraId)
        return {
          key: `unifi-protect:${instanceId}:${e.id}`,
          camera: e.cameraName,
          kind: e.kind,
          arm: 'Always',
          time: e.time,
          sourceId: instanceId,
          cameraKey: camKey,
          history: {
            kind: e.kind,
            camera: e.cameraName,
            time: e.time,
            panel: instanceId,
            device: e.cameraId,
            clip: '',
            thumbnail: e.id,
            storageProvider: 'unifi-protect',
            clipAuth: '',
            hdAuth: '',
            historyId: e.id,
            sourceId: instanceId,
            sourceName,
            providerId: 'unifi-protect',
            cameraKey: camKey,
            playable: false,
            hasThumbnail: e.hasThumbnail
          }
        }
      })
    }
  },

  async fetchThumbnail(instanceId: string, event: HistoryLike, secrets: SecretStore): Promise<string | null> {
    const client = clientFromSecrets(instanceId, secrets)
    if (!client.hasLocalCreds || !event?.historyId) return null
    const data = await client.fetchEventThumbnailLocal(event.historyId)
    await persistSession(client, secrets)
    return data
  },

  async subscribeEvents(instanceId: string, secrets: SecretStore, emitter: PushEmitter, _label?: string): Promise<void> {
    subscriptions.get(instanceId)?.close()
    const client = clientFromSecrets(instanceId, secrets)
    const emitEvent = (ev: { id: string; cameraId: string; kind: string; time: number; alertKeySuffix?: string }): void => {
      const camKey = makeKey(instanceId, ev.cameraId)
      const camName = cameraNameCache.get(instanceId)?.get(ev.cameraId) ?? ev.cameraId
      emitter.onCameraHint(camKey, ev.time)
      emitter.onAlert({
        key: `unifi-protect:${instanceId}:${ev.id}${ev.alertKeySuffix ? ':' + ev.alertKeySuffix : ''}`,
        camera: camName,
        kind: ev.kind,
        arm: 'Always',
        time: ev.time,
        sourceId: instanceId,
        cameraKey: camKey,
        history: null
      })
    }

    if (!client.hasApiKey) {
      if (!client.hasLocalCreds) {
        emitter.onStatus?.('Push events unavailable (missing credentials)')
        return
      }
      // Classic local-account mode: decode binary push events from /proxy/protect/ws/updates.
      const sub = new UniFiLocalUpdatesSubscriber(client.baseUrl, async () => {
        const fresh = clientFromSecrets(instanceId, secrets)
        const boot = await fresh.fetchBootstrap()
        cameraNameCache.set(instanceId, boot.cameraNameById)
        await persistSession(fresh, secrets)
        return {
          cookie: fresh.sessionCookie,
          lastUpdateId: boot.lastUpdateId,
          certFingerprint: fresh.certFingerprint || (secrets.get('certFingerprint') ?? '')
        }
      }, {
        onStatus: msg => emitter.onStatus?.(msg),
        onEvent: emitEvent
      })
      subscriptions.set(instanceId, sub)
      sub.start()
      return
    }

    // Populate cameraNameCache after worker restarts so per-camera mute toggles & UI names resolve properly.
    if (!cameraNameCache.get(instanceId)?.size) {
      try {
        const cams = await client.listCamerasViaApiKey()
        cameraNameCache.set(instanceId, new Map(cams.map(c => [c.id, c.name])))
      } catch { /* fallback to camera id until listCameras runs */ }
    }
    const sub = new UniFiEventsSubscriber(client.baseUrl, () => secrets.get('apiKey') ?? '', {
      onStatus: msg => emitter.onStatus?.(msg),
      onEvent: emitEvent
    }, () => secrets.get('certFingerprint') ?? '')
    subscriptions.set(instanceId, sub)
    sub.start()
  },

  async unsubscribeEvents(instanceId: string): Promise<void> {
    subscriptions.get(instanceId)?.close()
    subscriptions.delete(instanceId)
  },

  async disconnect(instanceId: string): Promise<void> {
    subscriptions.get(instanceId)?.close()
    subscriptions.delete(instanceId)
    cameraNameCache.delete(instanceId)
    clearSharedSession(instanceId)
  }
}

export default unifiProtectPlugin
