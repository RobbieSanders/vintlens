import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { CameraView } from '../../../shared/types'
import { MsePlayer } from './mse'
import { RawPlayer } from './rawPlayer'
import { WebRtcPlayer } from './webrtc'

export interface LiveVideoProps {
  camera: CameraView
  hd: boolean
  audio: boolean
  mode: 'grid' | 'single'
  transcode: boolean
  paused?: boolean
  delayMs?: number
  onLabel: (text: string, visible: boolean) => void
  onTiming?: (message: string) => void
  /** source: how the main process served the stream (warm connection or new-connection timings). */
  /** This camera's HD failed in the normal player and TV-style: HD is hidden from now on. */
  onHdUnavailable?: (camera: CameraView) => void
  onFirstFrame?: (detail: { hd: boolean; attempt: number; confirmed: boolean; attemptMs: number; source: string }) => void
}

// Last displayed picture per camera, shown instantly while live video starts. Memory only;
// cleared whenever camera access ends (lock, sleep, sign-out, window hidden).
const stills = new Map<string, string>()
export function clearStills(): void { stills.clear() }
export function getStill(key: string): string | undefined { return stills.get(key) }
function rememberStill(key: string, source: HTMLVideoElement | HTMLCanvasElement): void {
  const width = source instanceof HTMLVideoElement ? source.videoWidth : source.width
  const height = source instanceof HTMLVideoElement ? source.videoHeight : source.height
  if (!width || (source instanceof HTMLVideoElement && source.readyState < 2)) return
  try {
    const scale = Math.min(1, 960 / width)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale)
    canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height)
    stills.set(key, canvas.toDataURL('image/jpeg', 0.75))
    if (stills.size > 24) stills.delete(stills.keys().next().value!)
  } catch { /* frame unavailable */ }
}

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number
  cancelVideoFrameCallback?: (id: number) => void
}

/** Calls `callback` when the element presents its next video frame (falls back to `playing`). */
function onNextFrame(element: HTMLVideoElement, callback: () => void): () => void {
  const v = element as FrameVideo
  if (v.requestVideoFrameCallback) {
    let active = true
    const id = v.requestVideoFrameCallback(() => { if (active) callback() })
    return () => { active = false; v.cancelVideoFrameCallback?.(id) }
  }
  const handler = (): void => callback()
  element.addEventListener('playing', handler, { once: true })
  return () => element.removeEventListener('playing', handler)
}

/**
 * Live camera tile/page player with the TV app's bounded reconnect behaviour.
 * The quality never changes on its own: HD stays HD across retries. The camera's last
 * picture (kept in memory only, cleared on lock) is shown until the first live frame.
 */
export function LiveVideo(props: LiveVideoProps): React.JSX.Element {
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const latest = useRef(props)
  latest.current = props
  const [activeMedia, setActiveMedia] = useState<'video' | 'canvas'>('video')
  const [stillSrc, setStillSrc] = useState<string | undefined>(() => stills.get(props.camera.key))
  const [showStill, setShowStill] = useState<boolean>(() => stills.has(props.camera.key))
  // Keep the open stream alive across mute/unmute toggles: only reconnect when enabling audio on a video-only stream.
  const [audioStreamOn, setAudioStreamOn] = useState<boolean>(props.audio)
  const activePlayerRef = useRef<MsePlayer | RawPlayer | WebRtcPlayer | null>(null)
  const firstFrameShownRef = useRef(false)

  useEffect(() => {
    setAudioStreamOn(props.audio)
  }, [props.camera.key, props.hd, props.mode, props.transcode]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (props.audio && !audioStreamOn) {
      setAudioStreamOn(true)
      return
    }
    const el = video.current
    if (el) {
      el.muted = !props.audio
      el.volume = props.audio ? 1 : 0
    }
    if (props.mode === 'single' && firstFrameShownRef.current) {
      const p = activePlayerRef.current
      if (p instanceof WebRtcPlayer) {
        latest.current.onLabel('Live · WebRTC' + (props.audio ? (p.hasAudio() ? ' · Audio on' : ' · Audio requested') : ' · Muted'), true)
      } else if (p instanceof MsePlayer) {
        latest.current.onLabel('Live' + (props.audio ? (p.hasAudio() ? ' · Audio on' : ' · Audio requested') : ' · Muted'), true)
      } else if (p instanceof RawPlayer) {
        latest.current.onLabel(`Live · Compatibility playback${props.audio ? ' (no audio for this camera)' : ''}`, true)
      }
    }
  }, [props.audio, props.mode, audioStreamOn])

  useEffect(() => {
    const cached = stills.get(props.camera.key)
    setStillSrc(cached)
    setShowStill(!!cached)
    firstFrameShownRef.current = false
    if (props.paused) return
    const element = video.current!
    const single = props.mode === 'single'
    const quality = props.hd ? 'HD' : 'SD'
    let disposed = false
    let player: MsePlayer | RawPlayer | WebRtcPlayer | null = null
    let streamId: string | null = null
    let mainShown = false
    // TV-style playback is tried once per opening; a failed switch never loops.
    let switched = false, decodedTried = false
    let timers: number[] = []
    let cancelFrame: (() => void) | null = null
    const later = (fn: () => void, ms: number): void => { timers.push(window.setTimeout(fn, ms)) }
    const clearTimers = (): void => { timers.forEach(t => window.clearTimeout(t)); timers = [] }
    const hideStill = (): void => { if (!disposed) setShowStill(false) }

    const teardown = (): void => {
      clearTimers()
      cancelFrame?.(); cancelFrame = null
      // WebRtcPlayer.stop() closes the peer connection and its signaling session in main.
      player?.stop(); player = null; activePlayerRef.current = null; firstFrameShownRef.current = false
      if (streamId && !streamId.startsWith('webrtc:')) void api.closeStream(streamId).catch(() => {})
      streamId = null
    }
    // Per-attempt record for diagnostics and safe reports (camera page: the whole sequence).
    const log: string[] = []
    const record = (line: string): void => {
      if (disposed) return
      log.push(line)
      if (single) void api.putDiagnostic('liveTiming', log.slice(-6).join('\n')).catch(() => {})
      else latest.current.onTiming?.(line)
    }
    // Records why a connection ended (sanitized FFmpeg error).
    const noteError = (id: string, attempt: number): void => {
      void api.streamError(id).then(error => { if (!disposed && error) record(`Attempt ${attempt + 1} (${quality}) ended: ${error}`) }, () => {})
    }

    const reconnect = (attempt: number): void => {
      if (disposed) return
      teardown()
      const p = latest.current
      if (attempt >= (single ? 3 : 2)) {
        record(single ? `Live video unavailable after ${attempt + 1} attempts (${quality})` : `Unavailable after ${attempt + 1} attempts`)
        // HD that fails in the normal player and TV-style does not work on this camera: hide it.
        if (p.hd && decodedTried) void api.streamHdUnavailable(p.camera.key).then(view => { if (view && !disposed) latest.current.onHdUnavailable?.(view) }, () => {})
        p.onLabel(single ? (p.hd && p.camera.qualities.includes('SD') ? 'HD video unavailable right now · Press HD to switch to SD, or More › Reconnect' : 'Video unavailable · More › Reconnect') : 'Unavailable · Open camera to retry', true)
        return
      }
      p.onLabel(single ? `Reconnecting video · ${quality}…` : `Reconnecting (${attempt + 2}/3)…`, true)
      if (!single) p.onTiming?.(`Retry ${attempt + 2}`)
      later(() => { if (!disposed) void start(attempt + 1) }, single ? 350 : 500)
    }

    /** Moves this camera stream to compatibility decoding (remembered). */
    const switchToDecoding = (attempt: number, reason: string): void => {
      if (switched) { record(`; compatibility playback was already tried`); reconnect(attempt); return }
      switched = true
      void api.streamNeedsConversion(props.camera.key, props.hd).catch(() => {})
      record(`${reason}; switching this camera's ${quality} stream to compatibility decoding`)
      latest.current.onLabel(`Switching ${quality} to compatibility playback…`, true)
      teardown()
      later(() => { if (!disposed) void start(attempt) }, 250)
    }

    // Compatibility playback: FFmpeg decodes the stream and pictures are drawn on a canvas.
    const startDecoded = (url: string, id: string, attempt: number, attemptStarted: number): void => {
      const canvasEl = canvas.current!
      decodedTried = true
      setActiveMedia('canvas')
      let frames = false, lastFrame = performance.now()
      // Smoothness over the first 3 s of pictures (same rule as the background HD check); a freeze
      // over 1 s decides at once.
      let firstShown = 0, shown = 0, maxGap = 0, judged = false
      const judge = (now: number): void => {
        if (judged || !props.hd || !firstShown) return
        const frozen = maxGap > 1000
        if (!frozen && now - firstShown < 3000) return
        judged = true
        const fps = shown / Math.max(1, (now - firstShown) / 1000)
        if (!frozen && fps >= 8 && maxGap <= 750) return
        record(`HD too choppy in compatibility playback (${fps.toFixed(1)} pictures/s, longest pause ${Math.round(maxGap)} ms); HD hidden for this camera`)
        void api.streamHdUnavailable(props.camera.key).then(view => { if (view && !disposed) latest.current.onHdUnavailable?.(view) }, () => {})
      }
      const raw = new RawPlayer(canvasEl, url, {
        failed: () => { noteError(id, attempt); reconnect(attempt) },
        ended: () => { noteError(id, attempt); reconnect(attempt) },
        ready: () => { if (!frames) latest.current.onLabel('Waiting for video…', true) },
        frame: () => {
          const now = performance.now()
          if (firstShown) { shown++; maxGap = Math.max(maxGap, now - lastFrame) } else firstShown = now
          lastFrame = now
          judge(now)
          if (frames) return
          frames = true
          mainShown = true
          firstFrameShownRef.current = true
          hideStill()
          if (single) latest.current.onLabel(`Live · Compatibility playback${latest.current.audio ? ' (no audio for this camera)' : ''}`, true)
          else latest.current.onLabel('', false)
          const attemptMs = Math.round(lastFrame - attemptStarted)
          void api.streamTiming(id).then(s => s, () => '').then(source => {
            if (!disposed) latest.current.onFirstFrame?.({ hd: props.hd, attempt, confirmed: true, attemptMs, source: `Compatibility decoding${source ? ` · ${source}` : ''}` })
          })
        }
      })
      player = raw
      activePlayerRef.current = raw
      raw.start()
      const monitor = (): void => {
        if (disposed || player !== raw) return
        const now = performance.now()
        // A long freeze also counts against smoothness.
        if (frames) { maxGap = Math.max(maxGap, now - lastFrame); judge(now) }
        if (now - lastFrame > (frames ? 12000 : 15000)) {
          if (!frames) record(`Attempt ${attempt + 1} (${quality}, compatibility): no picture after ${Math.round((now - attemptStarted) / 1000)} s · ${raw.info()}`)
          reconnect(attempt)
          return
        }
        later(monitor, 1000)
      }
      later(monitor, 1000)
    }

    // WebRTC (WHEP / plugin signaling proxied through main): Chromium's native jitter buffer.
    const startWebRtc = (attempt: number, attemptStarted: number): void => {
      setActiveMedia('video')
      let frames = false, previous = -1, lastFrame = performance.now()
      const fail = (reason: string): void => {
        if (disposed || player !== rtc) return
        record(`Attempt ${attempt + 1} (${quality}, WebRTC) ended: ${reason}`)
        reconnect(attempt)
      }
      const rtc = new WebRtcPlayer(element, props.camera.key, props.hd, audioStreamOn, {
        ready: () => { if (!frames && !disposed) latest.current.onLabel('Waiting for video…', true) },
        onAudioTrack: () => { if (!disposed && player === rtc && frames && single && latest.current.audio) latest.current.onLabel('Live · WebRTC · Audio on', true) },
        failed: fail,
        ended: () => fail('connection closed')
      })
      player = rtc
      activePlayerRef.current = rtc
      element.muted = !latest.current.audio
      element.volume = latest.current.audio ? 1 : 0
      void rtc.start()
      cancelFrame = onNextFrame(element, () => {
        if (disposed || player !== rtc || frames) return
        frames = true
        lastFrame = performance.now()
        mainShown = true
        firstFrameShownRef.current = true
        hideStill()
        if (single) latest.current.onLabel('Live · WebRTC' + (latest.current.audio ? (rtc.hasAudio() ? ' · Audio on' : ' · Audio requested') : ' · Muted'), true)
        else latest.current.onLabel('', false)
        const attemptMs = Math.round(performance.now() - attemptStarted)
        latest.current.onFirstFrame?.({ hd: props.hd, attempt, confirmed: true, attemptMs, source: 'WebRTC' })
      })
      // Startup + post-first-frame stall watchdog for WebRTC streams.
      const monitorRtc = (): void => {
        if (disposed || player !== rtc) return
        const now = performance.now()
        let count = -1
        try { count = element.getVideoPlaybackQuality().totalVideoFrames } catch { count = -1 }
        if (count > 0 && count !== previous) lastFrame = now
        previous = count
        if (!frames && now - attemptStarted > 15000) {
          record(`Attempt ${attempt + 1} (${quality}, WebRTC): no picture after ${Math.round((now - attemptStarted) / 1000)} s`)
          reconnect(attempt)
          return
        }
        if (frames && count >= 0 && now - lastFrame > (single ? 12000 : 15000)) {
          record(`Attempt ${attempt + 1} (${quality}, WebRTC): video stalled`)
          reconnect(attempt)
          return
        }
        later(monitorRtc, frames ? 2000 : 1000)
      }
      later(monitorRtc, 1000)
    }

    const start = async (attempt: number, transcode = latest.current.transcode): Promise<void> => {
      if (disposed) return
      const attemptStarted = performance.now()
      const hd = props.hd
      if (!single) latest.current.onTiming?.(`Connecting · Attempt ${attempt + 1}`)
      let handle
      try {
        handle = await api.openStream({ cameraKey: props.camera.key, hd, audio: audioStreamOn, transcode, lowLatency: attempt === 0, deepProbe: attempt >= 2, purpose: props.mode })
      } catch (e) {
        if (disposed) return
        const text = e instanceof Error ? e.message : ''
        if (text.includes('PIN authorization')) return
        if (text === 'Unavailable') { latest.current.onLabel(single ? `${props.camera.name} · Unavailable` : 'Unavailable', true); latest.current.onTiming?.('No compatible stream'); return }
        reconnect(attempt)
        return
      }
      if (disposed) { void api.closeStream(handle.id).catch(() => {}); return }
      // The main process converts streams it remembers as not directly playable.
      if (handle.converted) transcode = true
      const id = handle.id
      streamId = id
      if (handle.transport === 'webrtc') { startWebRtc(attempt, attemptStarted); return }
      if (handle.decoded) { startDecoded(handle.url, id, attempt, attemptStarted); return }
      setActiveMedia('video')
      let frames = false, output = false, outputAt = 0, previous = -1, lastFrame = performance.now()
      const liveLabel = (): void => {
        if (single) latest.current.onLabel('Live' + (latest.current.audio ? (mse.hasAudio() ? ' · Audio on' : ' · Audio requested') : ' · Muted'), true)
        else latest.current.onLabel('', false)
      }
      const firstFrame = (confirmed: boolean): void => {
        if (frames) return
        frames = true
        lastFrame = performance.now()
        const attemptMs = Math.round(lastFrame - attemptStarted)
        mainShown = true
        firstFrameShownRef.current = true
        hideStill()
        liveLabel()
        void api.streamTiming(id).then(source => source, () => '').then(source => {
          if (!disposed) latest.current.onFirstFrame?.({ hd, attempt, confirmed, attemptMs, source })
        })
      }
      const mse = new MsePlayer(element, handle.url, {
        unsupported: () => {
          if (disposed) return
          // Only this camera stream changes (remembered); other cameras keep direct playback.
          switchToDecoding(attempt, `Format not supported by this computer's player (${mse.codecs.join(',') || 'unknown'})`)
        },
        failed: () => { noteError(id, attempt); reconnect(attempt) },
        ended: () => { noteError(id, attempt); reconnect(attempt) },
        ready: () => {
          output = true
          outputAt = performance.now()
          if (!frames) latest.current.onLabel('Waiting for video…', true)
        }
        // Converted video arrives in bursts; a tight live-latency limit would keep skipping ahead.
      }, transcode ? 3 : single ? 1.2 : 2)
      player = mse
      activePlayerRef.current = mse
      element.muted = !latest.current.audio
      element.volume = latest.current.audio ? 1 : 0
      mse.start()
      // The overlay clears on the first presented frame, not on the next poll.
      cancelFrame = onNextFrame(element, () => { if (!disposed && player === mse) firstFrame(true) })
      if (audioStreamOn && single) later(() => {
        if (disposed || player !== mse || !frames || !latest.current.audio) return
        latest.current.onLabel(mse.hasAudio() ? 'Live · Audio on' : 'Live · No audio track reported by camera', true)
      }, 2500)
      // Stall detection: frames must keep advancing.
      const monitor = (): void => {
        if (disposed || player !== mse) return
        const now = performance.now(), count = mse.frames()
        if (count > 0 && count !== previous) {
          lastFrame = now
          if (!frames) firstFrame(true)
        }
        previous = count
        if (count < 0 && output) {
          latest.current.onLabel(single ? 'Video connected' : '', !!single)
          firstFrame(false)
          return
        }
        // HD takes longer to deliver its first keyframe than SD on most cameras.
        // HD may need up to 10 s of stream analysis when the camera's keyframes are far apart.
        const firstLimit = hd ? 15000 : attempt === 0 ? (single ? 7000 : 8000) : 12000
        const limit = frames ? (single ? 12000 : 15000) : firstLimit
        // Video format accepted but nothing shown 5 s later: the picture cannot be decoded here.
        const undecodable = !frames && output && !transcode && now - outputAt > 5000 && mse.receivedBytes() > 256 * 1024
        if (now - lastFrame > limit || undecodable) {
          if (!frames) {
            const state = mse.info()
            void api.streamTiming(id).then(s => s, () => '').then(server => {
              if (!disposed) record(`Attempt ${attempt + 1} (${quality}${transcode ? ', converted' : ''}): no picture after ${Math.round((now - attemptStarted) / 1000)} s · ${state}${server ? ` · ${server}` : ''}`)
            })
            // The stream arrives but this computer's player cannot show it (e.g. no keyframes):
            // decode it the way the TV does, for this camera stream only.
            if (output && !transcode) { switchToDecoding(attempt, 'Video arrives but the player shows no picture'); return }
          }
          reconnect(attempt)
          return
        }
        later(monitor, frames ? 2000 : 500)
      }
      later(monitor, 500)
    }

    latest.current.onLabel('Connecting…', true)
    const initial = window.setTimeout(() => { void start(0) }, props.delayMs ?? 0)
    return () => {
      disposed = true
      window.clearTimeout(initial)
      // The last picture is shown instantly the next time this camera opens.
      if (mainShown) rememberStill(props.camera.key, player instanceof RawPlayer && canvas.current ? canvas.current : element)
      teardown()
    }
    // A new connection is made whenever the camera, quality, audio-track upgrade, transcode, or paused state changes.
    // Muting/unmuting an already-audio-capable stream toggles video.muted directly with zero reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.camera.key, props.hd, audioStreamOn, props.mode, props.paused, props.transcode])

  return <>
    <video ref={video} className="live-video" autoPlay playsInline muted={!props.audio} disablePictureInPicture style={{ display: activeMedia === 'video' ? undefined : 'none' }} />
    <canvas ref={canvas} className="live-video live-canvas" style={{ display: activeMedia === 'canvas' ? 'block' : 'none' }} />
    <img className="live-video live-still" alt="" src={stillSrc} style={{ display: showStill && stillSrc ? 'block' : 'none' }} />
  </>
}
