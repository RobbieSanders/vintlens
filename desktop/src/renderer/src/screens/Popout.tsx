// Pop-out camera window: one live camera, always on top, with zoom/pan, shortcuts and hover toolbar.
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Button } from '../components/ui'
import { Icon } from '../components/Icon'
import { activeFrameSource, saveSnapshot } from '../components/snapshot'
import { useZoomPan } from '../components/useZoomPan'
import { LiveVideo } from '../media/LiveVideo'
import { bool } from '../state'
import type { CameraView } from '../../../shared/types'

export function Popout(): React.JSX.Element {
  const [camera, setCamera] = useState<CameraView | null>(null)
  const [hd, setHd] = useState(false)
  const [audio, setAudio] = useState(false)
  const [onTop, setOnTop] = useState(true)
  const [fullscreen, setFullscreen] = useState(false)
  const [transcode, setTranscode] = useState(false)
  const [label, setLabel] = useState('Connecting…')
  const [notice, setNotice] = useState('')
  const [epoch, setEpoch] = useState(0)
  const [hidden, setHidden] = useState(() => document.hidden)
  const stage = useRef<HTMLDivElement>(null)
  const noticeTimer = useRef<number | null>(null)
  const zp = useZoomPan(stage, `${camera?.key ?? ''}:${hd}`)

  useEffect(() => {
    const onVis = (): void => setHidden(document.hidden)
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  useEffect(() => {
    let alive = true
    void Promise.all([api.popoutCamera(), api.prefs().catch(() => null)]).then(([info, p]) => {
      if (!alive) return
      if (!info) { window.close(); return }
      if (p) setTranscode(bool(p.app, 'transcodeVideo', false))
      setCamera(info.camera); setHd(info.hd && info.camera.qualities.includes('HD'))
      document.title = `${info.camera.name} · ArgusView`
    }, () => window.close())
    // Activity in the pop-out keeps the PIN idle timer alive.
    let last = 0
    const touch = (): void => { const now = Date.now(); if (now - last > 5000) { last = now; api.touch() } }
    window.addEventListener('mousemove', touch)
    window.addEventListener('keydown', touch)
    return () => {
      alive = false
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
      window.removeEventListener('mousemove', touch)
      window.removeEventListener('keydown', touch)
    }
  }, [])

  const toggleFullscreen = (): void => { void api.fullscreen().then(setFullscreen) }
  const snapshot = (): void => {
    if (!camera) return
    void saveSnapshot(activeFrameSource(stage.current), camera.name).then(msg => {
      setNotice(msg)
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
      noticeTimer.current = window.setTimeout(() => { noticeTimer.current = null; setNotice('') }, 4000)
    })
  }

  const hdAvailable = !!camera?.qualities.includes('HD')
  const canSwitchQuality = hdAvailable && !!camera?.qualities.includes('SD')
  const audioSupported = !!camera?.capabilities.audio
  const activeHd = hdAvailable && (!canSwitchQuality || hd)
  const toggleHd = (): void => {
    if (!canSwitchQuality) return
    const next = !hd
    setHd(next)
    void api.popoutSetHd(next).catch(() => {})
  }

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyHandlerRef.current = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      if (fullscreen) void api.fullscreen(false).then(setFullscreen)
      else window.close()
      return
    }
    if (e.key === 'F11') { e.preventDefault(); toggleFullscreen(); return }
    if (e.ctrlKey || e.altKey || e.metaKey) return
    if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFullscreen(); return }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zp.zoomIn(); return }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); zp.zoomOut(); return }
    if (e.key === '0' && zp.zoom > 1) { e.preventDefault(); zp.reset(); return }
    if (e.key === 's' || e.key === 'S') { e.preventDefault(); snapshot(); return }
    if ((e.key === 'm' || e.key === 'M') && audioSupported) { e.preventDefault(); setAudio(v => !v); return }
    if ((e.key === 'h' || e.key === 'H') && canSwitchQuality) { e.preventDefault(); toggleHd(); return }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent): void => keyHandlerRef.current(e)
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  if (!camera) return <div className="popout-app" />
  return (
    <div className="popout-app">
      <div className="stage" ref={stage} style={{ flex: 1 }} onWheel={zp.onWheel} onMouseDown={zp.onMouseDown}
        onDoubleClick={() => { if (!zp.consumeDrag()) toggleFullscreen() }}>
        <div className="zoom-layer" style={zp.style}>
          <LiveVideo key={`${activeHd}:${epoch}`} camera={camera} hd={activeHd} audio={audio && audioSupported} mode="single" transcode={transcode} paused={hidden}
            onLabel={text => setLabel(text)}
            onHdUnavailable={view => { setCamera(view); setHd(false); void api.popoutSetHd(false).catch(() => {}); setLabel("HD isn't available on this camera. Showing SD.") }} />
        </div>
        {label && !label.startsWith('Live') && label !== 'Video connected' && <div className="caption">{label}</div>}
        {notice && <div className="toast" role="status">{notice}</div>}
        {zp.zoom > 1 && (
          <div className="zoom-badge glass" style={{ top: 44 }}>
            <Button className="small" onClick={zp.zoomOut} title="Zoom out (-)">−</Button>
            <span>{zp.zoom.toFixed(1)}×</span>
            <Button className="small" onClick={zp.zoomIn} title="Zoom in (+)">+</Button>
            <Button className="small" onClick={zp.reset} title="Reset zoom (0)">Reset</Button>
          </div>
        )}
        <div className="popout-bar">
          <span className="name">{camera.name}</span>
          <Button onClick={() => { void api.popoutOnTop(!onTop).then(setOnTop) }} title="Keep on top">{onTop ? <><Icon name="pin" size={14} /> On top</> : 'Pin on top'}</Button>
          {canSwitchQuality && <Button onClick={toggleHd} title="Toggle HD / SD (H)">{activeHd ? 'HD' : 'SD'}</Button>}
          {audioSupported && <Button onClick={() => setAudio(v => !v)} title="Toggle audio (M)">{audio ? 'Mute' : 'Audio'}</Button>}
          <Button onClick={snapshot} title="Save snapshot (S)"><Icon name="snapshot" size={15} /></Button>
          <Button onClick={() => setEpoch(e => e + 1)} title="Reconnect"><Icon name="refresh" size={15} /></Button>
          <Button onClick={() => window.close()} title="Close (Esc)"><Icon name="x" size={15} /></Button>
        </div>
      </div>
    </div>
  )
}
