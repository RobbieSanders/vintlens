import { useEffect, useRef } from 'react'
import { api } from '../api'
import type { CameraView } from '../../../shared/types'
import { MsePlayer } from './mse'

export interface LiveVideoProps {
  camera: CameraView
  hd: boolean
  audio: boolean
  mode: 'grid' | 'single'
  transcode: boolean
  delayMs?: number
  onLabel: (text: string, visible: boolean) => void
  onTiming?: (message: string) => void
  /** source: how the main process served the stream (warm connection or new-connection timings). */
  onFirstFrame?: (detail: { hd: boolean; attempt: number; confirmed: boolean; attemptMs: number; source: string }) => void
}

// Last displayed picture per camera, shown instantly while live video starts. Memory only;
// cleared whenever camera access ends (lock, sleep, sign-out, window hidden).
const stills = new Map<string, string>()
export function clearStills(): void { stills.clear() }
function rememberStill(key: string, video: HTMLVideoElement): void {
  if (!video.videoWidth || video.readyState < 2) return
  try {
    const scale = Math.min(1, 960 / video.videoWidth)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale)
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
    stills.set(key, canvas.toDataURL('image/jpeg', 0.75))
    if (stills.size > 24) stills.delete(stills.keys().next().value!)
  } catch { /* frame unavailable */ }
}

type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (callback: () => void) => number }

/** Calls `callback` when the element presents its next video frame (falls back to `playing`). */
function onNextFrame(element: HTMLVideoElement, callback: () => void): () => void {
  const v = element as FrameVideo
  if (v.requestVideoFrameCallback) {
    let active = true
    v.requestVideoFrameCallback(() => { if (active) callback() })
    return () => { active = false }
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
  const still = useRef<HTMLImageElement>(null)
  const latest = useRef(props)
  latest.current = props

  useEffect(() => {
    const element = video.current!
    const single = props.mode === 'single'
    const quality = props.hd ? 'HD' : 'SD'
    let disposed = false
    let player: MsePlayer | null = null
    let streamId: string | null = null
    let mainShown = false
    let timers: number[] = []
    let cancelFrame: (() => void) | null = null
    const later = (fn: () => void, ms: number): void => { timers.push(window.setTimeout(fn, ms)) }
    const clearTimers = (): void => { timers.forEach(t => window.clearTimeout(t)); timers = [] }
    const hideStill = (): void => { if (still.current) still.current.style.display = 'none' }
    if (still.current) still.current.style.display = stills.has(props.camera.key) ? 'block' : 'none'

    const teardown = (): void => {
      clearTimers()
      cancelFrame?.(); cancelFrame = null
      player?.stop(); player = null
      if (streamId) void api.closeStream(streamId)
      streamId = null
    }
    // Per-attempt record for diagnostics and safe reports (camera page: the whole sequence).
    const log: string[] = []
    const record = (line: string): void => {
      log.push(line)
      if (single) void api.putDiagnostic('liveTiming', log.slice(-6).join('\n'))
      else latest.current.onTiming?.(line)
    }
    // Records why a connection ended (sanitized FFmpeg error).
    const noteError = (id: string, attempt: number): void => {
      void api.streamError(id).then(error => { if (error) record(`Attempt ${attempt + 1} (${quality}) ended: ${error}`) }, () => {})
    }

    const reconnect = (attempt: number): void => {
      if (disposed) return
      teardown()
      const p = latest.current
      if (attempt >= (single ? 3 : 2)) {
        record(single ? `Live video unavailable after ${attempt + 1} attempts (${quality})` : `Unavailable after ${attempt + 1} attempts`)
        p.onLabel(single ? (p.hd && p.camera.qualities.includes('SD') ? 'HD video unavailable right now · Press HD to switch to SD, or More › Reconnect' : 'Video unavailable · More › Reconnect') : 'Unavailable · Open camera to retry', true)
        return
      }
      p.onLabel(single ? `Reconnecting video · ${quality}…` : `Reconnecting (${attempt + 2}/3)…`, true)
      if (!single) p.onTiming?.(`Retry ${attempt + 2}`)
      later(() => { if (!disposed) void start(attempt + 1) }, single ? 350 : 500)
    }

    const start = async (attempt: number, transcode = latest.current.transcode): Promise<void> => {
      if (disposed) return
      const attemptStarted = performance.now()
      const hd = props.hd
      if (!single) latest.current.onTiming?.(`Connecting · Attempt ${attempt + 1}`)
      let handle
      try {
        handle = await api.openStream({ cameraKey: props.camera.key, hd, audio: props.audio, transcode, lowLatency: attempt === 0, deepProbe: attempt >= 2, purpose: props.mode })
      } catch (e) {
        if (disposed) return
        const text = e instanceof Error ? e.message : ''
        if (text.includes('PIN authorization')) return
        if (text === 'Unavailable') { latest.current.onLabel(single ? `${props.camera.name} · Unavailable` : 'Unavailable', true); latest.current.onTiming?.('No compatible stream'); return }
        reconnect(attempt)
        return
      }
      if (disposed) { void api.closeStream(handle.id); return }
      // The main process converts streams it remembers as not directly playable.
      if (handle.converted) transcode = true
      const id = handle.id
      streamId = id
      let frames = false, output = false, outputAt = 0, previous = -1, lastFrame = performance.now()
      const liveLabel = (): void => {
        if (single) latest.current.onLabel('Live' + (props.audio ? (mse.hasAudio() ? ' · Audio on' : ' · Audio requested') : ' · Muted'), true)
        else latest.current.onLabel('', false)
      }
      const firstFrame = (confirmed: boolean): void => {
        if (frames) return
        frames = true
        lastFrame = performance.now()
        const attemptMs = Math.round(lastFrame - attemptStarted)
        mainShown = true
        hideStill()
        liveLabel()
        void api.streamTiming(id).then(source => source, () => '').then(source => {
          if (!disposed) latest.current.onFirstFrame?.({ hd, attempt, confirmed, attemptMs, source })
        })
      }
      const mse = new MsePlayer(element, handle.url, {
        unsupported: () => {
          if (disposed) return
          teardown()
          // Only this camera stream is converted (remembered); other cameras keep direct playback.
          if (!transcode) {
            void api.streamNeedsConversion(props.camera.key, hd).catch(() => {})
            record(`Format not supported on this computer (${mse.codecs.join(',') || 'unknown'}); converting this camera's ${quality} stream`)
            latest.current.onLabel(`Converting ${quality} video for this computer…`, true)
            later(() => start(attempt, true), 200)
          }
          else latest.current.onLabel(single ? 'Video format not supported on this computer' : 'Unsupported video', true)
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
      element.muted = !props.audio
      element.volume = props.audio ? 1 : 0
      mse.start()
      // The overlay clears on the first presented frame, not on the next poll.
      cancelFrame = onNextFrame(element, () => { if (!disposed && player === mse) firstFrame(true) })
      if (props.audio && single) later(() => {
        if (disposed || player !== mse || !frames) return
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
            void api.streamTiming(id).then(s => s, () => '').then(server =>
              record(`Attempt ${attempt + 1} (${quality}${transcode ? ', converted' : ''}): no picture after ${Math.round((now - attemptStarted) / 1000)} s · ${state}${server ? ` · ${server}` : ''}`))
            // The stream arrives but this computer cannot show it: convert this camera's stream to
            // standard H.264 (compatibility mode for this camera only, for this session).
            if (output && !transcode) {
              void api.streamNeedsConversion(props.camera.key, hd).catch(() => {})
              record(`Converting this camera's ${quality} stream for compatibility`)
              latest.current.onLabel(`Converting ${quality} video for this computer…`, true)
              teardown()
              later(() => { if (!disposed) void start(attempt, true) }, 300)
              return
            }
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
      if (mainShown) rememberStill(props.camera.key, element)
      teardown()
    }
    // A new connection is made whenever the camera, quality or audio choice changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.camera.key, props.hd, props.audio, props.mode])

  const picture = stills.get(props.camera.key)
  return <>
    <video ref={video} className="live-video" autoPlay playsInline muted={!props.audio} disablePictureInPicture />
    <img ref={still} className="live-video live-still" alt="" src={picture} style={{ display: picture ? 'block' : 'none' }} />
  </>
}
