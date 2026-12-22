// Port of EventClip URL classification. Only trusted Vivint HTTPS links or signed Wasabi
// MP4 links are ever contacted; values are classified without being exposed.

export type JsonObject = Record<string, unknown>

export function value(event: JsonObject, field: string): string {
  const v = event[field]
  return typeof v === 'string' ? v.trim() : ''
}

/** Mirrors okhttp HttpUrl.parse: only http/https URLs parse. */
export function parseHttpUrl(raw: string | null | undefined): URL | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

function secureUrl(raw: string | null | undefined): URL | null {
  if (raw == null || raw.length > 8192) return null
  const u = parseHttpUrl(raw)
  return u && u.protocol === 'https:' && (u.port === '' || u.port === '443') && u.username === '' && u.password === '' && u.hash === '' && !raw.includes('#') ? u : null
}

function wasabi(u: URL | null): boolean {
  return u !== null && (u.hostname === 'wasabisys.com' || u.hostname.endsWith('.wasabisys.com'))
}

function lastSegment(u: URL): string {
  const segments = u.pathname.split('/')
  const raw = segments[segments.length - 1] ?? ''
  try { return decodeURIComponent(raw) } catch { return raw }
}

export function signatureShape(raw: string | null | undefined): string {
  if (raw == null || raw.trim() === '') return 'Empty'
  if (raw.length > 8192) return 'Oversized opaque value'
  const url = parseHttpUrl(raw)
  const q = url === null ? raw : url.search.replace(/^\?/, '')
  if (!q) return 'URL without query'
  const lower = q.toLowerCase()
  if (lower.includes('x-amz-signature=') && lower.includes('x-amz-credential=')) return 'S3 signature v4 fields'
  if (lower.includes('signature=') && lower.includes('awsaccesskeyid=')) return 'S3 signature v2 fields'
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw)) return 'Three-part token-shaped value'
  if (url !== null) return 'URL with other query fields'
  if (raw.includes('=') && raw.includes('&')) return 'Query-like value'
  return 'Opaque value'
}

export function thumbnailUrl(provider: string, raw: string): URL | null {
  const u = secureUrl(raw)
  return provider.toLowerCase() === 'wasabi' && wasabi(u) ? u : null
}

export function suppliedClip(event: JsonObject): string {
  const original = value(event, 'clu')
  if (trusted(original) !== null) return original
  if (value(event, 'storage_provider').toLowerCase() !== 'wasabi') return original
  for (const field of ['clu', 'clpt', 'hdt']) {
    const raw = value(event, field)
    const u = secureUrl(raw)
    if (!u || !wasabi(u) || !signatureShape(raw).startsWith('S3 signature')) continue
    const filename = lastSegment(u)
    if (filename.toLowerCase().endsWith('.mp4') && (raw === original || filename === original)) return raw
  }
  return original
}

export function trusted(raw: string | null | undefined): URL | null {
  if (raw == null || raw.length > 8192) return null
  const u = parseHttpUrl(raw)
  if (!u || u.protocol !== 'https:' || (u.port !== '' && u.port !== '443') || u.username !== '' || u.password !== '' || u.hash !== '' || raw.includes('#')) return null
  const h = u.hostname.toLowerCase()
  if (h === 'vivint.com' || h.endsWith('.vivint.com') || h === 'vivintsky.com' || h.endsWith('.vivintsky.com')) return u
  return wasabi(u) && lastSegment(u).toLowerCase().endsWith('.mp4') && signatureShape(raw).startsWith('S3 signature') ? u : null
}

export function shape(raw: string | null | undefined): string {
  if (!raw) return 'Empty'
  const u = parseHttpUrl(raw)
  if (u) return u.protocol === 'https:' ? (wasabi(u) ? 'Wasabi HTTPS address' : trusted(raw) !== null ? 'Vivint HTTPS address' : 'Other HTTPS address') : 'Non-HTTPS address'
  if (raw.startsWith('/') || raw.includes('/')) return 'Relative path or other reference'
  if (raw.toLowerCase().endsWith('.mp4')) return 'MP4 filename'
  return 'Opaque reference'
}

export function provider(raw: string): string {
  const s = raw.toLowerCase()
  if (s === '') return 'Empty'
  if (s === 'wasabi') return 'Wasabi cloud storage'
  if (s.includes('edge')) return 'Edge-related'
  if (s.includes('cloud')) return 'Cloud-related'
  if (s.includes('spacemonkey') || s.includes('smart_drive')) return 'Smart Drive-related'
  if (s === 's3' || s.includes('aws')) return 'S3/AWS-related'
  return 'Other provider'
}

/** Approximates okhttp topPrivateDomain (registrable domain) without a public-suffix list. */
export function registrableDomain(raw: string): string {
  const u = parseHttpUrl(raw)
  if (!u || u.protocol !== 'https:') return 'No HTTPS domain'
  const labels = u.hostname.split('.').filter(Boolean)
  if (labels.length < 2 || /^[0-9.]+$/.test(u.hostname)) return 'Non-public or unavailable domain'
  const twoPartSuffix = labels.length >= 3 && labels[labels.length - 2].length <= 3 && labels[labels.length - 1].length === 2
  return labels.slice(twoPartSuffix ? -3 : -2).join('.')
}

// ---- RecordingLoader error policy ----
export function retryable(error: unknown): boolean {
  for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
    const err = e as { name?: string; code?: string; message?: string }
    const m = err.message ?? ''
    if (/certificate|ssl|tls/i.test(err.code ?? '') || (err.name === 'AbortError' && m.includes('canceled'))) return false
    if (/HTTP (401|403|404|429)([^0-9]|$)/.test(m) || /gRPC: (UNAUTHENTICATED|PERMISSION_DENIED|RESOURCE_EXHAUSTED|INVALID_ARGUMENT|NOT_FOUND)/.test(m)) return false
    if (['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(err.code ?? '')) return true
    if (err.name === 'TimeoutError' || m === 'fetch failed') return true
    if (/HTTP (500|502|503|504)([^0-9]|$)/.test(m) || /gRPC: (UNAVAILABLE|DEADLINE_EXCEEDED|ABORTED)/.test(m)) return true
    if (m === '' || m.toLowerCase().includes('unexpected end of stream')) return true
  }
  return false
}

const SAFE_MESSAGES = new Set(['Camera authorization or privacy check failed', 'History identifier unavailable', 'Clip service returned no URL',
  'Clip service returned unsupported URL', 'Legacy clip service returned no supported URL', 'Response is not MP4 media',
  'Response is not a recognized MP4 file', 'Clip unavailable or too large', 'Vivint session unavailable', 'Playback canceled'])

export function safeError(error: unknown): string {
  const s = error instanceof Error ? error.message : ''
  if (s && (/^Clip gRPC: [A-Z_]+$/.test(s) || /^Clip HTTP [0-9]{3} \(no redirect or credential forwarding\)$/.test(s) || SAFE_MESSAGES.has(s))) return s
  if (retryable(error)) return 'Temporary network or recording service error'
  return `Recording request failed (${error instanceof Error ? error.name : 'Error'})`
}
