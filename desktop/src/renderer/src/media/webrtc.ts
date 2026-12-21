// Renderer WebRTC player (WHEP / plugin SDP via main-process IPC proxy).
// Keeps signaling URLs and credentials strictly in main while using Chromium's native WebRTC stack.
import { api } from '../api'

export interface WebRtcCallbacks {
  ready?: () => void
  failed: (reason: string) => void
  ended: () => void
}

export class WebRtcPlayer {
  private pc: RTCPeerConnection | null = null
  private sessionId: string | null = null
  private stopped = false
  private audioTrack = false

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly cameraKey: string,
    private readonly hd: boolean,
    private readonly wantAudio: boolean,
    private readonly cb: WebRtcCallbacks
  ) {}

  hasAudio(): boolean { return this.audioTrack }

  async start(): Promise<void> {
    if (this.stopped) return
    try {
      const pc = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
      })
      this.pc = pc
      const remoteStream = new MediaStream()
      this.video.srcObject = remoteStream
      this.video.muted = !this.wantAudio

      pc.addTransceiver('video', { direction: 'recvonly' })
      if (this.wantAudio) pc.addTransceiver('audio', { direction: 'recvonly' })

      pc.ontrack = event => {
        if (this.stopped) return
        if (event.track.kind === 'audio') this.audioTrack = true
        remoteStream.addTrack(event.track)
        void this.video.play().catch(() => {})
      }

      pc.onconnectionstatechange = () => {
        if (this.stopped) return
        if (pc.connectionState === 'connected') this.cb.ready?.()
        else if (pc.connectionState === 'failed') this.cb.failed('WebRTC peer connection failed')
        else if (pc.connectionState === 'disconnected' || pc.connectionState === 'closed') this.cb.ended()
      }

      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)

      // Wait briefly for ICE candidates to gather so non-trickle WHEP servers (go2rtc/MediaMTX) connect immediately.
      await new Promise<void>(resolve => {
        if (pc.iceGatheringState === 'complete') { resolve(); return }
        const timer = window.setTimeout(() => { pc.onicegatheringstatechange = null; resolve() }, 1500)
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') {
            window.clearTimeout(timer)
            pc.onicegatheringstatechange = null
            resolve()
          }
        }
      })

      if (this.stopped || !pc.localDescription?.sdp) return
      const answer = await api.webrtcOffer(this.cameraKey, this.hd, pc.localDescription.sdp)
      if (this.stopped) {
        void api.webrtcClose(answer.sessionId)
        return
      }
      this.sessionId = answer.sessionId
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdpAnswer })
      void this.video.play().catch(() => {})
    } catch (e) {
      if (!this.stopped) {
        this.cb.failed(e instanceof Error && e.message ? e.message : 'WebRTC connection failed')
      }
    }
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    const sid = this.sessionId
    this.sessionId = null
    if (sid) void api.webrtcClose(sid).catch(() => {})
    if (this.pc) {
      try {
        this.pc.ontrack = null
        this.pc.onconnectionstatechange = null
        this.pc.onicegatheringstatechange = null
        this.pc.close()
      } catch { /* ignore */ }
      this.pc = null
    }
    if (this.video.srcObject) {
      try {
        for (const t of (this.video.srcObject as MediaStream).getTracks()) t.stop()
      } catch { /* ignore */ }
      this.video.srcObject = null
    }
  }
}
