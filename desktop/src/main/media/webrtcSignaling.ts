// Main-process WebRTC (WHEP & plugin SDP) signaling proxy.
// Renderer creates the RTCPeerConnection and sends only (cameraKey, sdpOffer) over IPC;
// credentials, Authorization headers, and WHEP endpoint URLs stay strictly in main.
import { randomUUID } from 'node:crypto'
import { SafeError } from '../core/errors'
import type { Stream } from '../core/provider'

interface ActiveWebRtcSession {
  id: string
  owner: number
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

  get count(): number { return this.sessions.size }

  async offer(
    stream: Stream,
    sdpOffer: string,
    owner: number,
    customOffer?: (sdp: string) => Promise<string>
  ): Promise<WebRtcOfferResult> {
    const cleanSdp = sdpOffer.trim()
    if (!cleanSdp.includes('v=0')) throw new SafeError('Invalid WebRTC SDP offer.')

    const sessionId = randomUUID()

    if (customOffer) {
      const sdpAnswer = (await customOffer(cleanSdp)).trim()
      if (!sdpAnswer.includes('v=0')) throw new SafeError('Camera plugin returned an invalid WebRTC answer.')
      this.sessions.set(sessionId, { id: sessionId, owner, resourceUrl: null, headers: {} })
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

    const authHeaders = buildAuthHeaders(stream)
    const response = await fetch(parsed.toString(), {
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

    this.sessions.set(sessionId, { id: sessionId, owner, resourceUrl, headers: authHeaders })
    return { sessionId, sdpAnswer: answerText }
  }

  close(sessionId: string): void {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    this.sessions.delete(sessionId)
    if (entry.resourceUrl) {
      void fetch(entry.resourceUrl, {
        method: 'DELETE',
        headers: entry.headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(5000)
      }).catch(() => {})
    }
  }

  closeOwner(owner: number): void {
    for (const [id, entry] of [...this.sessions]) {
      if (entry.owner === owner) this.close(id)
    }
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
  }
}
