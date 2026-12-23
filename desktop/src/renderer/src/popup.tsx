// Alert popup window: port of the AlertService overlay and its preview state machine.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, type PopupPayload } from './api'
import { Button, Spinner } from './components/ui'
import { attachHls } from './media/hls'
import { MsePlayer } from './media/mse'
import { RawPlayer } from './media/rawPlayer'
import { display } from './state'
import { drawBoxes } from './components/boxes'
import './styles.css'

const LIVE = 'Live camera', RECORDING = 'Prefer recording (snapshot/live fallback)'

function chime(kind: string): void {
  try {
    const ctx = new AudioContext()
    const now = ctx.currentTime
    // Distinct pleasant two-note chimes per event type.
    const tones: [number, number, number][] =
      kind === 'Doorbell pressed' ? [[659.25, 0, 0.22], [523.25, 0.2, 0.34]]
      : kind === 'Person seen' || kind === 'Person lingering' ? [[880, 0, 0.12], [1108.73, 0.13, 0.18]]
      : kind === 'Vehicle seen' ? [[349.23, 0, 0.15], [440, 0.15, 0.2]]
      : kind === 'Animal seen' ? [[783.99, 0, 0.1], [987.77, 0.11, 0.14]]
      : [[880, 0, 0.18]]
    let endAt = now
    for (const [freq, delay, dur] of tones) {
      const osc = ctx.createOscillator(), gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.001, now + delay)
      gain.gain.exponentialRampToValueAtTime(0.32, now + delay + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur)
      osc.connect(gain).connect(ctx.destination)
      osc.start(now + delay)
      osc.stop(now + delay + dur + 0.02)
      endAt = Math.max(endAt, now + delay + dur + 0.05)
    }
    window.setTimeout(() => void ctx.close(), Math.ceil((endAt - now) * 1000) + 100)
  } catch { /* sound is optional */ }
}

function speakAlert(title: string, camera: string): void {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const cleanTitle = title.replace(/^Local\s+/i, '')
    const utterance = new SpeechSynthesisUtterance(`${cleanTitle} at ${camera}`)
    utterance.rate = 1.05
    utterance.volume = 0.85
    window.speechSynthesis.speak(utterance)
  } catch { /* speech is optional */ }
}

function Popup(): React.JSX.Element {
  const [payload, setPayload] = useState<PopupPayload | null>(null)
  useEffect(() => api.on('popup:payload', p => setPayload(p as PopupPayload)), [])
  if (!payload) return <div className="popup" />
  return <Alert key={`${payload.camera}:${payload.time}:${payload.kind}`} payload={payload} />
}

type View = 'none' | 'video' | 'raw' | 'image' | 'local'

function Alert({ payload }: { payload: PopupPayload }): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const liveCanvasRef = useRef<HTMLCanvasElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [shownAt] = useState(Date.now())
  const [now, setNow] = useState(Date.now())
  const [view, setView] = useState<View>(payload.local ? 'local' : 'none')
  const [loading, setLoading] = useState(payload.previewAllowed)
  const [status, setStatus] = useState(payload.previewAllowed ? 'Connecting to camera…' : '')
  const [image, setImage] = useState<string | null>(null)
  const [localStatus, setLocalStatus] = useState(payload.local?.status ?? '')
  const [localClip, setLocalClip] = useState<string | null>(payload.local?.clipUrl ?? null)
  const [replay, setReplay] = useState(false)
  const generation = useRef(0)
  const cleanup = useRef<(() => void) | null>(null)

  const stop = (): void => { generation.current++; cleanup.current?.(); cleanup.current = null }

  useLayoutEffect(() => {
    let last = 0
    const report = (): void => {
      const h = Math.ceil(root.current?.getBoundingClientRect().height ?? 120)
      if (h > 0 && h !== last) { last = h; api.popupHeight(h) }
    }
    report()
    const observer = new ResizeObserver(report)
    if (root.current) observer.observe(root.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (payload.chime) chime(payload.kind)
    if (payload.speakAlert) speakAlert(payload.title, payload.camera)
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape' && payload.interactive && Date.now() - shownAt >= 500) void api.popupAction('escape') }
    window.addEventListener('keydown', key)
    const offStop = api.on('popup:stop-preview', text => { stop(); setLoading(false); setView(payload.local ? 'local' : 'none'); setImage(null); setStatus(String(text)); setReplay(false) })
    const offStatus = api.on('popup:status', text => setStatus(String(text)))
    const offLocal = api.on('popup:local-clip', p => {
      const r = p as { url: string | null; status: string }
      setLocalStatus(r.status)
      if (r.url) setLocalClip(r.url)
    })
    return () => {
      window.clearInterval(t)
      window.removeEventListener('keydown', key)
      try { window.speechSynthesis?.cancel() } catch { /* ignore */ }
      offStop(); offStatus(); offLocal(); stop()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Local detection frame with boxes.
  useEffect(() => {
    const local = payload.local, c = canvasRef.current
    if (!local || !c) return
    if (c.width !== local.width || c.height !== local.height) { c.width = local.width; c.height = local.height }
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(local.width, local.height)
    for (let i = 0, j = 0; i < local.pixels.length; i += 3, j += 4) { img.data[j] = local.pixels[i]; img.data[j + 1] = local.pixels[i + 1]; img.data[j + 2] = local.pixels[i + 2]; img.data[j + 3] = 255 }
    ctx.putImageData(img, 0, 0)
    drawBoxes(ctx, local.boxes)
  }, [payload.local])

  const playLocal = (url: string): void => {
    const video = videoRef.current
    if (!video) return
    stop()
    const gen = generation.current
    setReplay(false)
    const began = performance.now()
    let first = false
    void api.popupDiag('livePlaybackStage55', 'Loading local HLS recording')
    setLocalStatus('Loading recorded event…')
    const finish = (reason: string): void => {
      if (gen !== generation.current) return
      stop()
      setLoading(false)
      setStatus('')
      setView('local'); setReplay(true)
      void api.popupDiag('livePlaybackStage55', reason)
      setLocalStatus(`${reason} · Snapshot shown`)
      void api.popupDiag('localPreview53Status', `${reason} · Snapshot shown`)
    }
    let timeout: number | null = null
    const detach = attachHls(video, url, {
      live: false,
      onError: details => finish(`Video failed: ${details}`),
      onFirstFrame: () => {
        if (gen !== generation.current) return
        first = true
        if (timeout !== null) { window.clearTimeout(timeout); timeout = null }
        // Guard against a stalled clip after playback starts without cutting off 20s/30s clips.
        timeout = window.setTimeout(() => finish('Recording preview timed out'), 45000)
        setLoading(false)
        setStatus('')
        void api.popupDiag('liveClipFirstFrame55', Math.round(performance.now() - began))
        void api.popupDiag('livePlaybackStage55', 'First video frame rendered')
        void api.popupDiag('previewSource', 'Local recorded event')
        setView('video'); setLocalStatus('Playing recording · Muted')
      }
    })
    const onEnded = (): void => finish(first ? 'Recording ended' : 'No video frame decoded')
    video.addEventListener('ended', onEnded)
    timeout = window.setTimeout(() => finish('Video did not start'), 20000)
    cleanup.current = () => { if (timeout !== null) window.clearTimeout(timeout); video.removeEventListener('ended', onEnded); detach() }
  }

  useEffect(() => { if (localClip) playLocal(localClip) }, [localClip]) // eslint-disable-line react-hooks/exhaustive-deps

  const startLive = async (): Promise<void> => {
    stop()
    const gen = generation.current, video = videoRef.current
    if (!video) return
    const keepSnapshot = !!payload.local
    if (!keepSnapshot) { setView('video'); setLoading(true) }
    setStatus(keepSnapshot ? 'Detection snapshot · Connecting live video…' : 'Connecting to camera…')
    let handle
    try { handle = await api.popupLive() } catch { if (gen === generation.current) { setLoading(false); setStatus(keepSnapshot ? 'Detection snapshot' : 'Preview unavailable') } return }
    if (gen !== generation.current) { void api.closeStream(handle.id); return }
    const playerAt = performance.now()
    let output = false, readySince = 0, lastFrames = 0, lastFrameAt = 0, fallbackReported = false
    const fail = (): void => {
      if (gen !== generation.current) return
      void api.popupStreamFailed()
      stop(); setLoading(false); setView(keepSnapshot ? 'local' : 'none'); setStatus(keepSnapshot ? 'Detection snapshot' : 'Preview unavailable · Open camera to retry')
      void api.popupDiag('previewState', 'Player ended or reported error')
    }
    if (handle.decoded && liveCanvasRef.current) {
      if (!keepSnapshot) setView('raw')
      let shown = false
      const raw = new RawPlayer(liveCanvasRef.current, handle.url, {
        failed: fail, ended: fail,
        ready: () => { output = true; if (!shown) setStatus(keepSnapshot ? 'Detection snapshot · Connecting live…' : 'Connecting video…') },
        frame: () => {
          if (gen !== generation.current || shown) return
          shown = true; setView('raw'); setLoading(false); setStatus('Live preview · Muted')
          void api.popupDiag('previewState', `First frame displayed (compatibility) · player ${Math.round(performance.now() - playerAt)} ms`)
        }
      })
      raw.start()
      const timeout = window.setTimeout(() => {
        if (gen === generation.current && !shown) { stop(); setLoading(false); setView(keepSnapshot ? 'local' : 'none'); setStatus(keepSnapshot ? 'Detection snapshot' : 'Preview unavailable · Open camera to retry'); void api.popupDiag('previewState', 'Compatibility preview timed out') }
      }, 20000)
      cleanup.current = () => { window.clearTimeout(timeout); raw.stop(); void api.closeStream(handle.id) }
      return
    }
    const player = new MsePlayer(video, handle.url, {
      unsupported: () => { if (gen === generation.current) { stop(); setLoading(false); setView(keepSnapshot ? 'local' : 'none'); setStatus(keepSnapshot ? 'Detection snapshot' : 'Preview format not supported'); void api.popupDiag('previewState', 'Video format not supported') } },
      failed: fail, ended: fail,
      ready: () => { output = true; setStatus(keepSnapshot ? 'Detection snapshot · Connecting live…' : 'Connecting video…'); void api.popupDiag('previewState', 'Video output reported; waiting for frames') }
    }, payload.fastPreviewBuffer ? 0.5 : 1.2)
    video.muted = true
    player.start()
    const fv = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number
      cancelVideoFrameCallback?: (id: number) => void
    }
    let vfcId: number | null = null
    if (fv.requestVideoFrameCallback) {
      vfcId = fv.requestVideoFrameCallback(() => {
        vfcId = null
        if (gen !== generation.current) return
        if (readySince === 0) {
          readySince = performance.now()
          lastFrameAt = readySince
          setView('video')
          setLoading(false)
          setStatus('Live preview · Muted')
          void api.popupDiag('previewState', `First frame displayed · player ${Math.round(readySince - playerAt)} ms`)
        }
      })
    }
    const timeout = window.setTimeout(() => {
      if (gen === generation.current && !output) { stop(); setLoading(false); setView(keepSnapshot ? 'local' : 'none'); setStatus(keepSnapshot ? 'Detection snapshot' : 'Preview unavailable · Open camera to retry'); void api.popupDiag('previewState', 'Video output startup timed out') }
    }, 20000)
    const guard = window.setInterval(() => {
      if (gen !== generation.current) return
      const t = performance.now(), frames = player.frames()
      if (frames > lastFrames && frames > 0) {
        lastFrames = frames; lastFrameAt = t
        if (readySince === 0) { readySince = t; setView('video'); setLoading(false); void api.popupDiag('previewState', `Displayed-picture counter advancing · player ${Math.round(t - playerAt)} ms`) }
      }
      if (frames >= 0 && readySince > 0 && t - lastFrameAt > 4000) { readySince = 0; setStatus('Preview buffering…') }
      if (readySince > 0) { setLoading(false); setStatus('Live preview · Muted') }
      else if (output && t - playerAt >= 10000) {
        if (!keepSnapshot) setView('video')
        setLoading(false); setStatus(keepSnapshot ? 'Detection snapshot · Live stream quiet' : 'Preview connected · Muted')
        if (!fallbackReported) { fallbackReported = true; void api.popupDiag('previewState', 'Video output reported; displayed frames not confirmed') }
      }
    }, 1000)
    cleanup.current = () => {
      if (vfcId !== null) { fv.cancelVideoFrameCallback?.(vfcId); vfcId = null }
      window.clearTimeout(timeout); window.clearInterval(guard); player.stop(); void api.closeStream(handle.id).catch(() => {})
    }
  }

  const startSnapshot = async (liveFallback: boolean): Promise<void> => {
    stop()
    const gen = generation.current
    setView('image'); setLoading(true); setStatus('Loading event snapshot…')
    const result = await api.popupSnapshot().catch(() => ({ image: null, allowed: false }))
    if (gen !== generation.current) return
    if (result.image) {
      setImage(result.image); setLoading(false)
      setStatus(payload.previewMode === RECORDING ? 'Event snapshot · Recorded preview ended or unavailable' : 'Event snapshot')
    } else if (liveFallback && result.allowed) {
      void api.popupDiag('previewSource', 'Live fallback · historical media unavailable')
      void startLive()
    } else { setLoading(false); setView('none'); setStatus('Event preview unavailable · View live') }
  }

  const startRecorded = async (): Promise<void> => {
    stop()
    const gen = generation.current, video = videoRef.current
    if (!video) return
    setLoading(true); setStatus('Connecting to recorded event…')
    let clip
    try { clip = await api.popupRecorded() } catch { if (gen === generation.current) void startSnapshot(true); return }
    if (gen !== generation.current) { void api.release(clip.token).catch(() => {}); return }
    let tokenReleased = false
    const releaseToken = (): void => {
      if (tokenReleased) return
      tokenReleased = true
      void api.release(clip.token).catch(() => {})
    }
    setView('video')
    const began = performance.now()
    let rendered = false
    const onFrame = (): void => {
      if (rendered || video.currentTime <= 0 || gen !== generation.current) return
      rendered = true; setLoading(false); setStatus('Recorded event · Muted')
      void api.popupDiag('previewSource', 'Progressive recorded preview')
      void api.popupDiag('previewState', `First frame · ${Math.round(performance.now() - began)} ms`)
    }
    const onError = (): void => { if (gen === generation.current) { void api.popupDiag('previewState', 'Recorded preview failed'); void startSnapshot(true) } }
    video.addEventListener('timeupdate', onFrame)
    video.addEventListener('error', onError)
    video.muted = true
    video.src = clip.url
    void video.play().catch(() => {})
    const timeout = window.setTimeout(() => { if (gen === generation.current && !rendered) void startSnapshot(true) }, 12000)
    // Preview only: stop network reads after a short excerpt.
    const guard = window.setInterval(() => {
      if (gen !== generation.current) return
      if (video.currentTime >= 15 || video.ended) void startSnapshot(false)
    }, 250)
    cleanup.current = () => {
      window.clearTimeout(timeout); window.clearInterval(guard)
      video.removeEventListener('timeupdate', onFrame); video.removeEventListener('error', onError)
      video.removeAttribute('src'); video.load()
      releaseToken()
    }
  }

  useEffect(() => {
    if (!payload.previewAllowed || payload.local?.clipUrl) return
    if (payload.test || payload.previewMode === LIVE) { void startLive(); return }
    if (!payload.hasHistory) {
      if (payload.previewMode === RECORDING) { void api.popupDiag('previewSource', 'Live fallback · event history pending'); void startLive() }
      else { setLoading(false); setStatus('Event snapshot not yet available') }
      return
    }
    if (payload.previewMode !== RECORDING) void startSnapshot(false)
    else void startRecorded()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const remaining = Math.max(0, Math.ceil((shownAt + payload.durationMs - now) / 1000))
  return (
    <div className="popup" ref={root} onMouseDown={() => void api.popupDiag('popupFocus', `Popup clicked · ${display(Date.now())}`)}>
      <header><span>ArgusView</span><span className="countdown">Closes in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</span></header>
      <div className="detail">{payload.title}{'\n'}{payload.camera} · {payload.arm}</div>
      {(payload.previewAllowed || payload.local) && (
        <div className="preview">
          {payload.local && <canvas ref={canvasRef} width={payload.local.width} height={payload.local.height} style={{ visibility: view === 'local' ? 'visible' : 'hidden' }} />}
          <video ref={videoRef} muted playsInline style={{ visibility: view === 'video' ? 'visible' : 'hidden' }} />
          <canvas ref={liveCanvasRef} style={{ visibility: view === 'raw' ? 'visible' : 'hidden' }} />
          {image && view === 'image' && <img src={image} alt="Event snapshot" />}
          {loading && <Spinner />}
        </div>
      )}
      {payload.previewAllowed && <div className="meta">{status}</div>}
      {payload.local && <>
        <div className="meta" style={{ color: 'var(--white)' }}>Detection frame · {display(payload.time)}</div>
        {(!payload.previewAllowed || view === 'local' || !!localClip) && <div className="meta">{localStatus}</div>}
        {replay && localClip && payload.interactive && <Button className="small" onClick={() => playLocal(localClip)}>Replay recording</Button>}
      </>}
      {!payload.previewAllowed && !payload.local && status && <div className="meta">{status}</div>}
      {payload.interactive && !payload.test && (
        <div className="actions">
          <Button className="small" onClick={() => void api.popupAction('snooze30')} title={`Mute ${payload.camera} alerts for 30 minutes`}>Snooze 30m</Button>
          {payload.local && payload.local.boxes.length > 0 && (
            <Button className="small" onClick={() => void api.popupAction('mask')} title="Add a masked zone around this false detection">Ignore spot</Button>
          )}
        </div>
      )}
      {payload.interactive && (
        <div className="actions">
          <Button onClick={() => void api.popupAction('dismiss')}>Dismiss</Button>
          <Button primary onClick={() => void api.popupAction('view')}>View live</Button>
        </div>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Popup />)
