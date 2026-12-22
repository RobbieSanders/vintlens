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
  headers: Record<string, string>
}

export interface WebRtcOfferResult {
  sessionId: string
  sdpAnswer: string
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

export class WebRtcSessionHub {
  private readonly sessions = new Map<string, ActiveWebRtcSession>()
  private readonly ownerGen = new Map<number, number>()
  private globalGen = 0

  get count(): number { return this.sessions.size }

  private currentOwnerGen(owner: number): number { return this.ownerGen.get(owner) ?? 0 }

  private deleteResource(resourceUrl: string, headers: Record<string, string>): void {
    void fetch(resourceUrl, {
      method: 'DELETE',
      headers,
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
    const ownerClosed = (): boolean => gGen !== this.globalGen || oGen !== this.currentOwnerGen(owner)

    if (customOffer) {
      const sdpAnswer = (await customOffer(cleanSdp)).trim()
      if (!sdpAnswer.includes('v=0')) throw new SafeError('Camera plugin returned an invalid WebRTC answer.')
      if (ownerClosed()) throw new SafeError('WebRTC session closed.')
      this.sessions.set(sessionId, { id: sessionId, owner, cameraKey, resourceUrl: null, headers: {} })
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
    let response: Response
    try {
      response = await fetch(parsed.toString(), {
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
    } catch {
      throw new SafeError('Could not reach WebRTC signaling server.')
    }

    const answerText = (await response.text()).trim()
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
        const resolved = new URL(loc, parsed)
        if (resolved.origin === parsed.origin) resourceUrl = resolved.toString()
      } catch { /* ignore malformed Location */ }
    }

    if (ownerClosed()) {
      if (resourceUrl) this.deleteResource(resourceUrl, authHeaders)
      throw new SafeError('WebRTC session closed.')
    }

    this.sessions.set(sessionId, { id: sessionId, owner, cameraKey, resourceUrl, headers: authHeaders })
    return { sessionId, sdpAnswer: answerText }
  }

  close(sessionId: string): void {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    this.sessions.delete(sessionId)
    if (entry.resourceUrl) this.deleteResource(entry.resourceUrl, entry.headers)
  }

  closeCamera(cameraKey: string): void {
    if (!cameraKey) return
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
