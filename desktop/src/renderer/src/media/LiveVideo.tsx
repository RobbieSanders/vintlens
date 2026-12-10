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
  onNeedTranscode: () => void
  onTiming?: (message: string) => void
  /** source: how the main process served the stream (warm connection or new-connection timings). */
  onFirstFrame?: (detail: { hd: boolean; attempt: number; confirmed: boolean; attemptMs: number; source: string }) => void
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
 * The quality never changes on its own: HD stays HD across retries. When HD is requested
 * and the camera's SD stream is already connected, SD is shown until HD's first frame.
 */
export function LiveVideo(props: LiveVideoProps): React.JSX.Element {
  const video = useRef<HTMLVideoElement>(null)
  const preview = useRef<HTMLVideoElement>(null)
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

    // ---- SD stand-in while HD connects (only when SD is already connected) ----
    let previewPlayer: MsePlayer | null = null
    let previewId: string | null = null
    let cancelPreviewFrame: (() => void) | null = null
    const stopPreview = (): void => {
      cancelPreviewFrame?.(); cancelPreviewFrame = null
      previewPlayer?.stop(); previewPlayer = null
      if (previewId) void api.closeStream(previewId)
      previewId = null
      if (preview.current) preview.current.style.visibility = 'hidden'
    }
    const startPreview = async (): Promise<void> => {
      const p = latest.current, target = preview.current
      if (!single || !p.hd || !p.camera.qualities.includes('SD') || !target) return
      try {
        if (!(await api.streamIsOpen(p.camera.key, false, p.transcode)) || disposed || mainShown) return
        const handle = await api.openStream({ cameraKey: p.camera.key, hd: false, audio: false, transcode: p.transcode, lowLatency: true, purpose: 'single' })
        if (disposed || mainShown) { void api.closeStream(handle.id); return }
        previewId = handle.id
        target.muted = true
        const mse = new MsePlayer(target, handle.url, { unsupported: stopPreview, failed: stopPreview, ended: stopPreview, ready: () => {} }, 1.2)
        previewPlayer = mse
        mse.start()
        cancelPreviewFrame = onNextFrame(target, () => {
          if (disposed || mainShown || previewPlayer !== mse) return
          target.style.visibility = 'visible'
          latest.current.onLabel('Showing SD while HD connects…', true)
        })
      } catch { stopPreview() }
    }

    const teardown = (): void => {
      clearTimers()
      cancelFrame?.(); cancelFrame = null
      player?.stop(); player = null
      if (streamId) void api.closeStream(streamId)
      streamId = null
    }
    // Records why a connection ended (sanitized FFmpeg error) for diagnostics and safe reports.
    const noteError = (id: string, attempt: number): void => {
      void api.streamError(id).then(error => {
        if (!error) return
        const text = `Attempt ${attempt + 1} (${quality}) ended: ${error}`
        if (single) void api.putDiagnostic('liveTiming', text)
        else latest.current.onTiming?.(text)
      }, () => {})
    }

    const reconnect = (attempt: number): void => {
      if (disposed) return
      teardown()
      const p = latest.current
      if (attempt >= (single ? 3 : 2)) {
        stopPreview()
        if (single) void api.putDiagnostic('liveTiming', `Live video unavailable after ${attempt + 1} attempts (${quality})`)
        else p.onTiming?.(`Unavailable after ${attempt + 1} attempts`)
        p.onLabel(single ? (p.hd && p.camera.qualities.includes('SD') ? 'HD video unavailable right now · Press HD to switch to SD, or More › Reconnect' : 'Video unavailable · More › Reconnect') : 'Unavailable · Open camera to retry', true)
        return
      }
      if (!previewPlayer) p.onLabel(single ? `Reconnecting video · ${quality}…` : `Reconnecting (${attempt + 2}/3)…`, true)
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
        handle = await api.openStream({ cameraKey: props.camera.key, hd, audio: props.audio, transcode, lowLatency: attempt === 0, purpose: props.mode })
      } catch (e) {
        if (disposed) return
        const text = e instanceof Error ? e.message : ''
        if (text.includes('PIN authorization')) return
        if (text === 'Unavailable') { stopPreview(); latest.current.onLabel(single ? `${props.camera.name} · Unavailable` : 'Unavailable', true); latest.current.onTiming?.('No compatible stream'); return }
        reconnect(attempt)
        return
      }
      if (disposed) { void api.closeStream(handle.id); return }
      const id = handle.id
      streamId = id
      let frames = false, output = false, previous = -1, lastFrame = performance.now()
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
        stopPreview()
        liveLabel()
        void api.streamTiming(id).then(source => source, () => '').then(source => {
          if (!disposed) latest.current.onFirstFrame?.({ hd, attempt, confirmed, attemptMs, source })
        })
      }
      const mse = new MsePlayer(element, handle.url, {
        unsupported: () => {
          if (disposed) return
          teardown()
          if (!transcode) { latest.current.onNeedTranscode(); latest.current.onLabel('Switching to video compatibility mode…', true); later(() => start(attempt, true), 200) }
          else { stopPreview(); latest.current.onLabel(single ? 'Video format not supported on this computer' : 'Unsupported video', true) }
        },
        failed: () => { noteError(id, attempt); reconnect(attempt) },
        ended: () => { noteError(id, attempt); reconnect(attempt) },
        ready: () => {
          output = true
          if (!frames && !previewPlayer) latest.current.onLabel('Waiting for video…', true)
        }
      }, single ? 1.2 : 2)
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
        const firstLimit = attempt === 0 ? (hd ? 10000 : single ? 7000 : 8000) : 12000
        const limit = frames ? (single ? 12000 : 15000) : firstLimit
        if (now - lastFrame > limit) { reconnect(attempt); return }
        later(monitor, frames ? 2000 : 500)
      }
      later(monitor, 500)
    }

    latest.current.onLabel('Connecting…', true)
    void startPreview()
    const initial = window.setTimeout(() => { void start(0) }, props.delayMs ?? 0)
    return () => {
      disposed = true
      window.clearTimeout(initial)
      teardown()
      stopPreview()
    }
    // A new connection is made whenever the camera, quality or audio choice changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.camera.key, props.hd, props.audio, props.mode])

  return <>
    <video ref={video} className="live-video" autoPlay playsInline muted={!props.audio} disablePictureInPicture />
    {props.mode === 'single' && props.hd &&
      <video ref={preview} className="live-video live-preview" autoPlay playsInline muted disablePictureInPicture style={{ visibility: 'hidden' }} />}
  </>
}
