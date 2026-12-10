// Pop-out camera window: one live camera, always on top, with a minimal hover toolbar.
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Button } from '../components/ui'
import { saveSnapshot } from '../components/snapshot'
import { LiveVideo } from '../media/LiveVideo'
import { bool } from '../state'
import type { CameraView } from '../../../shared/types'

export function Popout(): React.JSX.Element {
  const [camera, setCamera] = useState<CameraView | null>(null)
  const [hd, setHd] = useState(false)
  const [audio, setAudio] = useState(false)
  const [onTop, setOnTop] = useState(true)
  const [transcode, setTranscode] = useState(false)
  const [label, setLabel] = useState('Connecting…')
  const [epoch, setEpoch] = useState(0)
  const stage = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.popoutCamera().then(info => {
      if (!info) { window.close(); return }
      setCamera(info.camera); setHd(info.hd)
      document.title = `${info.camera.name} · VintLens`
    }, () => window.close())
    api.prefs().then(p => setTranscode(bool(p.app, 'transcodeVideo', false)), () => {})
    // Activity in the pop-out keeps the PIN idle timer alive.
    let last = 0
    const touch = (): void => { const now = Date.now(); if (now - last > 5000) { last = now; api.touch() } }
    window.addEventListener('mousemove', touch)
    window.addEventListener('keydown', touch)
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') window.close() }
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('mousemove', touch); window.removeEventListener('keydown', touch); window.removeEventListener('keydown', key) }
  }, [])

  if (!camera) return <div className="popout-app" />
  return (
    <div className="popout-app">
      <div className="stage" ref={stage} style={{ flex: 1 }} onDoubleClick={() => void api.fullscreen()}>
        <LiveVideo key={`${hd}:${audio}:${epoch}`} camera={camera} hd={hd} audio={audio} mode="single" transcode={transcode}
          onLabel={text => setLabel(text)} onNeedTranscode={() => setTranscode(true)} />
        {!label.startsWith('Live') && <div className="caption">{label}</div>}
        <div className="popout-bar">
          <span className="name">{camera.name}</span>
          <Button onClick={() => { void api.popoutOnTop(!onTop).then(setOnTop) }} title="Keep on top">{onTop ? '📌 On top' : 'Pin on top'}</Button>
          <Button onClick={() => setHd(v => !v)}>{hd ? 'HD' : 'SD'}</Button>
          <Button onClick={() => setAudio(v => !v)}>{audio ? 'Mute' : 'Audio'}</Button>
          <Button onClick={() => { void saveSnapshot(stage.current?.querySelector('video') ?? null, camera.name).then(setLabel) }} title="Save snapshot">📷</Button>
          <Button onClick={() => setEpoch(e => e + 1)} title="Reconnect">⟳</Button>
          <Button onClick={() => window.close()} title="Close">✕</Button>
        </div>
      </div>
    </div>
  )
}
