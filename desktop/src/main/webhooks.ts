// Opt-in local/external webhook notifications (Home Assistant, Discord, ntfy, Pushover, custom).
// Sends only event metadata (never credentials, tokens, or RTSP addresses) with a bounded timeout.

export type WebhookFormat = 'json' | 'discord' | 'ntfy'

export interface WebhookConfig {
  enabled: boolean
  url: string
  format: WebhookFormat
  secret: string
  includeSnapshot: boolean
}

export interface WebhookEvent {
  kind: string
  camera: string
  cameraKey: string
  arm: string
  time: number
  source: string
  confidence?: number
  snapshotDataUrl?: string | null
}

export function validWebhookUrl(raw: string): URL | null {
  if (!raw || raw.length > 2048) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (!u.hostname) return null
    return u
  } catch {
    return null
  }
}

/** Sanitizes an HTTP header value to printable Latin-1 without CRLF so Undici fetch never throws ByteString TypeError. */
function safeHeaderValue(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00b7/g, '-')
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .slice(0, 512)
}

export function buildWebhookRequest(config: WebhookConfig, event: WebhookEvent): { headers: Record<string, string>; body: string | Uint8Array | FormData } {
  const headers: Record<string, string> = { 'User-Agent': 'ArgusView-Desktop' }
  const secret = safeHeaderValue(config.secret)
  if (secret) headers['X-ArgusView-Secret'] = secret
  const safeTime = Number.isFinite(event.time) ? event.time : Date.now()
  const iso = new Date(safeTime).toISOString()

  if (config.format === 'discord') {
    const color = event.kind === 'Doorbell pressed' ? 0xef4444
      : event.kind === 'Person lingering' ? 0xf97316
      : event.kind === 'Person seen' ? 0x38bdf8
      : event.kind === 'Vehicle seen' ? 0xfacc15
      : event.kind === 'Animal seen' ? 0x4ade80 : 0x94a3b8
    const fields = [
      { name: 'Camera', value: event.camera, inline: true },
      { name: 'Alarm mode', value: event.arm, inline: true },
      { name: 'Source', value: event.source, inline: true }
    ]
    if (event.confidence && event.confidence > 0) fields.push({ name: 'Confidence', value: `${event.confidence}%`, inline: true })
    const jpegMatch = config.includeSnapshot && event.snapshotDataUrl
      ? /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(event.snapshotDataUrl)
      : null
    if (jpegMatch) {
      const form = new FormData()
      form.append('payload_json', JSON.stringify({
        username: 'ArgusView',
        embeds: [{ title: event.kind, color, timestamp: iso, fields, image: { url: 'attachment://detection.jpg' } }]
      }))
      const bytes = new Uint8Array(Buffer.from(jpegMatch[1], 'base64'))
      form.append('files[0]', new Blob([bytes], { type: 'image/jpeg' }), 'detection.jpg')
      return { headers, body: form }
    }
    headers['Content-Type'] = 'application/json'
    return {
      headers,
      body: JSON.stringify({
        username: 'ArgusView',
        embeds: [{ title: event.kind, color, timestamp: iso, fields }]
      })
    }
  }

  if (config.format === 'ntfy') {
    headers['Title'] = safeHeaderValue(`ArgusView: ${event.kind}`)
    headers['Priority'] = event.kind === 'Doorbell pressed' || event.kind === 'Person lingering' ? 'high' : 'default'
    headers['Tags'] = event.kind === 'Doorbell pressed' ? 'bell' : event.kind.includes('Person') ? 'bust_in_silhouette' : event.kind.includes('Vehicle') ? 'car' : 'camera'
    const extra = event.confidence && event.confidence > 0 ? ` (${event.confidence}%)` : ''
    const summary = `${event.kind} at ${event.camera}${extra} · ${event.arm} · ${event.source}`
    const jpegMatch = config.includeSnapshot && event.snapshotDataUrl ? /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(event.snapshotDataUrl) : null
    if (jpegMatch) {
      headers['Content-Type'] = 'image/jpeg'
      headers['Filename'] = 'argusview-detection.jpg'
      headers['Message'] = safeHeaderValue(summary)
      return { headers, body: new Uint8Array(Buffer.from(jpegMatch[1], 'base64')) }
    }
    headers['Content-Type'] = 'text/plain; charset=utf-8'
    return { headers, body: summary }
  }

  headers['Content-Type'] = 'application/json'
  const payload: Record<string, unknown> = {
    app: 'ArgusView',
    event: event.kind,
    camera: event.camera,
    cameraKey: event.cameraKey,
    arm: event.arm,
    time: event.time,
    timestamp: iso,
    source: event.source
  }
  if (event.confidence && event.confidence > 0) payload.confidence = event.confidence
  if (config.includeSnapshot && event.snapshotDataUrl) payload.snapshot = event.snapshotDataUrl
  return { headers, body: JSON.stringify(payload) }
}

export async function sendWebhook(config: WebhookConfig, event: WebhookEvent): Promise<{ ok: boolean; status: number; detail: string }> {
  const url = validWebhookUrl(config.url)
  if (!url) return { ok: false, status: 0, detail: 'Invalid webhook URL (must start with http:// or https://).' }
  try {
    const { headers, body } = buildWebhookRequest(config, event)
    const res = await fetch(url.toString(), {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000)
    })
    await res.body?.cancel().catch(() => {})
    if (res.ok) return { ok: true, status: res.status, detail: `Webhook delivered (HTTP ${res.status}).` }
    return { ok: false, status: res.status, detail: `Webhook server returned HTTP ${res.status}.` }
  } catch (e) {
    return { ok: false, status: 0, detail: `Webhook failed (${e instanceof Error ? e.name : 'Network error'}).` }
  }
}
