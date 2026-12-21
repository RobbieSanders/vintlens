import type { ConnectResult, PluginManifest, ProviderCamera, SetupField } from './index'

export interface VerifyPluginOptions {
  initialSecrets?: Record<string, string>
  mockConfig?: Record<string, string>
  mockMfaCode?: string
}

export interface VerifyPluginResult {
  ok: true
  manifest: PluginManifest
  schema: SetupField[]
  connectResult: ConnectResult | null
  cameras: ProviderCamera[] | null
  secretsKeys: string[]
}

export function verifyPlugin(pluginDir: string, options?: VerifyPluginOptions): Promise<VerifyPluginResult>
