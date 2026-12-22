// Community Plugin Registry catalog fetcher & validator.
// Pulls plugins.json from the external community registry URL so ArgusView stays 100%
// brand-neutral while offering 1-click in-app discovery and SHA-256 verified installs.
import { SafeError } from '../core/errors'
import { fetchPublicHttps, validatePublicHttpsUrl } from './manager'
import { PLUGIN_ID_RE, RESERVED_PLUGIN_IDS } from './protocol'
import type { CommunityCatalogResult, CommunityPluginEntry } from '../../shared/types'

export const DEFAULT_COMMUNITY_REGISTRY_URL = 'https://robbiesanders.github.io/argusview-plugins'

const SHA256_RE = /^[a-f0-9]{64}$/i
const MAX_CATALOG_BYTES = 1024 * 1024
const MAX_CATALOG_ITEMS = 200

/** Returns the configured public HTTPS base URL for the external community plugin registry. */
export function communityRegistryBaseUrl(): string {
  const override = process.env.ARGUSVIEW_COMMUNITY_PLUGINS_URL?.trim()
  if (override) {
    try {
      return validatePublicHttpsUrl(override).toString().replace(/\/+$/, '')
    } catch { /* fall through to default */ }
  }
  return DEFAULT_COMMUNITY_REGISTRY_URL
}

function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max)
}

function resolveHttpsUrl(raw: unknown, baseUrl: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const resolved = new URL(raw.trim(), baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`)
    return validatePublicHttpsUrl(resolved.toString()).toString()
  } catch {
    return null
  }
}

/** Validates and normalizes a raw community registry `plugins.json` payload. */
export function parseCommunityCatalog(raw: unknown, baseUrl: string): CommunityCatalogResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SafeError('Community plugin catalog has an unexpected format.')
  }
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.plugins)) {
    throw new SafeError('Community plugin catalog is missing its plugin list.')
  }

  const seen = new Set<string>()
  const plugins: CommunityPluginEntry[] = []

  for (const item of obj.plugins.slice(0, MAX_CATALOG_ITEMS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const id = cleanText(rec.id, 41).toLowerCase()
    if (!PLUGIN_ID_RE.test(id) || RESERVED_PLUGIN_IDS.has(id) || seen.has(id)) continue

    const name = cleanText(rec.name, 80)
    const version = cleanText(rec.version, 32)
    const summary = cleanText(rec.summary, 280)
    const downloadUrl = resolveHttpsUrl(rec.downloadUrl, baseUrl)
    if (!name || !version || !summary || !downloadUrl) continue

    const brand = cleanText(rec.brand, 60)
    const author = cleanText(rec.author, 60) || 'Community'
    const sha256Raw = cleanText(rec.sha256, 128).toLowerCase()
    // If a checksum is supplied, it must be valid 64-hex — never silently drop a malformed hash.
    if (sha256Raw && !SHA256_RE.test(sha256Raw)) continue
    const sha256 = sha256Raw || undefined
    const repoUrl = resolveHttpsUrl(rec.repoUrl, baseUrl) ?? undefined
    const tags = Array.isArray(rec.tags)
      ? rec.tags.map(t => cleanText(t, 32)).filter(Boolean).slice(0, 5)
      : []

    seen.add(id)
    plugins.push({
      id,
      name,
      ...(brand ? { brand } : {}),
      version,
      author,
      summary,
      tags,
      downloadUrl,
      ...(sha256 ? { sha256 } : {}),
      ...(repoUrl ? { repoUrl } : {}),
      unofficial: rec.unofficial !== false
    })
  }

  return { sourceUrl: baseUrl, plugins }
}

/** Fetches and validates `plugins.json` from the configured public HTTPS community registry. */
export async function fetchCommunityCatalog(baseUrl = communityRegistryBaseUrl()): Promise<CommunityCatalogResult> {
  const cleanBase = validatePublicHttpsUrl(baseUrl).toString().replace(/\/+$/, '')
  const catalogUrl = `${cleanBase}/plugins.json`

  let response: Response
  let finalUrl: URL
  try {
    const fetched = await fetchPublicHttps(catalogUrl, 'application/json', 10000)
    response = fetched.response
    finalUrl = fetched.finalUrl
  } catch (e) {
    if (e instanceof SafeError) throw e
    throw new SafeError('Could not reach the community plugin registry. Check your internet connection and try again.')
  }

  if (!response.ok || !response.body) {
    throw new SafeError(`Community plugin registry returned HTTP ${response.status}.`)
  }

  const len = Number(response.headers.get('content-length') ?? '0')
  if (len > MAX_CATALOG_BYTES) throw new SafeError('Community plugin catalog is too large.')

  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_CATALOG_BYTES) {
      await reader.cancel()
      throw new SafeError('Community plugin catalog is too large.')
    }
    chunks.push(value)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new SafeError('Community plugin catalog is not valid JSON.')
  }
  const effectiveBase = finalUrl.toString().replace(/\/plugins\.json(?:\?.*)?$/i, '').replace(/\/+$/, '')
  return parseCommunityCatalog(parsed, effectiveBase || cleanBase)
}
