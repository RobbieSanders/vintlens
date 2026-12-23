// Main-process WebRTC (WHEP & plugin SDP) signaling proxy.
// Renderer creates the RTCPeerConnection and sends only (cameraKey, sdpOffer) over IPC;
// credentials, Authorization headers, and WHEP endpoint URLs stay strictly in main.
import { randomUUID } from 'node:crypto'
import { SafeError } from '../core/errors'
import type { Stream } from '../core/provider'

interface ActiveWebRtcSession {
  id: string
  owner: number
  cameraKey: string
  resourceUrl: string | null
  etag: string | null
  headers: Record<string, string>
}

export interface WhepIceServer {
  urls: string
  username?: string
  credential?: string
}

export interface WebRtcOfferResult {
  sessionId: string
  sdpAnswer: string
  iceServers?: WhepIceServer[]
}

/** Parses RFC 9725 WHEP `Link: <stun:...>; rel="ice-server"; username="..."; credential="..."` headers. */
export function parseWhepIceLinks(rawLinkHeader: string | null): WhepIceServer[] {
  if (!rawLinkHeader) return []
  const out: WhepIceServer[] = []
  for (const part of rawLinkHeader.split(',')) {
    const uriMatch = /<\s*((?:stuns?|turns?):[^>\s]+)\s*>/i.exec(part)
    if (!uriMatch) continue
    if (!/;\s*rel\s*=\s*"?ice-server"?/i.test(part)) continue
    const userMatch = /;\s*username\s*=\s*"([^"]*)"/i.exec(part)
    const credMatch = /;\s*credential\s*=\s*"([^"]*)"/i.exec(part)
    out.push({
      urls: uriMatch[1],
      ...(userMatch ? { username: userMatch[1] } : {}),
      ...(credMatch ? { credential: credMatch[1] } : {})
    })
    if (out.length >= 8) break
  }
  return out
}

/** Resolves a stream's WHEP HTTP(S) signaling URL (maps webrtc:// -> http://, webrtcs:// -> https://). */
export function resolveWhepUrl(address: string): string {
  const trimmed = address.trim()
  if (/^webrtc:\/\//i.test(trimmed)) return 'http://' + trimmed.slice('webrtc://'.length)
  if (/^webrtcs:\/\//i.test(trimmed)) return 'https://' + trimmed.slice('webrtcs://'.length)
  return trimmed
}

function buildAuthHeaders(stream: Stream): Record<string, string> {
  const headers: Record<string, string> = { ...(stream.headers ?? {}) }
  if (stream.username || stream.password) {
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'authorization')) {
      headers.Authorization = 'Basic ' + Buffer.from(`${stream.username}:${stream.password}`, 'utf8').toString('base64')
    }
  }
  return headers
}

const MAX_SDP_BYTES = 256 * 1024

async function readBoundedText(response: Response, limit = MAX_SDP_BYTES): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > limit) {
      await reader.cancel().catch(() => {})
      throw new SafeError('WebRTC signaling answer was too large.')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export class WebRtcSessionHub {
  private readonly sessions = new Map<string, ActiveWebRtcSession>()
  private readonly ownerGen = new Map<number, number>()
  private readonly cameraGen = new Map<string, number>()
  private globalGen = 0

  get count(): number { return this.sessions.size }

  private currentOwnerGen(owner: number): number { return this.ownerGen.get(owner) ?? 0 }
  private currentCameraGen(cameraKey: string): number { return cameraKey ? (this.cameraGen.get(cameraKey) ?? 0) : 0 }

  private deleteResource(resourceUrl: string, headers: Record<string, string>, etag?: string | null): void {
    void fetch(resourceUrl, {
      method: 'DELETE',
      headers: { ...headers, ...(etag ? { 'If-Match': etag } : {}) },
      redirect: 'manual',
      signal: AbortSignal.timeout(5000)
    }).catch(() => {})
  }

  async offer(
    stream: Stream,
    sdpOffer: string,
    owner: number,
    customOffer?: (sdp: string) => Promise<string>,
    cameraKey = ''
  ): Promise<WebRtcOfferResult> {
    const cleanSdp = sdpOffer.trim()
    if (!cleanSdp.includes('v=0')) throw new SafeError('Invalid WebRTC SDP offer.')

    const sessionId = randomUUID()
    const gGen = this.globalGen
    const oGen = this.currentOwnerGen(owner)
    const cGen = this.currentCameraGen(cameraKey)
    const sessionInvalidated = (): boolean =>
      gGen !== this.globalGen || oGen !== this.currentOwnerGen(owner) || (cameraKey !== '' && cGen !== this.currentCameraGen(cameraKey))

    if (customOffer) {
      const sdpAnswer = (await customOffer(cleanSdp)).trim()
      if (!sdpAnswer.includes('v=0')) throw new SafeError('Camera plugin returned an invalid WebRTC answer.')
      if (sessionInvalidated()) throw new SafeError('WebRTC session closed.')
      this.sessions.set(sessionId, { id: sessionId, owner, cameraKey, resourceUrl: null, etag: null, headers: {} })
      return { sessionId, sdpAnswer }
    }

    const targetUrl = resolveWhepUrl(stream.address)
    let parsed: URL
    try {
      parsed = new URL(targetUrl)
    } catch {
      throw new SafeError('Invalid WebRTC signaling address.')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new SafeError('WebRTC signaling URL must use http://, https://, or webrtc://.')
    }

    // Move embedded URL credentials into Authorization header (WHATWG fetch forbids userinfo in URLs).
    let effectiveStream = stream
    if (parsed.username || parsed.password) {
      if (!stream.username && !stream.password) {
        let user = parsed.username
        let pass = parsed.password
        try { user = decodeURIComponent(user) } catch { /* keep raw */ }
        try { pass = decodeURIComponent(pass) } catch { /* keep raw */ }
        effectiveStream = {
          ...stream,
          username: user,
          password: pass
        }
      }
      parsed.username = ''
      parsed.password = ''
    }

    const authHeaders = buildAuthHeaders(effectiveStream)
    let currentUrl = parsed
    let response!: Response
    let answerText = ''
    try {
      // RFC 9725 WHEP: follow up to 3 same-origin 307/308 temporary/permanent redirects preserving POST + SDP body.
      for (let hop = 0; hop <= 3; hop++) {
        response = await fetch(currentUrl.toString(), {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/sdp',
            Accept: 'application/sdp'
          },
          body: cleanSdp,
          redirect: 'manual',
          signal: AbortSignal.timeout(12000)
        })
        if ((response.status === 307 || response.status === 308) && hop < 3) {
          const loc = response.headers.get('location')
          await response.body?.cancel().catch(() => {})
          if (!loc) break
          const next = new URL(loc, currentUrl)
          if (next.origin !== parsed.origin) throw new SafeError('WebRTC signaling redirected to a different host.')
          currentUrl = next
          continue
        }
        break
      }
      answerText = (await readBoundedText(response)).trim()
    } catch (e) {
      if (e instanceof SafeError) throw e
      throw new SafeError('Could not reach WebRTC signaling server.')
    }

    if (response.status === 401 || response.status === 403) {
      throw new SafeError('WebRTC stream authentication failed.')
    }
    if (!response.ok) {
      throw new SafeError(`WebRTC signaling failed (HTTP ${response.status}).`)
    }
    if (!answerText.includes('v=0')) {
      throw new SafeError('WebRTC endpoint did not return a valid SDP answer.')
    }

    let resourceUrl: string | null = null
    const loc = response.headers.get('location')
    if (loc) {
      try {
        const resolved = new URL(loc, currentUrl)
        if (resolved.origin === parsed.origin) resourceUrl = resolved.toString()
      } catch { /* ignore malformed Location */ }
    }
    const etag = response.headers.get('etag')?.trim() || null
    const iceServers = parseWhepIceLinks(response.headers.get('link'))

    if (sessionInvalidated()) {
      if (resourceUrl) this.deleteResource(resourceUrl, authHeaders, etag)
      throw new SafeError('WebRTC session closed.')
    }

    this.sessions.set(sessionId, { id: sessionId, owner, cameraKey, resourceUrl, etag, headers: authHeaders })
    return { sessionId, sdpAnswer: answerText, ...(iceServers.length ? { iceServers } : {}) }
  }

  close(sessionId: string): void {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    this.sessions.delete(sessionId)
    if (entry.resourceUrl) this.deleteResource(entry.resourceUrl, entry.headers, entry.etag)
  }

  closeCamera(cameraKey: string): void {
    if (!cameraKey) return
    this.cameraGen.set(cameraKey, this.currentCameraGen(cameraKey) + 1)
    for (const [id, entry] of [...this.sessions]) {
      if (entry.cameraKey === cameraKey) this.close(id)
    }
  }

  closeOwner(owner: number): void {
    this.ownerGen.set(owner, this.currentOwnerGen(owner) + 1)
    for (const [id, entry] of [...this.sessions]) {
      if (entry.owner === owner) this.close(id)
    }
  }

  closeAll(): void {
    this.globalGen++
    for (const id of [...this.sessions.keys()]) this.close(id)
  }
}
