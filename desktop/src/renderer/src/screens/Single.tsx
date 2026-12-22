import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, message } from '../api'
import { Button, ChoiceDialog, Heading, SourceTag, Spinner } from '../components/ui'
import { Icon } from '../components/Icon'
import { attachHls } from '../media/hls'
import { activeFrameSource, saveSnapshot } from '../components/snapshot'
import { useZoomPan } from '../components/useZoomPan'
import { getStill, LiveVideo } from '../media/LiveVideo'
import { bool, cameraForEvent, hasMultipleSources, orderCameras, playbackClock, useApp, wallClock } from '../state'
import type { CameraView, DvrStatus } from '../../../shared/types'

const LIVE_SYNC_S = 5

interface Props { camera: CameraView; hd: boolean; audio: boolean; dvr: boolean; returnTo: 'grid' | 'list' | 'exit'; fullscreen?: boolean }

export function Single(props: Props): React.JSX.Element {
  const app = useApp()
  const { camera } = props
  const notificationOnly = app.notificationOnly
  // The quality is exactly what the user chose (SD unless HD was picked); it only changes when
  // this camera's HD turns out not to work at all, and then HD is no longer offered.
  const liveHd = props.hd
  const liveCamera = app.allCameras.find(c => c.key === camera.key) ?? camera
  const hdAvailable = liveCamera.qualities.includes('HD')
  const audioSupported = liveCamera.capabilities.audio
  const dvrSupported = liveCamera.capabilities.dvrSupported
  const multiSource = hasMultipleSources(app)
  const [label, setLabel] = useState('Connecting to live camera…')
  const [epoch, setEpoch] = useState(0)
  const [options, setOptions] = useState(false)
  const [dvrEnabled, setDvrEnabled] = useState(props.dvr && !notificationOnly && camera.capabilities.dvrSupported)
  const [dvrFailure, setDvrFailure] = useState('')
  const [status, setStatus] = useState<DvrStatus | null>(null)
  const [playerOpen, setPlayerOpen] = useState(false)
  const [firstFrame, setFirstFrame] = useState(false)
  const [, setTick] = useState(0)
  const [followLive, setFollowLive] = useState(true)
  const [fullscreen, setFullscreen] = useState(!!props.fullscreen)
  const fullscreenRef = useRef(fullscreen)
  fullscreenRef.current = fullscreen
  useEffect(() => {
    if (!props.hd || hdAvailable) return
    app.rememberQuality(camera, false)
    app.toast("HD isn't available on this camera. Showing SD.")
    app.go({ name: 'single', camera, hd: false, audio: props.audio, dvr: false, returnTo: props.returnTo, fullscreen: fullscreenRef.current })
  }, [hdAvailable]) // eslint-disable-line react-hooks/exhaustive-deps
  const [idle, setIdle] = useState(false)
  const [clipDialog, setClipDialog] = useState(false)
  const [dvrLocalEvents, setDvrLocalEvents] = useState<{ time: number; kind: string }[]>([])
  const stage = useRef<HTMLDivElement>(null)
  const [queued, setQueued] = useState<number | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const recorderId = useRef<string | null>(null)
  const detach = useRef<(() => void) | null>(null)
  const startedAt = useRef(0)
  const bufferingSince = useRef(0)
  const reportAt = useRef(0)
  const openedAt = useRef(performance.now())
  const seekTimer = useRef<number | null>(null)
  const firstFrameRef = useRef(false)
  firstFrameRef.current = firstFrame
  const floating = bool(app.prefs.security, 'floatingControls', false)
  const retention = status?.retentionMinutes ?? 5

  useEffect(() => { void api.putDiagnostic('liveTiming', `Opening ${camera.name} · ${props.hd ? 'HD' : 'SD'}`) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const stopDvr = useCallback(() => {
    if (seekTimer.current) { window.clearTimeout(seekTimer.current); seekTimer.current = null }
    detach.current?.(); detach.current = null
    if (recorderId.current) void api.dvrStop(recorderId.current)
    recorderId.current = null
    setPlayerOpen(false); setFirstFrame(false); setStatus(null)
    bufferingSince.current = 0
  }, [])

  const leaveDvr = useCallback((reason: string) => {
    stopDvr()
    setDvrEnabled(false); setFollowLive(false); setQueued(null)
    setDvrFailure(reason)
    if (reason) void api.putDiagnostic('shiftTiming', `${reason} · Falling back to direct live`)
    setLabel('Returning to direct live…')
    openedAt.current = performance.now()
    setEpoch(e => e + 1)
  }, [stopDvr])

  // Start the recorder whenever DVR is switched on.
  useEffect(() => {
    if (!dvrEnabled) return
    let active = true
    setLabel('Starting DVR · Waiting for recorded video…')
    setFollowLive(true)
    startedAt.current = performance.now()
    api.dvrStart(camera.key, liveHd, app.transcode).then(id => {
      if (!active) { void api.dvrStop(id); return }
      recorderId.current = id
    }, e => { if (active) leaveDvr(message(e) === 'Not enough free storage' ? 'Not enough free storage' : 'Could not start local recorder') })
    const loadMarkers = (): void => {
      void api.localEvents().then(res => {
        if (active) setDvrLocalEvents(res.items.filter(e => e.cameraKey === camera.key).map(e => ({ time: e.time, kind: e.kind })))
      }, () => {})
    }
    loadMarkers()
    const markerTimer = window.setInterval(loadMarkers, 15000)
    return () => { active = false; window.clearInterval(markerTimer); stopDvr() }
  }, [dvrEnabled]) // eslint-disable-line react-hooks/exhaustive-deps

  // Recorder health polling (pollShift equivalent).
  useEffect(() => {
    if (!dvrEnabled) return
    const timer = window.setInterval(async () => {
      const id = recorderId.current
      if (!id) { if (performance.now() - startedAt.current > 35000) leaveDvr('DVR startup timed out'); return }
      let next: DvrStatus
      try { next = await api.dvrStatus(id) } catch (e) { if (message(e).includes('PIN')) return; leaveDvr('Recorder stopped'); return }
      if (recorderId.current !== id) return
      setStatus(next)
      const now = performance.now(), v = video.current
      const playerWindow = v && v.seekable.length ? (v.seekable.end(0) - v.seekable.start(0)) * 1000 : 0
      if (!next.healthy || now - reportAt.current >= 5000) {
        reportAt.current = now
        void api.putDiagnostic('shiftBuffer', `${next.report} · Player window: ${playbackClock(playerWindow)} · ${next.healthy ? 'Active' : 'Stopped'}`)
      }
      if (!next.healthy) { leaveDvr(next.failure); return }
      if (!detach.current && next.ready && v) {
        setPlayerOpen(true)
        detach.current = attachHls(v, next.playlistUrl, {
          live: true, liveSyncSeconds: LIVE_SYNC_S,
          onError: details => leaveDvr(`DVR playback failed (${details})`),
          onFirstFrame: () => {
            setFirstFrame(true)
            void api.putDiagnostic('shiftTiming', `Continuous DVR first frame: ${Math.round(performance.now() - startedAt.current)} ms`)
            setLabel('DVR playback · Muted')
          }
        })
      }
      if (!firstFrameRef.current && now - startedAt.current > 35000) { leaveDvr('DVR startup timed out'); return }
      if (v && detach.current) {
        const buffering = v.readyState < 3 && !v.paused
        if (buffering && bufferingSince.current === 0) bufferingSince.current = now
        else if (!buffering) bufferingSince.current = 0
        if (bufferingSince.current > 0 && now - bufferingSince.current > 25000) { leaveDvr('DVR playback stalled'); return }
        if (v.ended) { leaveDvr('DVR stream ended'); return }
      }
      setTick(t => t + 1)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [dvrEnabled, leaveDvr])

  // Timeline geometry (anchored to the live-sync playback edge so scrubbing never snaps backward).
  const v = video.current
  const seekStart = v && v.seekable.length ? v.seekable.start(0) : 0
  const seekEnd = v && v.seekable.length ? v.seekable.end(v.seekable.length - 1) : 0
  const liveEnd = Math.max(seekStart, seekEnd - LIVE_SYNC_S)
  const available = playerOpen ? Math.max(0, (liveEnd - seekStart) * 1000) : 0
  const ready = dvrEnabled && !!status?.ready && available > 0
  const behind = v && ready ? Math.max(0, (liveEnd - v.currentTime) * 1000) : 0
  const windowStart = status?.windowStart ?? 0

  const returnToLive = (): void => {
    setQueued(null)
    if (!v || !ready) return
    setFollowLive(true)
    v.currentTime = liveEnd
    void v.play().catch(() => {})
  }
  const requestReplay = (ms: number): void => {
    if (!v || !ready) return
    setFollowLive(false)
    v.currentTime = Math.max(seekStart + 0.25, Math.min(liveEnd, liveEnd - ms / 1000))
    void v.play().catch(() => {})
  }
  const moveBehind = (delta: number): void => {
    if (!ready) return
    const target = Math.max(0, Math.min(available, (followLive ? 0 : behind) + delta))
    if (target <= 500) returnToLive(); else requestReplay(target)
  }
  const togglePause = (): void => {
    if (!v || !ready) return
    if (!v.paused) { setFollowLive(false); v.pause() } else void v.play().catch(() => {})
    setTick(t => t + 1)
  }

  const neighbor = (delta: number): CameraView | null => {
    if (notificationOnly || !app.allCameras.length) return null
    const all = orderCameras(app.allCameras, app.prefs.layout)
    const index = Math.max(0, all.findIndex(c => c.key === camera.key))
    return all[(index + delta + all.length) % all.length]
  }
  const step = (delta: number): void => {
    const next = neighbor(delta)
    if (!next) return
    const visibleIndex = app.cameras.findIndex(c => c.key === next.key)
    if (visibleIndex >= 0) { app.setSelected(next.key); app.setGridPage(Math.floor(visibleIndex / app.capacity())) }
    app.showSingle(next, app.preferredHd(next), props.returnTo === 'exit' ? 'grid' : props.returnTo, fullscreen)
  }
  // Hovering Prev/Next starts that camera's connection so switching is near-instant.
  const prewarm = (delta: number): void => {
    const next = neighbor(delta)
    // SD: the dashboard's quality. An HD camera page starts on it and upgrades (LiveVideo).
    if (next && next.key !== camera.key) void api.prewarm(next.key, false, app.transcode)
  }
  // The previous and next cameras stay warm while this one is open, so Prev/Next (mouse or
  // keyboard) switches almost instantly. Starts after this camera has had time to connect.
  useEffect(() => {
    if (notificationOnly || dvrEnabled || !app.windowVisible) return
    const warm = (): void => { if (document.visibilityState === 'visible') { prewarm(1); prewarm(-1) } }
    const first = window.setTimeout(warm, 2000)
    const timer = window.setInterval(warm, 8000)
    return () => { window.clearTimeout(first); window.clearInterval(timer) }
  }, [camera.key, dvrEnabled, notificationOnly, app.windowVisible]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Full screen with auto-hiding controls ----
  // Hide the global command bar before paint; always release it when leaving this camera.
  const setAppFullscreen = app.setIsFullscreen
  useLayoutEffect(() => { setAppFullscreen(fullscreen) }, [fullscreen, setAppFullscreen])
  useLayoutEffect(() => () => setAppFullscreen(false), [setAppFullscreen])
  useEffect(() => {
    fullscreenViews += fullscreen ? 1 : 0
    if (fullscreen) void api.fullscreen(true)
    return () => {
      if (!fullscreen) return
      fullscreenViews--
      // Switching cameras keeps full screen; leaving the camera view exits it.
      window.setTimeout(() => { if (fullscreenViews === 0) void api.fullscreen(false) }, 150)
    }
  }, [fullscreen])
  useEffect(() => {
    if (!fullscreen) { setIdle(false); return }
    let timer = window.setTimeout(() => setIdle(true), 3000)
    const wake = (): void => { setIdle(false); window.clearTimeout(timer); timer = window.setTimeout(() => setIdle(true), 3000) }
    window.addEventListener('mousemove', wake)
    window.addEventListener('keydown', wake)
    return () => { window.clearTimeout(timer); window.removeEventListener('mousemove', wake); window.removeEventListener('keydown', wake) }
  }, [fullscreen])

  const zp = useZoomPan(stage, `${camera.key}:${dvrEnabled}`)
  const currentVideo = (): HTMLVideoElement | HTMLCanvasElement | null => (dvrEnabled ? video.current : activeFrameSource(stage.current))
  const snapshot = (): void => { void saveSnapshot(currentVideo(), camera.name).then(app.setStatus) }
  const popout = (): void => { api.popout(camera.key, liveHd).catch(e => app.setStatus(message(e))) }
  const saveClip = (seconds: number): void => {
    const id = recorderId.current
    if (!id) return
    app.setStatus('Saving DVR clip…')
    api.saveDvrClip(id, seconds, camera.name).then(name => app.setStatus(name ? `DVR clip saved: ${name}` : 'Clip not saved.'), e => app.setStatus(message(e)))
  }
  const wheelAt = useRef(0)
  const onWheel = (e: React.WheelEvent): void => {
    if (Math.abs(e.deltaY) < 1) return
    const target = e.target as HTMLElement
    // Scrolling over the DVR timeline bar (or holding Shift in DVR mode) scrubs time;
    // scrolling over the video always zooms (live and DVR alike).
    if (ready && (e.shiftKey || target.closest('.shift'))) {
      const now = performance.now()
      if (now - wheelAt.current < 120) return
      wheelAt.current = now
      // Scroll down rewinds, scroll up moves toward live (5 seconds per notch, 15 with Shift).
      moveBehind((e.deltaY > 0 ? 1 : -1) * (e.shiftKey ? 15000 : 5000))
      return
    }
    zp.onWheel(e)
  }

  const toggleQuality = (): void => {
    if (!hdAvailable) return
    const next = !liveHd
    app.rememberQuality(camera, next)
    app.go({ name: 'single', camera, hd: next, audio: props.audio, dvr: dvrEnabled, returnTo: props.returnTo, fullscreen })
  }
  const toggleAudio = (): void => {
    if (!audioSupported) return
    if (dvrEnabled) { app.setStatus('DVR is muted. Turn DVR off to use live audio.'); setLabel('DVR is muted. Turn DVR off to use live audio.'); return }
    app.go({ name: 'single', camera, hd: liveHd, audio: !props.audio, dvr: false, returnTo: props.returnTo, fullscreen })
  }

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return
      if (document.querySelector('.backdrop')) return
      if (e.key === 'Escape' || e.key === 'BrowserBack') { if (fullscreen) setFullscreen(false); else app.leaveSingle(props.returnTo); return }
      if (e.key === 'f' || e.key === 'F' || e.key === 'F11') { e.preventDefault(); setFullscreen(v => !v); return }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zp.zoomIn(); return }
      if (e.key === '-' || e.key === '_') { e.preventDefault(); zp.zoomOut(); return }
      if (e.key === '0' && zp.zoom > 1) { e.preventDefault(); zp.reset(); return }
      if (e.key === 's' || e.key === 'S') { e.preventDefault(); snapshot(); return }
      if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.altKey) { e.preventDefault(); toggleAudio(); return }
      if ((e.key === 'h' || e.key === 'H') && hdAvailable) { e.preventDefault(); toggleQuality(); return }
      if ((e.key === 'd' || e.key === 'D') && !notificationOnly && dvrSupported) { e.preventDefault(); toggleDvr(); return }
      if ((e.key === 'p' || e.key === 'P') && !notificationOnly) { e.preventDefault(); popout(); return }
      if (!dvrEnabled) {
        if (e.key === 'ArrowLeft' && !notificationOnly) { e.preventDefault(); step(-1) }
        else if (e.key === 'ArrowRight' && !notificationOnly) { e.preventDefault(); step(1) }
        return
      }
      if (e.key === ' ' || e.key === 'MediaPlayPause' || e.key === 'k') { e.preventDefault(); togglePause() }
      else if (e.key === 'MediaRewind' || e.key === 'j' || (e.key === 'ArrowLeft' && !(e.target instanceof HTMLInputElement))) { e.preventDefault(); moveBehind(e.shiftKey || e.key === 'MediaRewind' ? 30000 : 10000) }
      else if (e.key === 'MediaFastForward' || e.key === 'l' || (e.key === 'ArrowRight' && !(e.target instanceof HTMLInputElement))) { e.preventDefault(); moveBehind(e.shiftKey || e.key === 'MediaFastForward' ? -30000 : -10000) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const dvrLabel = dvrEnabled ? (ready ? 'DVR: On' : 'DVR: Starting') : dvrFailure ? 'DVR: Retry' : 'DVR: Off'
  const toggleDvr = (): void => {
    if (notificationOnly || (!dvrSupported && !dvrEnabled)) return
    if (dvrEnabled) { leaveDvr(''); return }
    setDvrFailure(''); setDvrEnabled(true)
  }

  const shiftText = (): string => {
    if (!dvrEnabled) return dvrFailure ? `${dvrFailure} · Live restored · Select DVR to retry` : ''
    if (queued !== null) return `Seeking · ${wallClock(windowStart + (available - queued))}`
    if (!ready) return `Preparing DVR · ${playbackClock(status?.availableMs ?? 0)} recorded / ${retention} min`
    const loading = !firstFrame || (v ? v.readyState < 3 && !v.paused : true)
    const state = loading ? 'Loading' : v?.paused ? 'PAUSED' : followLive ? 'LIVE (buffered)' : 'REPLAY'
    const pos = followLive ? '' : ` · ${wallClock(windowStart + Math.max(0, (v ? v.currentTime - seekStart : 0) * 1000))}`
    return `${state}${pos} · ${playbackClock(available)} available to rewind / ${retention} min`
  }

  const bar = (
    <div className="controls glass">
      <div className="toolbar">
        <Button disabled={notificationOnly} onClick={() => step(-1)} title="Previous camera"><span onMouseEnter={() => prewarm(-1)}>‹ Prev</span></Button>
        <Button disabled={notificationOnly} onClick={() => step(1)} title="Next camera"><span onMouseEnter={() => prewarm(1)}>Next ›</span></Button>
        {hdAvailable && <Button onClick={toggleQuality} title="Toggle HD / SD (H)">{liveHd ? 'HD' : 'SD'}</Button>}
        {audioSupported && <Button onClick={toggleAudio} title="Toggle audio (M)">{props.audio ? 'Mute' : 'Audio'}</Button>}
        {!notificationOnly && dvrSupported && <Button onClick={toggleDvr} title="Toggle local DVR (D)">{dvrLabel}</Button>}
        <Button onClick={() => setFullscreen(v => !v)} title={fullscreen ? 'Exit full screen (Esc)' : 'Full screen (F)'}>{fullscreen ? 'Exit full screen' : <><Icon name="fullscreen" size={15} /> Full screen</>}</Button>
        <Button onClick={() => setOptions(true)}>More</Button>
        <Button onClick={() => app.leaveSingle(props.returnTo)}>{props.returnTo === 'exit' || notificationOnly ? 'Close' : 'Back'}</Button>
      </div>
    </div>
  )

  const dvrMarkers = ready && windowStart > 0 && available > 0 ? (() => {
    const endWall = windowStart + available
    const combined: { time: number; kind: string }[] = [
      ...(app.overview?.events ?? []).filter(e => !e.system && cameraForEvent([camera], e) !== undefined).map(e => ({ time: e.time, kind: e.kind })),
      ...dvrLocalEvents
    ]
    return combined
      .filter(e => e.time >= windowStart && e.time <= endWall)
      .slice(0, 30)
      .map(e => ({
        ...e,
        pct: Math.max(0, Math.min(100, ((e.time - windowStart) / available) * 100)),
        behindMs: Math.max(0, endWall - e.time + 3000)
      }))
  })() : []

  const shift = !notificationOnly && (dvrEnabled || dvrFailure) && (
    <div className="shift glass" onWheel={e => { e.stopPropagation(); onWheel(e) }}>
      <div className="shift-status">{shiftText()}</div>
      {ready && <>
        <div className="shift-track">
          {dvrMarkers.length > 0 && (
            <div className="shift-markers" aria-label="Event markers on timeline">
              {dvrMarkers.map((m, idx) => {
                const cls = m.kind === 'Doorbell pressed' ? 'doorbell' : m.kind.includes('Vehicle') ? 'vehicle' : m.kind.includes('Animal') ? 'animal' : 'person'
                return (
                  <button key={`${m.time}-${idx}`} type="button" className={`shift-marker ${cls}`}
                    style={{ left: `${m.pct}%` }}
                    title={`${m.kind} · ${wallClock(m.time)} (click to jump)`}
                    onClick={() => requestReplay(Math.min(available, m.behindMs))} />
                )
              })}
            </div>
          )}
          <input type="range" min={0} max={Math.max(1, Math.round(available))} step={1000} aria-label="Live rewind timeline"
            value={queued !== null ? Math.max(0, available - queued) : followLive ? Math.round(available) : Math.round(Math.max(0, available - behind))}
            onChange={e => {
              const value = Number(e.target.value)
              const target = Math.max(0, available - value)
              setQueued(target)
              if (seekTimer.current) window.clearTimeout(seekTimer.current)
              seekTimer.current = window.setTimeout(() => { setQueued(null); if (target <= 500) returnToLive(); else requestReplay(target) }, 180)
            }} />
        </div>
        <div className="shift-times"><span>{wallClock(windowStart)}</span><span>LIVE · {wallClock(windowStart > 0 ? windowStart + available : 0)}</span></div>
        <div className="toolbar">
          <Button onClick={togglePause} title={v?.paused ? 'Play' : 'Pause'}><Icon name={v?.paused ? 'play' : 'pause'} size={16} /></Button>
          <Button onClick={() => moveBehind(10000)} title="Rewind 10 seconds"><Icon name="rewind" size={15} /> 10s</Button>
          <Button onClick={() => moveBehind(-10000)} title="Forward 10 seconds">10s <Icon name="rewind" size={15} style={{ transform: 'scaleX(-1)' }} /></Button>
          <Button onClick={returnToLive}>Go live</Button>
        </div>
      </>}
    </div>
  )

  const overlay = floating || fullscreen
  const moreOptions = ['Reconnect', 'Save snapshot', ...(notificationOnly ? [] : ['Pop out (always on top)']), ...(ready ? ['Save DVR clip…'] : [])]
  const dvrStill = dvrEnabled && (!playerOpen || !firstFrame) ? getStill(camera.key) : undefined
  return (
    <div className={`page${fullscreen ? ' fullscreen' : ''}`}>
      {!fullscreen && <Heading title={camera.name} status={app.status || label}
        tag={multiSource ? <SourceTag name={liveCamera.sourceName} providerId={liveCamera.providerId} /> : undefined} />}
      <div ref={stage} className={`stage${overlay ? ' floating' : ''}${fullscreen ? ' fullscreen' : ''}${fullscreen && idle ? ' idle' : ''}`} onWheel={onWheel} onMouseDown={zp.onMouseDown}
        onDoubleClick={e => { if (zp.consumeDrag()) return; const tag = (e.target as HTMLElement).tagName; if (tag === 'VIDEO' || tag === 'CANVAS') setFullscreen(v => !v) }}
        onContextMenu={e => { e.preventDefault(); setOptions(true) }}>
        {fullscreen && <div className="caption" style={{ top: 18, transform: 'none', background: 'transparent', textShadow: '0 1px 3px #000', opacity: idle ? 0 : 1 }}>{camera.name}{multiSource && liveCamera.sourceName ? ` · ${liveCamera.sourceName}` : ''} · {app.status || label}</div>}
        <div className="zoom-layer" style={zp.style}>
          {!dvrEnabled && (
            <LiveVideo key={epoch} camera={camera} hd={props.hd} audio={props.audio && audioSupported} mode="single" transcode={app.transcode} paused={!app.windowVisible}
              onLabel={text => setLabel(text)}
              onHdUnavailable={view => app.setAllCameras(app.allCameras.map(c => (c.key === view.key ? view : c)))}
              onFirstFrame={d => {
                void api.putDiagnostic('liveTiming', `${d.confirmed ? 'First displayed frame observed' : 'Video output ready (frame timing unavailable)'}: ${Math.round(performance.now() - openedAt.current)} ms · Current connection: ${d.attemptMs} ms · ${d.hd ? 'HD' : 'SD'} · Attempt ${d.attempt + 1} · ${d.attempt === 0 ? 'Low-latency start' : 'Standard start'}${d.source ? ` · ${d.source}` : ''}`)
              }} />
          )}
          <video ref={video} data-dvr="1" className="live-video" muted playsInline style={{ display: dvrEnabled && playerOpen ? 'block' : 'none' }} />
          {dvrStill && <img className="live-video live-still" alt="" src={dvrStill} style={{ opacity: 0.45 }} />}
        </div>
        {dvrEnabled && (!playerOpen || !firstFrame) && <div style={{ position: 'absolute', left: 'calc(50% - 18px)', top: 'calc(50% - 18px)' }}><Spinner /></div>}
        {zp.zoom > 1 && (
          <div className="zoom-badge glass">
            <Button className="small" onClick={zp.zoomOut} title="Zoom out (-)">−</Button>
            <span>{zp.zoom.toFixed(1)}×</span>
            <Button className="small" onClick={zp.zoomIn} title="Zoom in (+)">+</Button>
            <Button className="small" onClick={zp.reset} title="Reset zoom (0)">Reset</Button>
          </div>
        )}
        {overlay && <div className="controls" style={{ position: 'absolute', left: 12, right: 12, bottom: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>{shift}{bar}</div>}
      </div>
      {!overlay && shift}
      {!overlay && bar}
      {options && <ChoiceDialog title="Camera options" options={moreOptions} onClose={() => setOptions(false)}
        onChoose={choice => {
          setOptions(false)
          if (choice === 'Save snapshot') snapshot()
          else if (choice === 'Pop out (always on top)') popout()
          else if (choice === 'Save DVR clip…') setClipDialog(true)
          else if (dvrEnabled) { stopDvr(); setDvrEnabled(false); window.setTimeout(() => setDvrEnabled(true), 50) }
          else { openedAt.current = performance.now(); setEpoch(e => e + 1) }
        }} />}
      {clipDialog && <ChoiceDialog title="Save DVR clip" options={['Last 30 seconds', 'Last 2 minutes', 'Last 5 minutes', 'Everything in the buffer']} onClose={() => setClipDialog(false)}
        onChoose={(_v, i) => { setClipDialog(false); saveClip([30, 120, 300, 0][i]) }} />}
    </div>
  )
}

let fullscreenViews = 0
