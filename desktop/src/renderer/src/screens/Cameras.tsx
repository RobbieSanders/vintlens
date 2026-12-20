import { useEffect, useRef, useState } from 'react'
import { api, message } from '../api'
import { Button, ChoiceDialog, Heading, Section, Spinner } from '../components/ui'
import { activeFrameSource, saveSnapshot } from '../components/snapshot'
import { markIcon } from '../icons'
import { LiveVideo } from '../media/LiveVideo'
import { bool, num, orderCameras, useApp } from '../state'
import type { CameraView } from '../../../shared/types'

function Tile(props: { camera: CameraView; local: number; selected: boolean; onOpen: (fullscreen: boolean) => void; onOptions: (source: HTMLVideoElement | HTMLCanvasElement | null) => void; onTiming: (m: string) => void }): React.JSX.Element {
  const app = useApp()
  const frame = useRef<HTMLDivElement>(null)
  const [caption, setCaption] = useState<{ text: string; visible: boolean }>({ text: 'Connecting…', visible: true })
  const clickTimer = useRef<number | null>(null)
  const favorite = bool(app.prefs.layout, 'favorite:' + props.camera.key, false)
  const source = (): HTMLVideoElement | HTMLCanvasElement | null => activeFrameSource(frame.current)
  // Single click opens the camera; double click opens it full screen.
  const click = (): void => {
    if (clickTimer.current) return
    clickTimer.current = window.setTimeout(() => { clickTimer.current = null; props.onOpen(false) }, 230)
  }
  const doubleClick = (): void => {
    if (clickTimer.current) { window.clearTimeout(clickTimer.current); clickTimer.current = null }
    props.onOpen(true)
  }
  useEffect(() => () => { if (clickTimer.current) window.clearTimeout(clickTimer.current) }, [])
  return (
    <div className={`tile glass${props.selected ? ' selected' : ''}`} tabIndex={0} role="button" aria-label={`${props.camera.name} camera`}
      title="Click to open · double-click for full screen · right-click for more"
      onClick={click} onDoubleClick={doubleClick} onContextMenu={e => { e.preventDefault(); props.onOptions(source()) }}
      onFocus={() => { app.setSelected(props.camera.key); void app.setPref('layout', 'lastCamera', props.camera.key) }}
      onKeyDown={e => { if (e.key === 'Enter') props.onOpen(e.altKey); if (e.key === 'ContextMenu') props.onOptions(source()) }}>
      <div className="frame" ref={frame}>
        <LiveVideo camera={props.camera} hd={false} audio={false} mode="grid" transcode={app.transcode} delayMs={props.local * 100}
          onLabel={(text, visible) => setCaption({ text, visible })} onTiming={props.onTiming}
          onFirstFrame={d => props.onTiming((d.confirmed ? `First frame observed · ${d.attemptMs} ms · Attempt ${d.attempt + 1}` : `Video output ready (frame statistics unavailable) · ${d.attemptMs} ms`) + (d.source ? ` · ${d.source}` : ''))} />
        {caption.visible && caption.text && <div className="caption">{caption.text}</div>}
      </div>
      <div className="name">{favorite ? '★  ' : ''}{props.camera.name}</div>
    </div>
  )
}

export function RenewBanner(): React.JSX.Element | null {
  const app = useApp()
  if (app.renewDays === null || app.notificationOnly) return null
  return (
    <div className="banner" role="status">
      <span>Your Vivint sign-in expires in {app.renewDays} day{app.renewDays === 1 ? '' : 's'}. Renew it to keep notifications and cameras working.</span>
      <Button onClick={() => app.go({ name: 'renew', step: 'login', message: '', returnTo: 'grid' })}>Renew now</Button>
    </div>
  )
}

export function UpdateBanner(): React.JSX.Element | null {
  const app = useApp()
  if (app.notificationOnly || app.updateDismissed) return null
  if (app.update?.state === 'downloading') {
    return (
      <div className="banner info" role="status">
        <span>Downloading VintLens {app.update.version} in the background…</span>
      </div>
    )
  }
  if (app.update?.state !== 'ready') return null
  return (
    <div className="banner info" role="status">
      <span>VintLens {app.update.version} is ready to install.</span>
      <div className="banner-actions">
        <Button primary onClick={() => void api.installUpdate()}>Restart to update</Button>
        <Button onClick={app.dismissUpdate}>Later</Button>
      </div>
    </div>
  )
}

export function Grid(): React.JSX.Element {
  const app = useApp()
  const { cameras, overview } = app
  const capacity = app.capacity()
  const pages = Math.max(1, Math.ceil(cameras.length / capacity))
  const page = Math.max(0, Math.min(app.gridPage, pages - 1))
  const [options, setOptions] = useState<{ camera: CameraView; source: HTMLVideoElement | HTMLCanvasElement | null } | null>(null)
  const openedAt = useRef(performance.now())
  const timings = useRef(new Map<string, string>())

  useEffect(() => { if (page !== app.gridPage) app.setGridPage(page) }, [page, app])
  useEffect(() => {
    void api.putDiagnostic('gridTiming', 'Connecting dashboard cameras')
    void app.loadOverview(false)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const report = (camera: CameraView, text: string): void => {
    timings.current.set(camera.name, text)
    void api.putDiagnostic('gridTiming', [...timings.current].map(([k, v]) => `${k}: ${v}`).join('\n'))
  }
  // Dashboard tiles stream SD, so opening a camera in SD reuses the warm connection instantly.
  const open = (camera: CameraView, fullscreen: boolean): void => { app.setSelected(camera.key); app.showSingle(camera, app.preferredHd(camera), 'grid', fullscreen) }
  const visible = cameras.slice(page * capacity, page * capacity + capacity)
  const status = `${cameras.length} cameras${overview ? `  ·  ${overview.arm} (last checked)` : ''}${pages > 1 ? `  ·  Page ${page + 1} of ${pages}` : ''}`

  return (
    <div className="page">
      <Heading title="VintLens" status={app.status || status} />
      <RenewBanner />
      <UpdateBanner />
      <div className="toolbar">
        <Button onClick={() => app.go({ name: 'list' })}>All cameras</Button>
        <Button onClick={() => app.go({ name: 'activity' })}>Activity</Button>
        <Button onClick={() => app.openSettings()}>Settings</Button>
        <Button onClick={() => app.lock('Camera access locked.')}>Lock</Button>
        {pages > 1 && <Button disabled={page === 0} onClick={() => app.setGridPage(page - 1)}>‹ Previous</Button>}
        {pages > 1 && <Button disabled={page + 1 >= pages} onClick={() => app.setGridPage(page + 1)}>Next ›</Button>}
      </div>
      <div className={`grid ${capacity === 1 ? 'focus' : capacity === 9 ? 'nine' : 'quad'}`} key={`${page}:${capacity}`}>
        {Array.from({ length: capacity }, (_, local) => {
          const camera = visible[local]
          if (!camera) return <div key={'empty' + local} className="tile glass empty">No additional camera</div>
          return <Tile key={camera.key} camera={camera} local={local} selected={app.selected === camera.key}
            onOpen={fullscreen => open(camera, fullscreen)} onOptions={source => setOptions({ camera, source })}
            onTiming={text => report(camera, text.startsWith('First frame') ? text : `${text} · ${Math.round(performance.now() - openedAt.current)} ms since dashboard opened`)} />
        })}
      </div>
      {cameras.length === 0 && <div className="hint">No cameras are shown on the dashboard. Use All cameras or Organize cameras in Settings.</div>}
      {options && <ChoiceDialog title={options.camera.name}
        options={[...(options.camera.qualities.includes('HD') ? ['Open HD'] : []), 'Open SD', 'Open full screen', 'Pop out (always on top)', 'Save snapshot', 'Refresh camera dashboard']}
        onClose={() => setOptions(null)}
        onChoose={choice => {
          const { camera, source } = options
          setOptions(null)
          if (choice === 'Refresh camera dashboard') { app.go({ name: 'refresh' }); return }
          if (choice === 'Save snapshot') { void saveSnapshot(source, camera.name).then(app.setStatus); return }
          if (choice === 'Pop out (always on top)') { api.popout(camera.key, app.preferredHd(camera)).catch(e => app.setStatus(message(e))); return }
          if (choice === 'Open full screen') { open(camera, true); return }
          const hd = choice === 'Open HD'
          app.rememberQuality(camera, hd)
          app.showSingle(camera, hd, 'grid')
        }} />}
    </div>
  )
}

export function List(): React.JSX.Element {
  const app = useApp()
  return (
    <div className="page">
      <Heading title="All cameras" status={app.status || `${app.allCameras.length} cameras · Select a camera to view live`} back={{ label: 'Dashboard', onClick: () => app.go({ name: 'grid' }) }} />
      <div className="toolbar">
        <Button onClick={() => app.go({ name: 'refresh' })}>Refresh</Button>
        <Button onClick={() => app.openSettings()}>Settings</Button>
        <Button onClick={() => app.lock('Camera access locked.')}>Lock</Button>
      </div>
      <div className="catalog">
        {orderCameras(app.allCameras, app.prefs.layout).map(c => {
          const hidden = bool(app.prefs.layout, 'hidden:' + c.key, false)
          const favorite = bool(app.prefs.layout, 'favorite:' + c.key, false)
          return (
            <div key={c.key} className="card" tabIndex={0} role="button" aria-label={`${c.name} camera. View live.`}
              onMouseEnter={() => void api.prewarm(c.key, false, app.transcode)}
              onClick={() => { void app.setPref('layout', 'lastCamera', c.key); app.setSelected(c.key); app.showSingle(c, app.preferredHd(c), 'list') }}
              onKeyDown={e => { if (e.key === 'Enter') app.showSingle(c, app.preferredHd(c), 'list') }}>
              <img className="icon glass" src={markIcon} alt="" />
              <div style={{ minWidth: 0 }}>
                <div className="title">{favorite ? '★  ' : ''}{c.name}</div>
                <div className="sub">{hidden ? 'Hidden from dashboard · View live' : 'View live'}</div>
              </div>
              <span className="chev">›</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function Manage(props: { from?: 'settings' }): React.JSX.Element {
  const app = useApp()
  const layout = app.prefs.layout
  const ordered = orderCameras(app.allCameras, layout)
  const current = num(layout, 'layout', 4)
  const done = (): void => app.go(props.from === 'settings' ? { name: 'settings' } : { name: 'grid' })
  const move = async (index: number, delta: number): Promise<void> => {
    const other = index + delta
    if (other < 0 || other >= ordered.length) return
    const fav = (c: CameraView): boolean => bool(layout, 'favorite:' + c.key, false)
    if (fav(ordered[index]) !== fav(ordered[other])) { app.setStatus('Reorder within the same favorite group.'); return }
    const next = [...ordered]
    ;[next[index], next[other]] = [next[other], next[index]]
    for (let i = 0; i < next.length; i++) await app.setPref('layout', 'order:' + next[i].key, i)
  }
  const setLayout = (value: number): void => { void app.setPref('layout', 'layout', value); app.setGridPage(0) }
  return (
    <div className="page scroll">
      <Heading title="Camera organization" status={app.status || 'Favorite cameras appear first. Hidden cameras remain available in All cameras.'}
        back={{ label: props.from === 'settings' ? 'Settings' : 'Dashboard', onClick: done }} />
      <Section>Dashboard layout</Section>
      <div className="toolbar">
        <Button onClick={() => setLayout(1)}>{current === 1 ? '● Focus (1)' : 'Focus (1)'}</Button>
        <Button onClick={() => setLayout(4)}>{current === 4 ? '● Quad (4)' : 'Quad (4)'}</Button>
        <Button onClick={() => setLayout(9)}>{current === 9 ? '● Large (9)' : 'Large (9)'}</Button>
      </div>
      <div className="hint">Large shows nine cameras per page, for big or high-resolution monitors. Low-memory mode always uses Focus.</div>
      <Section>Your cameras</Section>
      {ordered.map((camera, i) => {
        const favorite = bool(layout, 'favorite:' + camera.key, false), hidden = bool(layout, 'hidden:' + camera.key, false)
        return (
          <div key={camera.key} className="stack" style={{ marginBottom: 6 }}>
            <div style={{ fontSize: 17 }}>{camera.name}</div>
            <div className="toolbar">
              <Button onClick={() => void app.setPref('layout', 'favorite:' + camera.key, !favorite)}>{favorite ? '★ Favorite' : '☆ Favorite'}</Button>
              <Button onClick={() => void app.setPref('layout', 'hidden:' + camera.key, !hidden)}>{hidden ? 'Show' : 'Hide'}</Button>
              <Button disabled={i === 0} onClick={() => void move(i, -1)}>↑ Move</Button>
              <Button disabled={i + 1 >= ordered.length} onClick={() => void move(i, 1)}>↓ Move</Button>
            </div>
          </div>
        )
      })}
      <Button primary onClick={done}>Done</Button>
    </div>
  )
}

export function Refresh(props: { from?: 'settings' }): React.JSX.Element {
  const app = useApp()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const leave = (): void => app.go(props.from === 'settings' ? { name: 'settings' } : { name: 'grid' })
  useEffect(() => {
    let active = true
    setError('')
    api.refreshCameras().then(found => {
      if (!active) return
      app.setAllCameras(found); app.setGridPage(0); app.setSelected('')
      leave()
      if (props.from === 'settings') window.setTimeout(() => app.setStatus(`${found.length} cameras found.`), 0)
    }, e => { if (active) setError(message(e)) })
    return () => { active = false }
  }, [attempt]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="page">
      <Heading title="Refreshing cameras" status={error || 'Checking your Vivint account for new cameras…'} back={{ label: 'Cancel', onClick: leave }} />
      {!error && <div style={{ display: 'flex', justifyContent: 'center', padding: 30 }}><Spinner /></div>}
      <div className="stack" style={{ maxWidth: 420 }}>
        {error && <Button primary onClick={() => setAttempt(a => a + 1)}>Try again</Button>}
        <Button onClick={leave}>Cancel</Button>
      </div>
    </div>
  )
}
