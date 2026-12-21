// Standalone external Vivint connector plugin entry (Phase 4).
// Implements the declarative PluginModuleExport contract so Vivint can run inside
// an isolated PluginHost utilityProcess with zero UI code and zero direct disk writes.
import { defaultCapabilities, makeCameraKey, type Camera, type ConnectResult, type SecretStore, type SetupField } from '../core/provider'
import * as SecurityPolicy from '../core/securityPolicy'
import { VivintClient } from '../core/vivint'
import type { PluginModuleExport } from './protocol'

const pending = new Map<string, VivintClient>()

const vivintPlugin: PluginModuleExport = {
  setupSchema(): SetupField[] {
    return [
      { name: 'label', type: 'text', label: 'Source name', placeholder: 'Home Vivint', required: false },
      { name: 'email', type: 'email', label: 'Vivint email', placeholder: 'you@example.com', required: true },
      { name: 'password', type: 'password', label: 'Vivint password', required: true, secret: true }
    ]
  },

  async connect(instanceId: string, config: Record<string, string>, secrets: SecretStore): Promise<ConnectResult> {
    pending.get(instanceId)?.clear()
    pending.delete(instanceId)

    const email = (config.email ?? '').trim()
    const password = config.password ?? ''
    if (!email || !password) return { status: 'error', message: 'Enter your Vivint email and password.' }

    const client = new VivintClient()
    pending.set(instanceId, client)
    try {
      const done = await client.login(email, password)
      if (!done) {
        return { status: 'mfa_required', prompt: 'Enter the code from your latest Vivint message.' }
      }
      return await finishSignIn(instanceId, client, secrets)
    } catch (e) {
      client.clear()
      pending.delete(instanceId)
      return { status: 'error', message: e instanceof Error && e.message ? e.message : 'Vivint sign-in failed.' }
    }
  },

  async verify(instanceId: string, code: string, secrets: SecretStore): Promise<ConnectResult> {
    const client = pending.get(instanceId)
    if (!client) return { status: 'error', message: 'Start Vivint sign-in again.' }
    const clean = code.trim()
    if (!/^[0-9]{4,10}$/.test(clean)) return { status: 'error', message: 'Enter the numeric verification code.' }
    try {
      const done = await client.verify(clean)
      if (!done) {
        return { status: 'mfa_required', prompt: 'Enter the next verification code.' }
      }
      return await finishSignIn(instanceId, client, secrets)
    } catch (e) {
      client.clear()
      pending.delete(instanceId)
      return { status: 'error', message: e instanceof Error && e.message ? e.message : 'Verification failed.' }
    }
  },

  async listCameras(instanceId: string, secrets: SecretStore, label?: string): Promise<Camera[]> {
    const refresh = secrets.get('refresh')
    if (!refresh) throw new Error('Vivint session expired. Renew this source in Settings.')
    const access = secrets.get('access') ?? ''
    const accessUntil = Number(secrets.get('accessUntil') ?? '0') || 0
    const client = new VivintClient()
    try {
      client.restore(access, refresh, accessUntil)
      if (client.accessUntil() <= Date.now() + 60000) {
        await client.renew()
        await secrets.setMany({
          access: client.access() ?? '',
          refresh: client.refresh() ?? '',
          accessUntil: String(client.accessUntil())
        })
      }
      const raw = await client.cameras()
      const sourceName = label || 'Vivint'
      return raw.map(cam => ({
        key: makeCameraKey('vivint', instanceId, cam.key),
        sourceId: instanceId,
        sourceName,
        providerId: 'vivint',
        name: cam.name,
        streams: cam.streams.map(s => ({ ...s, transport: 'rtsp' as const })),
        capabilities: defaultCapabilities({ cloudHistory: true, pushEvents: true })
      }))
    } finally {
      client.clear()
    }
  },

  async disconnect(instanceId: string): Promise<void> {
    pending.get(instanceId)?.clear()
    pending.delete(instanceId)
  }
}

async function finishSignIn(instanceId: string, client: VivintClient, secrets: SecretStore): Promise<ConnectResult> {
  try {
    if (!client.refresh()) {
      return { status: 'error', message: 'Vivint did not issue a renewable session. Sign in again.' }
    }
    // Verify usable local streams exist before completing connection.
    await client.cameras()
    await secrets.setMany({
      access: client.access() ?? '',
      refresh: client.refresh() ?? '',
      accessUntil: String(client.accessUntil())
    })
    return {
      status: 'connected',
      expiresAt: Date.now() + SecurityPolicy.SESSION_MS
    }
  } finally {
    client.clear()
    pending.delete(instanceId)
  }
}

export default vivintPlugin
