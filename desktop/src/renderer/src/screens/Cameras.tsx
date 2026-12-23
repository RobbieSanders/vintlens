import { useEffect, useMemo, useRef, useState } from 'react'
import { api, message } from '../api'
import { Button, ChoiceDialog, Heading, Section, SourceTag, Spinner, useNow } from '../components/ui'
import { activeFrameSource, saveSnapshot } from '../components/snapshot'
import { Icon } from '../components/Icon'
import { markIcon } from '../icons'
import { LiveVideo } from '../media/LiveVideo'
import { bool, filteredCameras, hasMultipleSources, num, orderCameras, sourceFilterLabel, useApp } from '../state'
import type { CameraView, SourceStatus, SourceSummary } from '../../../shared/types'

/** Drag-and-drop wiring the dashboard hands to each tile (absent when reordering isn't allowed). */
interface TileDrag {
  dragging: boolean
  dropLabel: string
  recentlyDragged: () => boolean
  onDragStart: (e: React.DragEvent) => void
  onDragEnd: () => void
  onDragOver: (e: React.DragEvent) => void
  onDragLeave: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
}
const DRAG_MIME = 'application/x-argusview-camera'

/** Builds a compact off-screen canvas preview so dragging a large Spotlight tile doesn't obscure the side rail. */
function buildDragGhost(tileEl: HTMLElement, label: string, width: number, height: number): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.style.position = 'fixed'
  canvas.style.left = '-9999px'
  canvas.style.top = '-9999px'
  canvas.style.pointerEvents = 'none'
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const r = 12
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(0, 0, width, height, r)
  ctx.clip()
  ctx.fillStyle = '#0b1420'
  ctx.fillRect(0, 0, width, height)
  const src = activeFrameSource(tileEl) ?? tileEl.querySelector<HTMLImageElement>('img.live-video')
  if (src) {
    const sw = src instanceof HTMLVideoElement ? src.videoWidth : src instanceof HTMLCanvasElement ? src.width : src.naturalWidth
    const sh = src instanceof HTMLVideoElement ? src.videoHeight : src instanceof HTMLCanvasElement ? src.height : src.naturalHeight
    if (sw > 0 && sh > 0) {
      const scale = Math.max(width / sw, height / sh)
      const dw = sw * scale
      const dh = sh * scale
      try { ctx.drawImage(src, (width - dw) / 2, (height - dh) / 2, dw, dh) } catch { /* fallback to dark card */ }
    }
  }
  const grad = ctx.createLinearGradient(0, height - 48, 0, height)
  grad.addColorStop(0, 'rgba(7, 13, 21, 0)')
  grad.addColorStop(1, 'rgba(7, 13, 21, 0.88)')
  ctx.fillStyle = grad
  ctx.fillRect(0, height - 48, width, 48)
  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif'
  ctx.fillStyle = '#f2f7fc'
  ctx.textBaseline = 'bottom'
  ctx.fillText(label, 12, height - 10, width - 24)
  ctx.restore()
  ctx.strokeStyle = 'rgba(122, 198, 255, 0.85)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.roundRect(1, 1, width - 2, height - 2, r - 1)
  ctx.stroke()
  return canvas
}

/** Scrollable Spotlight side rail with top/bottom edge fades, "more" pills, and viewport-aware streaming. */
function SpotlightRail(props: {
  cameras: CameraView[]
  renderTile: (camera: CameraView, local: number, inView: boolean) => React.JSX.Element
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const frame = useRef(0)
  const [edges, setEdges] = useState({ up: false, down: false, above: 0, below: 0 })
  const [inView, setInView] = useState<ReadonlySet<string>>(() => new Set())
  const leaveTimers = useRef(new Map<string, number>())
  const count = props.cameras.length
  const camKeys = props.cameras.map(c => c.key).join('|')

  const measure = (): void => {
    frame.current = 0
    const el = ref.current
    if (!el) return
    const up = el.scrollTop > 6
    const down = el.scrollTop + el.clientHeight < el.scrollHeight - 6
    const first = el.firstElementChild as HTMLElement | null
    const step = first ? first.offsetHeight + 10 : 0
    const above = up && step ? Math.ceil((el.scrollTop - 6) / step) : 0
    const below = down && step ? Math.ceil((el.scrollHeight - el.scrollTop - el.clientHeight - 6) / step) : 0
    setEdges(prev => (prev.up === up && prev.down === down && prev.above === above && prev.below === below ? prev : { up, down, above, below }))
  }
  const schedule = (): void => { if (!frame.current) frame.current = requestAnimationFrame(measure) }

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.addEventListener('scroll', schedule, { passive: true })
    const ro = new ResizeObserver(schedule)
    ro.observe(el)
    schedule()
    return () => {
      el.removeEventListener('scroll', schedule)
      ro.disconnect()
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [])
  useEffect(() => { schedule() }, [count])

  // Only stream tiles actually visible inside the rail viewport. Off-screen tiles stay paused on
  // their last frame with zero FFmpeg/network/decode overhead until scrolled into view.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const timers = leaveTimers.current
    const io = new IntersectionObserver(entries => {
      const entering: string[] = []
      for (const entry of entries) {
        const key = (entry.target as HTMLElement).dataset.camKey
        if (!key) continue
        if (entry.isIntersecting) {
          const pending = timers.get(key)
          if (pending !== undefined) { window.clearTimeout(pending); timers.delete(key) }
          entering.push(key)
        } else if (!timers.has(key)) {
          // Short grace delay prevents thrashing connections during quick scroll bounces.
          timers.set(key, window.setTimeout(() => {
            timers.delete(key)
            setInView(prev => {
              if (!prev.has(key)) return prev
              const next = new Set(prev)
              next.delete(key)
              return next
            })
          }, 450))
        }
      }
      if (entering.length) {
        setInView(prev => {
          if (entering.every(k => prev.has(k))) return prev
          const next = new Set(prev)
          for (const k of entering) next.add(k)
          return next
        })
      }
    }, { root: el, threshold: 0.08 })
    for (const child of el.children) {
      if ((child as HTMLElement).dataset.camKey) io.observe(child)
    }
    return () => {
      io.disconnect()
      for (const id of timers.values()) window.clearTimeout(id)
      timers.clear()
    }
  }, [camKeys])

  const nudge = (dir: 1 | -1): void => {
    const el = ref.current
    if (!el) return
    const first = el.firstElementChild as HTMLElement | null
    const step = first ? first.offsetHeight + 10 : el.clientHeight * 0.8
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ top: dir * step, behavior: reduce ? 'auto' : 'smooth' })
  }

  return (
    <div className="spotlight-rail-wrap">
      <div className="spotlight-rail" ref={ref}>
        {props.cameras.map((camera, idx) => props.renderTile(camera, idx + 1, inView.has(camera.key)))}
      </div>
      <div className={`rail-fade top${edges.up ? ' on' : ''}`} aria-hidden="true" />
      <div className={`rail-fade bottom${edges.down ? ' on' : ''}`} aria-hidden="true" />
      <button type="button" className={`rail-cue top${edges.up ? ' on' : ''}`} tabIndex={edges.up ? 0 : -1} aria-hidden={!edges.up}
        onClick={() => nudge(-1)} title="Scroll the camera rail up">
        <Icon name="chevronUp" size={14} />More above{edges.above > 0 && <span className="rail-cue-count">· {edges.above}</span>}
      </button>
      <button type="button" className={`rail-cue bottom${edges.down ? ' on' : ''}`} tabIndex={edges.down ? 0 : -1} aria-hidden={!edges.down}
        onClick={() => nudge(1)} title="Scroll the camera rail down">
        <Icon name="chevronDown" size={14} />More below{edges.below > 0 && <span className="rail-cue-count">· {edges.below}</span>}
      </button>
    </div>
  )
}

function Tile(props: {
  camera: CameraView; local: number; selected: boolean; audioOn: boolean;
  inView?: boolean;
  showSource?: boolean; alertKind?: string; snoozedUntil?: number; isSpotlightMain?: boolean; canSpotlight?: boolean; onSpotlight?: () => void;
  onToggleAudio: () => void; onSnapshot: (source: HTMLVideoElement | HTMLCanvasElement | null) => void;
  onPopout: () => void; onOpen: (fullscreen: boolean) => void;
  onOptions: (source: HTMLVideoElement | HTMLCanvasElement | null, sleeping: boolean) => void; onTiming: (m: string) => void
  drag?: TileDrag
  /** Bumped by the dashboard (right-click › Reconnect camera) to restart this tile's stream. */
  reconnectSignal?: number
}): React.JSX.Element {
  const app = useApp()
  const frame = useRef<HTMLDivElement>(null)
  const [caption, setCaption] = useState<{ text: string; visible: boolean }>({ text: 'Connecting…', visible: true })
  // Remounting LiveVideo restarts the stream from scratch (fresh attempt counter, new connection).
  const [retryEpoch, setRetryEpoch] = useState(0)
  const reconnect = (): void => { setCaption({ text: 'Reconnecting…', visible: true }); setRetryEpoch(n => n + 1) }
  const firstSignal = useRef(props.reconnectSignal ?? 0)
  useEffect(() => {
    if ((props.reconnectSignal ?? 0) !== firstSignal.current) { firstSignal.current = props.reconnectSignal ?? 0; reconnect() }
  }, [props.reconnectSignal]) // eslint-disable-line react-hooks/exhaustive-deps
  const [live, setLive] = useState(false)
  const clickTimer = useRef<number | null>(null)
  const favorite = bool(app.prefs.layout, 'favorite:' + props.camera.key, false)
  const source = (): HTMLVideoElement | HTMLCanvasElement | null => activeFrameSource(frame.current)
  // Single click opens the camera; double click opens it full screen.
  const click = (): void => {
    if (clickTimer.current || props.drag?.recentlyDragged()) return
    clickTimer.current = window.setTimeout(() => { clickTimer.current = null; props.onOpen(false) }, 230)
  }
  const doubleClick = (): void => {
    if (props.drag?.recentlyDragged()) return
    if (clickTimer.current) { window.clearTimeout(clickTimer.current); clickTimer.current = null }
    props.onOpen(true)
  }
  useEffect(() => () => { if (clickTimer.current) window.clearTimeout(clickTimer.current) }, [])
  const stop = (e: React.MouseEvent): void => { e.stopPropagation() }

  // On-demand (battery / cloud) cameras sleep on the grid and show throttled stills instead of streaming 24/7.
  const onDemand = !props.camera.capabilities.continuousStream
  const sleepSeconds = Math.max(30, num(app.prefs.app, 'onDemandSleepSeconds', 120))
  const [awake, setAwake] = useState(!onDemand)
  const [remaining, setRemaining] = useState(sleepSeconds)
  const [snap, setSnap] = useState<{ image: string | null; capturedAt: number } | null>(null)
  const [snapBusy, setSnapBusy] = useState(false)
  const mounted = useRef(true)
  const forceNextSnap = useRef(false)
  const snapGen = useRef(0)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const sleeping = onDemand && !awake
  const loadSnapshot = (force: boolean): void => {
    const gen = ++snapGen.current
    setSnapBusy(true)
    api.cameraSnapshot(props.camera.key, force).then(r => {
      if (!mounted.current) return
      // Never replace a newer still with an older cached one (forced and cached requests can race).
      setSnap(prev => (r.image && (!prev?.image || r.capturedAt >= prev.capturedAt) ? { image: r.image, capturedAt: r.capturedAt } : prev ?? { image: null, capturedAt: r.capturedAt }))
    }, () => {}).finally(() => { if (mounted.current && gen === snapGen.current) setSnapBusy(false) })
  }
  const isVisible = props.inView !== false
  useEffect(() => { if (!isVisible) setLive(false) }, [isVisible])
  useEffect(() => {
    if (!sleeping || !app.windowVisible || !isVisible) return
    const force = forceNextSnap.current
    forceNextSnap.current = false
    loadSnapshot(force)
    const t = window.setInterval(() => loadSnapshot(false), 60000)
    return () => window.clearInterval(t)
  }, [sleeping, app.windowVisible, isVisible, props.camera.key]) // eslint-disable-line react-hooks/exhaustive-deps
  // Motion / doorbell alerts wake the camera automatically.
  useEffect(() => { if (onDemand && props.alertKind) { setRemaining(sleepSeconds); setAwake(true) } }, [onDemand, props.alertKind, sleepSeconds])
  const wake = (): void => { setRemaining(sleepSeconds); setAwake(true) }
  const sleep = (): void => { forceNextSnap.current = true; setAwake(false); setLive(false); setCaption({ text: '', visible: false }) }
  useEffect(() => {
    if (!onDemand || !awake) return
    setRemaining(sleepSeconds)
    const t = window.setInterval(() => setRemaining(r => Math.max(0, r - 1)), 1000)
    return () => window.clearInterval(t)
  }, [onDemand, awake, sleepSeconds])
  useEffect(() => { if (onDemand && awake && remaining <= 0) sleep() }, [remaining]) // eslint-disable-line react-hooks/exhaustive-deps
  const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  const snapTime = snap?.capturedAt ? new Date(snap.capturedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''
  const focusPersistTimer = useRef<number | null>(null)
  useEffect(() => () => { if (focusPersistTimer.current) window.clearTimeout(focusPersistTimer.current) }, [])

  const drag = props.drag
  const dragHint = drag ? ' · drag to reorder' : ''
  const failed = !sleeping && caption.visible && !!caption.text && /unavailable|offline|failed/i.test(caption.text)
  return (
    <div data-cam-key={props.camera.key} className={`tile glass${props.selected ? ' selected' : ''}${props.alertKind ? ' alerting' : ''}${props.isSpotlightMain ? ' spotlight-main' : ''}${sleeping ? ' sleeping' : ''}${drag?.dragging ? ' dragging' : ''}${drag?.dropLabel ? ' drop-target' : ''}`} tabIndex={0} role="button" aria-label={`${props.camera.name} camera${props.showSource ? ` · ${props.camera.sourceName}` : ''}${sleeping ? ' · On-demand, sleeping' : ''}`}
      title={sleeping ? `Click to wake live video · double-click for full screen${dragHint} · right-click for more` : `Click to open · double-click for full screen${dragHint} · right-click for more`}
      draggable={!!drag} onDragStart={drag?.onDragStart} onDragEnd={drag?.onDragEnd} onDragOver={drag?.onDragOver} onDragLeave={drag?.onDragLeave} onDrop={drag?.onDrop}
      onClick={sleeping ? () => { if (clickTimer.current || drag?.recentlyDragged()) return; clickTimer.current = window.setTimeout(() => { clickTimer.current = null; wake() }, 230) } : click}
      onDoubleClick={doubleClick} onContextMenu={e => { e.preventDefault(); props.onOptions(source(), sleeping) }}
      onFocus={() => {
        if (app.selected !== props.camera.key) {
          app.setSelected(props.camera.key)
          // Debounce lastCamera persistence so rapid Tab/arrow navigation doesn't write camera_layout.json on every focus.
          if (focusPersistTimer.current) window.clearTimeout(focusPersistTimer.current)
          focusPersistTimer.current = window.setTimeout(() => {
            focusPersistTimer.current = null
            void app.setPref('layout', 'lastCamera', props.camera.key)
          }, 400)
        }
      }}
      onKeyDown={e => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter') { if (sleeping && !e.altKey) wake(); else props.onOpen(e.altKey) } if (e.key === 'ContextMenu') props.onOptions(source(), sleeping) }}>
      <div className="frame" ref={frame}>
        {sleeping ? <>
          {snap?.image
            ? <img className="live-video ondemand-still" src={snap.image} alt={`${props.camera.name} snapshot`} draggable={false} />
            : <div className="ondemand-placeholder" aria-hidden="true"><span className="ondemand-glyph">{snapBusy ? '' : <Icon name="camera" size={28} strokeWidth={1.4} />}</span>{snapBusy ? <Spinner /> : <span>Camera sleeping</span>}</div>}
          <div className="ondemand-pill" title="Battery-friendly: this camera streams only when you wake it"><Icon name="battery" size={13} /> {snapTime ? `Snapshot · ${snapTime}` : 'On-demand'}</div>
          <div className="ondemand-center" onClick={stop} onDoubleClick={stop}>
            <button type="button" className="ondemand-wake" onClick={wake} title="Start live video for this camera"><Icon name="play" size={14} /> Wake live</button>
          </div>
        </> : <LiveVideo key={retryEpoch} camera={props.camera} hd={false} audio={props.audioOn} mode="grid" transcode={app.transcode} paused={!app.windowVisible || !isVisible} delayMs={props.local * 25}
          onLabel={(text, visible) => { setCaption({ text, visible }); if (visible && text) setLive(false) }} onTiming={props.onTiming}
          onFirstFrame={d => {
            setLive(true)
            props.onTiming((d.confirmed ? `First frame observed · ${d.attemptMs} ms · Attempt ${d.attempt + 1}` : `Video output ready (frame statistics unavailable) · ${d.attemptMs} ms`) + (d.source ? ` · ${d.source}` : ''))
          }} />}
        {!sleeping && isVisible && caption.visible && caption.text && (failed
          ? <div className="caption failed" role="status">
            <span className="caption-text"><Icon name="alert" size={13} />{caption.text.replace(/\s*·\s*Open camera to retry$/i, '')}</span>
            <button type="button" className="tile-retry" title={`Reconnect ${props.camera.name}`}
              onClick={e => { e.stopPropagation(); reconnect() }} onDoubleClick={stop}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation() }}>
              <Icon name="refresh" size={12} />Retry
            </button>
          </div>
          : <div className="caption">{caption.text}</div>)}
        {onDemand && awake && (
          <div className="ondemand-awake" onClick={stop} onDoubleClick={stop}>
            <span className="ondemand-timer" title="Returns to battery-saving snapshot mode automatically">Live · {clock(remaining)}</span>
            <button type="button" className="ondemand-sleep" onClick={sleep} title="Stop live video and return to snapshots">Sleep</button>
          </div>
        )}
        {props.alertKind && <div className="tile-alert-pill"><span className="pill-dot" aria-hidden="true" />{props.alertKind}</div>}
        {!props.alertKind && props.snoozedUntil && props.snoozedUntil > Date.now() && (
          <div className="tile-snooze-pill"><Icon name="bellOff" size={12} /> Snoozed until {new Date(props.snoozedUntil).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</div>
        )}
        <div className="tile-actions" onClick={stop} onDoubleClick={stop}>
          {props.canSpotlight && !props.isSpotlightMain && (
            <button type="button" className="tile-btn" title="Move to Spotlight" onClick={props.onSpotlight}><Icon name="expand" size={14} /></button>
          )}
          {props.camera.capabilities.audio && <button type="button" className={`tile-btn${props.audioOn ? ' on' : ''}`} title={props.audioOn ? 'Mute tile audio' : 'Listen to this camera'} onClick={props.onToggleAudio}><Icon name={props.audioOn ? 'volume' : 'volumeOff'} size={14} /></button>}
          {sleeping && <button type="button" className={`tile-btn${snapBusy ? ' busy' : ''}`} title="Refresh snapshot now" disabled={snapBusy} onClick={() => loadSnapshot(true)}><Icon name="refresh" size={14} /></button>}
          {!sleeping && <button type="button" className="tile-btn" title="Save snapshot" onClick={() => props.onSnapshot(source())}><Icon name="snapshot" size={14} /></button>}
          <button type="button" className="tile-btn" title="Pop out (always on top)" onClick={props.onPopout}><Icon name="popout" size={14} /></button>
          <button type="button" className="tile-btn" title="Open full screen" onClick={() => props.onOpen(true)}><Icon name="fullscreen" size={14} /></button>
        </div>
        {drag?.dropLabel && <div className="tile-drop-hint" aria-hidden="true"><span><Icon name={props.isSpotlightMain ? 'expand' : 'grid'} size={15} />{drag.dropLabel}</span></div>}
      </div>
      <div className="name">
        <span className={`live-dot${live ? ' on' : ''}`} aria-hidden="true" />
        {favorite && <Icon name="star" size={13} className="tile-fav" />}
        <span className="tile-label">{props.camera.name}</span>
        {props.audioOn && <span className="tile-badge">Audio</span>}
        {props.showSource && <SourceTag name={props.camera.sourceName} providerId={props.camera.providerId} />}
      </div>
    </div>
  )
}

export function RenewBanner(): React.JSX.Element | null {
  const app = useApp()
  if (app.notificationOnly) return null
  const due = app.sources.filter(s => s.status === 'expired' || s.status === 'expiring')
  if (!due.length) return null
  return <>
    {due.map(s => {
      const days = s.daysRemaining ?? 0
      const text = s.status === 'expired'
        ? `${s.label}’s sign-in has expired. Its cameras and alerts are paused until you renew.`
        : `${s.label}’s sign-in expires in ${Math.max(1, days)} day${days === 1 ? '' : 's'}. Renew it to keep its cameras and alerts working.`
      return (
        <div key={s.instanceId} className={`banner source-banner ${s.status}`} role="status">
          <span><SourceBadge status={s.status} /> {text}</span>
          {canRenew(s) && <Button onClick={() => app.go({ name: 'renew', instanceId: s.instanceId, label: s.label, step: 'login', message: '', returnTo: 'grid' })}>Renew</Button>}
        </div>
      )
    })}
  </>
}

/** Any source with a time-limited sign-in (e.g. a cloud connector plugin) can be renewed in place. */
export const canRenew = (s: SourceSummary): boolean =>
  s.status === 'expiring' || s.status === 'expired' || (typeof s.expiresAt === 'number' && s.expiresAt > 0)

const BADGE: Record<SourceStatus, string> = { connected: 'Connected', expiring: 'Expiring soon', expired: 'Expired', error: 'Error' }
/** High-contrast status pill for a camera source. */
export function SourceBadge(props: { status: SourceStatus }): React.JSX.Element {
  return <span className={`source-badge ${props.status}`}><span className="source-dot" aria-hidden="true" />{BADGE[props.status]}</span>
}

function EmptySources(): React.JSX.Element {
  const app = useApp()
  const none = app.sources.length === 0
  const broken = app.sources.filter(s => s.status === 'expired' || s.status === 'error')
  const first = none && app.allCameras.length === 0
  const title = first ? 'Welcome — let’s add your first camera'
    : broken.length ? `${broken.length === app.sources.length ? 'Your cameras need' : 'A camera connection needs'} attention`
      : 'No cameras found yet'
  const detail = first
    ? 'It only takes a minute. Your cameras show up right here, live, and your PIN keeps them private on this PC.'
    : broken.length
      ? `${broken.map(s => `${s.label} (${s.status === 'expired' ? 'sign-in expired' : s.detail || 'not responding'})`).join(', ')}. Renew or reconnect it to see your cameras again.`
      : 'You’re connected, but no cameras have reported in yet. Check your connections or add another camera.'
  return (
    <div className={`empty-state glass${first ? ' welcome' : ''}`} role="region" aria-label="Cameras">
      <div className="empty-icon" aria-hidden="true"><Icon name={first ? 'camera' : broken.length ? 'alert' : 'signal'} size={28} strokeWidth={1.5} /></div>
      <h3>{title}</h3>
      <p>{detail}</p>
      <div className="action-row">
        <Button primary autoFocus onClick={() => app.openSettings('Sources', undefined, first ? { focused: true } : undefined)}>{first ? <>Add your first camera <Icon name="chevronRight" size={15} /></> : broken.length ? 'Fix connection' : 'Open camera sources'}</Button>
      </div>
      {first && <div className="empty-pills" aria-label="Works with">
        <span className="empty-pill">Local IP &amp; ONVIF cameras</span>
        <span className="empty-pill">Home Assistant / Frigate / go2rtc</span>
        <span className="empty-pill">Community plugins</span>
      </div>}
      {first && <div className="empty-foot"><Icon name="lock" size={12} /> Read-only camera access · protected by your PIN</div>}
    </div>
  )
}

export function UpdateBanner(props: { global?: boolean } = {}): React.JSX.Element | null {
  const app = useApp()
  if (app.notificationOnly || app.updateDismissed) return null
  const u = app.update
  if (!u || !['available', 'downloading', 'ready'].includes(u.state)) return null
  return (
    <div className={props.global ? 'app-update-bar' : undefined}>
      <div className="banner update" role="status">
        <span className="banner-title">
          <Icon name={u.state === 'downloading' ? 'download' : 'sparkles'} size={15} />
          {u.state === 'available' ? `New update available: ArgusView ${u.version}`
            : u.state === 'downloading' ? `Downloading ArgusView ${u.version}${typeof u.percent === 'number' ? ` (${u.percent}%)` : ''}…`
            : `ArgusView ${u.version} is ready to install!`}
        </span>
        <div className="banner-actions">
          {u.state === 'available' && <Button className="update-btn" onClick={() => void api.downloadUpdate()}>Download update</Button>}
          {u.state === 'ready' && <Button className="update-btn" onClick={() => void api.installUpdate()}>Restart to update</Button>}
          {u.state !== 'downloading' && <Button onClick={app.dismissUpdate}>Later</Button>}
        </div>
      </div>
    </div>
  )
}

export function Grid(): React.JSX.Element {
  const app = useApp()
  const { sourceFilter } = app
  const cameras = useMemo(() => filteredCameras(app.cameras, sourceFilter), [app.cameras, sourceFilter])
  const filterLabel = sourceFilter ? sourceFilterLabel(app, sourceFilter) : ''
  const layoutMode = num(app.prefs.layout, 'layout', 5)
  const isSpotlight = layoutMode === 5 && cameras.length >= 2 && !bool(app.prefs.alerts, 'lowMemory', false)
  const capacity = app.capacity()
  const pages = Math.max(1, Math.ceil(cameras.length / capacity))
  const page = Math.max(0, Math.min(app.gridPage, pages - 1))
  const [options, setOptions] = useState<{ camera: CameraView; source: HTMLVideoElement | HTMLCanvasElement | null; sleeping: boolean } | null>(null)
  // Per-camera reconnect requests from the tile menu; each bump restarts that tile's stream.
  const [reconnects, setReconnects] = useState<Record<string, number>>({})
  const reconnectCam = (key: string): void => setReconnects(r => ({ ...r, [key]: (r[key] ?? 0) + 1 }))
  const [audioKey, setAudioKey] = useState<string>('')
  useEffect(() => { setAudioKey('') }, [page, sourceFilter])
  const { patrolPaused, setPatrolPaused } = app
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [overKey, setOverKey] = useState<string | null>(null)
  const dragEndedAt = useRef(0)
  const openedAt = useRef(performance.now())
  const timings = useRef(new Map<string, string>())
  const nowMs = useNow(15000)
  const snoozeUntil = num(app.prefs.alerts, 'snoozeUntil', 0)
  const snoozed = snoozeUntil > nowMs
  const patrolSec = num(app.prefs.layout, 'patrolSeconds', 0)
  const savedSpot = typeof app.prefs.layout.spotlightCamera === 'string' ? app.prefs.layout.spotlightCamera : ''
  const camSnoozeFor = (key: string): number => { const u = num(app.prefs.alerts, 'snoozeCam:' + key, 0); return u > nowMs ? u : 0 }
  const multiSource = hasMultipleSources(app)

  const { setPref, setGridPage } = app
  useEffect(() => { if (page !== app.gridPage) setGridPage(page) }, [page, app.gridPage, setGridPage])
  useEffect(() => {
    void api.putDiagnostic('gridTiming', 'Connecting dashboard cameras')
    void app.loadOverview(false)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-promote alerting camera to Spotlight when a real alert arrives on the open dashboard.
  const alertMatchKey = app.recentAlert
    ? (cameras.find(c => (app.recentAlert!.cameraKey && c.key === app.recentAlert!.cameraKey) || c.name.toLowerCase() === app.recentAlert!.camera.toLowerCase())?.key ?? '')
    : ''
  // Picking a Spotlight camera by hand (tile click, drag, or Sources picker) wins over the currently promoted alert.
  const [overriddenAlert, setOverriddenAlert] = useState<object | null>(null)
  // Patrol rotates Spotlight in memory so automatic cycling does not write camera_layout.json every 10-30s.
  const [patrolSpot, setPatrolSpot] = useState('')
  const prevSavedSpot = useRef(savedSpot)
  useEffect(() => {
    if (savedSpot !== prevSavedSpot.current) {
      prevSavedSpot.current = savedSpot
      setPatrolSpot('')
      if (app.recentAlert) setOverriddenAlert(app.recentAlert)
    }
  }, [savedSpot, app.recentAlert])
  useEffect(() => { if (!patrolSec) setPatrolSpot('') }, [patrolSec])
  const promoteKey = app.recentAlert && app.recentAlert !== overriddenAlert ? alertMatchKey : ''
  const activeSpot = patrolSpot && cameras.some(c => c.key === patrolSpot) ? patrolSpot : savedSpot
  const spotlightKey = isSpotlight
    ? (promoteKey || (cameras.some(c => c.key === activeSpot) ? activeSpot : cameras[0]?.key ?? ''))
    : ''
  const spotlight = (camera: CameraView): void => {
    setOverriddenAlert(app.recentAlert)
    setPatrolSpot('')
    app.setSelected(camera.key)
    void setPref('layout', 'spotlightCamera', camera.key)
  }
  const sideCams = isSpotlight ? cameras.filter(c => c.key !== spotlightKey) : []

  // Camera Patrol / Auto-Cycle mode (pages or Spotlight rotation — stays active even while Quick panel is open).
  useEffect(() => {
    if (!patrolSec || patrolPaused || options || !app.windowVisible || cameras.length < 2) return
    const timer = window.setInterval(() => {
      if (isSpotlight) {
        const idx = Math.max(0, cameras.findIndex(c => c.key === spotlightKey))
        const next = cameras[(idx + 1) % cameras.length]
        if (next) setPatrolSpot(next.key)
      } else if (pages > 1) {
        setGridPage((page + 1) % pages)
      }
    }, patrolSec * 1000)
    return () => window.clearInterval(timer)
  }, [patrolSec, patrolPaused, options, app.windowVisible, cameras, isSpotlight, spotlightKey, pages, page, setGridPage])

  const report = (camera: CameraView, text: string): void => {
    timings.current.set(camera.name, text)
    void api.putDiagnostic('gridTiming', [...timings.current].map(([k, v]) => `${k}: ${v}`).join('\n'))
  }
  // Dashboard tiles stream SD, so opening a camera in SD reuses the warm connection instantly.
  const open = (camera: CameraView, fullscreen: boolean): void => { app.setSelected(camera.key); app.showSingle(camera, app.preferredHd(camera), 'grid', fullscreen) }
  let visible = cameras.slice(page * capacity, page * capacity + capacity)
  if (isSpotlight && spotlightKey) {
    const spotCam = cameras.find(c => c.key === spotlightKey)
    if (spotCam) visible = [spotCam, ...sideCams]
  }
  const gridClass = isSpotlight
    ? visible.length === 2 ? 'spotlight spot-2' : visible.length === 3 ? 'spotlight spot-3' : visible.length === 4 ? 'spotlight' : visible.length === 5 ? 'spotlight spot-5' : 'spotlight spot-scroll'
    : visible.length <= 1 ? 'focus'
    : visible.length === 2 ? 'two'
    : visible.length === 3 ? 'three'
    : visible.length === 4 ? 'quad'
    : visible.length === 5 ? 'five'
    : visible.length === 6 ? 'six'
    : visible.length === 7 ? 'seven'
    : visible.length === 8 ? 'eight'
    : 'nine'

  // ── Drag-and-drop reordering, straight on the live dashboard ──
  const canDrag = !app.notificationOnly && cameras.length > 1
  const isFavKey = (key: string): boolean => bool(app.prefs.layout, 'favorite:' + key, false)
  const sameOrderGroup = (a: string, b: string): boolean =>
    (isSpotlight && (a === spotlightKey || b === spotlightKey)) || isFavKey(a) === isFavKey(b)
  /** Persist a full camera order (hidden cameras included) and optionally a new Spotlight camera in one write. */
  const persistOrder = (next: CameraView[], spotlight?: string): void => {
    const updates: Record<string, string | number> = {}
    next.forEach((c, i) => { updates['order:' + c.key] = i })
    if (spotlight) updates.spotlightCamera = spotlight
    void app.setPrefsMany('layout', updates)
  }
  const dropCamera = (fromKey: string, toKey: string): void => {
    if (!fromKey || fromKey === toKey) return
    const full = orderCameras(app.allCameras, app.prefs.layout)
    const from = full.findIndex(c => c.key === fromKey), to = full.findIndex(c => c.key === toKey)
    if (from < 0 || to < 0) return
    const next = [...full]
    if (isSpotlight && (fromKey === spotlightKey || toKey === spotlightKey)) {
      // Spotlight swap: the two cameras trade places so the old Spotlight lands exactly where the new one was.
      setOverriddenAlert(app.recentAlert)
      setPatrolSpot('')
      ;[next[from], next[to]] = [next[to], next[from]]
      persistOrder(next, fromKey === spotlightKey ? toKey : fromKey)
      app.toast(`${full[fromKey === spotlightKey ? to : from].name} is now in Spotlight.`)
      return
    }
    if (isFavKey(fromKey) !== isFavKey(toKey)) {
      app.toast('Favorites stay pinned first. Change favorites in Settings › Cameras.')
      return
    }
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    persistOrder(next)
  }
  const tileDrag = (camera: CameraView, isMain: boolean): TileDrag | undefined => canDrag ? {
    dragging: dragKey === camera.key,
    dropLabel: dragKey && overKey === camera.key && dragKey !== camera.key && sameOrderGroup(dragKey, camera.key)
      ? (isSpotlight && isMain ? 'Drop to spotlight' : isSpotlight && dragKey === spotlightKey ? 'Drop to swap with Spotlight' : 'Drop to move here')
      : '',
    recentlyDragged: () => !!dragKey || performance.now() - dragEndedAt.current < 350,
    onDragStart: e => {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData(DRAG_MIME, camera.key)
      e.dataTransfer.setData('text/plain', camera.name)
      const tileEl = e.currentTarget as HTMLElement
      if (isMain || tileEl.offsetWidth > 440) {
        const gridEl = tileEl.closest('.grid')
        const sideEl = gridEl?.querySelector<HTMLElement>('.tile:not(.spotlight-main)') ?? null
        const w = sideEl && sideEl.offsetWidth > 0 ? Math.round(Math.max(280, Math.min(440, sideEl.offsetWidth * 1.15))) : 360
        const h = sideEl && sideEl.offsetHeight > 0 ? Math.round(Math.max(158, Math.min(250, sideEl.offsetHeight * 1.15))) : Math.round(w * 9 / 16)
        const ghost = buildDragGhost(tileEl, camera.name, w, h)
        if (ghost) {
          document.body.appendChild(ghost)
          e.dataTransfer.setDragImage(ghost, Math.round(w / 2), Math.round(h / 2))
          window.requestAnimationFrame(() => ghost.remove())
        }
      }
      setDragKey(camera.key)
    },
    onDragEnd: () => { dragEndedAt.current = performance.now(); setDragKey(null); setOverKey(null) },
    onDragOver: e => {
      if (!dragKey) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (overKey !== camera.key) setOverKey(camera.key)
    },
    onDragLeave: e => {
      const next = e.relatedTarget as Node | null
      if (!next || !(e.currentTarget as HTMLElement).contains(next)) setOverKey(k => (k === camera.key ? null : k))
    },
    onDrop: e => {
      e.preventDefault()
      const from = e.dataTransfer.getData(DRAG_MIME) || dragKey || ''
      dragEndedAt.current = performance.now()
      setDragKey(null); setOverKey(null)
      dropCamera(from, camera.key)
    }
  } : undefined

  const quickSnooze = (mins: number): void => {
    void api.snoozeAlerts(mins).then(() => api.prefs()).then(p => {
      app.setPrefs(p)
      app.toast(mins > 0 ? `Alerts snoozed for ${mins >= 60 ? `${mins / 60}h` : `${mins}m`}.` : 'Alerts resumed.')
    })
  }
  const quickSnoozeCam = (camera: CameraView, mins: number): void => {
    void api.snoozeCamera(camera.key, mins).then(p => {
      app.setPrefs(p)
      app.toast(mins > 0 ? `Snoozed ${camera.name} alerts for ${mins} minutes.` : `Resumed ${camera.name} alerts.`)
    })
  }

  return (
    <div className="page">
      {app.notificationOnly && app.status && <div className="status" role="status">{app.status}</div>}
      <RenewBanner />
      {snoozed && (
        <div className="banner info" role="status">
          <span>Alerts are snoozed until {new Date(snoozeUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.</span>
          <Button onClick={() => quickSnooze(0)}>Resume alerts</Button>
        </div>
      )}
      {(patrolSec > 0 || audioKey || sourceFilter || (pages > 1 && !isSpotlight)) && (
        <div className="dash-subbar">
          {sourceFilter && (
            <div className="filter-chip" role="status" aria-label={`Filtered to ${filterLabel}`}>
              <span className="filter-chip-label"><Icon name="filter" size={13} />Filtered: <b title={filterLabel}>{filterLabel}</b>
                <span className="filter-chip-count">{cameras.length} of {app.cameras.length}</span></span>
              <button type="button" className="filter-chip-clear" onClick={() => app.setSourceFilter(null)} title="Show every camera on the dashboard">
                Show all<Icon name="x" size={12} />
              </button>
            </div>
          )}
          {patrolSec > 0 && (
            <button type="button" className={`cmd small${patrolPaused ? '' : ' on'}`} onClick={() => setPatrolPaused(p => !p)} title="Click to pause or resume Camera Patrol">
              <Icon name={patrolPaused ? 'pause' : 'refresh'} size={14} /><span>Patrol {patrolPaused ? 'paused' : `· ${patrolSec}s`}</span>
            </button>
          )}
          {audioKey && <button type="button" className="cmd small" onClick={() => setAudioKey('')} title="Mute dashboard audio"><Icon name="volumeOff" size={14} /><span>Mute audio</span></button>}
          {pages > 1 && !isSpotlight && (
            <div className="cmd-pager">
              <button type="button" className="cmd small" disabled={page === 0} onClick={() => app.setGridPage(page - 1)} title="Previous page"><Icon name="chevronLeft" size={14} /><span>Previous</span></button>
              <span className="cmd-page">{page + 1} / {pages}</span>
              <button type="button" className="cmd small" disabled={page + 1 >= pages} onClick={() => app.setGridPage(page + 1)} title="Next page"><span>Next</span><Icon name="chevronRight" size={14} /></button>
            </div>
          )}
        </div>
      )}
      {visible.length > 0 && (
        <div className="dash-body">
          {isSpotlight && visible.length >= 6 ? (
            <div className={`grid spotlight spot-scroll${dragKey ? ' drag-active' : ''}`} key={`${page}:spot-scroll`}>
              {(() => {
                const renderTile = (camera: CameraView, local: number, tileInView = true): React.JSX.Element => (
                  <Tile key={camera.key} camera={camera} local={local} selected={app.selected === camera.key}
                    inView={tileInView}
                    audioOn={audioKey === camera.key && camera.capabilities.audio} showSource={multiSource}
                    alertKind={alertMatchKey === camera.key ? app.recentAlert?.kind : undefined}
                    snoozedUntil={camSnoozeFor(camera.key)}
                    isSpotlightMain={local === 0}
                    canSpotlight={true}
                    onSpotlight={() => spotlight(camera)}
                    drag={tileDrag(camera, local === 0)}
                    reconnectSignal={reconnects[camera.key]}
                    onToggleAudio={() => setAudioKey(prev => (prev === camera.key ? '' : camera.key))}
                    onSnapshot={src => { void saveSnapshot(src, camera.name).then(app.setStatus) }}
                    onPopout={() => { api.popout(camera.key, app.preferredHd(camera)).catch(e => app.setStatus(message(e))) }}
                    onOpen={fullscreen => open(camera, fullscreen)} onOptions={(source, sleeping) => setOptions({ camera, source, sleeping })}
                    onTiming={text => report(camera, text.startsWith('First frame') ? text : `${text} · ${Math.round(performance.now() - openedAt.current)} ms since dashboard opened`)} />
                )
                return (
                  <>
                    {renderTile(visible[0], 0, true)}
                    <SpotlightRail cameras={visible.slice(1)} renderTile={renderTile} />
                  </>
                )
              })()}
            </div>
          ) : (
            <div className={`grid ${gridClass}${dragKey ? ' drag-active' : ''}`} key={`${page}:grid`}>
              {visible.map((camera, local) => (
                <Tile key={camera.key} camera={camera} local={local} selected={app.selected === camera.key}
                  audioOn={audioKey === camera.key && camera.capabilities.audio} showSource={multiSource}
                  alertKind={alertMatchKey === camera.key ? app.recentAlert?.kind : undefined}
                  snoozedUntil={camSnoozeFor(camera.key)}
                  isSpotlightMain={isSpotlight && local === 0}
                  canSpotlight={isSpotlight}
                  onSpotlight={() => spotlight(camera)}
                  drag={tileDrag(camera, isSpotlight && local === 0)}
                  reconnectSignal={reconnects[camera.key]}
                  onToggleAudio={() => setAudioKey(prev => (prev === camera.key ? '' : camera.key))}
                  onSnapshot={src => { void saveSnapshot(src, camera.name).then(app.setStatus) }}
                  onPopout={() => { api.popout(camera.key, app.preferredHd(camera)).catch(e => app.setStatus(message(e))) }}
                  onOpen={fullscreen => open(camera, fullscreen)} onOptions={(source, sleeping) => setOptions({ camera, source, sleeping })}
                  onTiming={text => report(camera, text.startsWith('First frame') ? text : `${text} · ${Math.round(performance.now() - openedAt.current)} ms since dashboard opened`)} />
              ))}
            </div>
          )}
        </div>
      )}
      {app.allCameras.length === 0 && <EmptySources />}
      {app.allCameras.length > 0 && app.cameras.length === 0 && <div className="hint">All your cameras are hidden from the dashboard. Show them again from <button type="button" className="link-btn" onClick={() => app.openSettings('Cameras')}><b>Organize cameras in Settings</b></button>.</div>}
      {options && <ChoiceDialog title={options.camera.name}
        options={[
          ...(options.camera.qualities.includes('HD') ? ['Open HD'] : []),
          ...(options.camera.qualities.includes('SD') || !options.camera.qualities.includes('HD') ? ['Open SD'] : []),
          'Open full screen',
          'Pop out (always on top)',
          camSnoozeFor(options.camera.key) > 0 ? 'Resume camera alerts' : 'Snooze camera 30m',
          ...(options.source ? ['Save snapshot'] : []),
          ...(!options.sleeping ? ['Reconnect camera'] : []),
          'Refresh camera dashboard'
        ]}
        onClose={() => setOptions(null)}
        onChoose={choice => {
          const { camera, source } = options
          setOptions(null)
          if (choice === 'Reconnect camera') { reconnectCam(camera.key); app.setStatus(`Reconnecting ${camera.name}…`); return }
          if (choice === 'Refresh camera dashboard') { app.go({ name: 'refresh' }); return }
          if (choice === 'Save snapshot') { void saveSnapshot(source, camera.name).then(app.setStatus); return }
          if (choice === 'Snooze camera 30m') { quickSnoozeCam(camera, 30); return }
          if (choice === 'Resume camera alerts') { quickSnoozeCam(camera, 0); return }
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
  const multiSource = hasMultipleSources(app)
  return (
    <div className="page">
      <Heading title="All cameras" status={app.status || `${app.allCameras.length} cameras · Select a camera to view live`} back={{ label: 'Dashboard', onClick: () => app.go({ name: 'grid' }), onMouseEnter: app.prewarmDashboard }} />
      <div className="toolbar">
        <Button onClick={() => app.go({ name: 'refresh' })}>Refresh</Button>
        <Button onClick={() => app.openSettings()}>Settings</Button>
        <Button onClick={() => app.lock('Camera access locked.')}>Lock</Button>
      </div>
      <div className="camera-catalog">
        {orderCameras(app.allCameras, app.prefs.layout).map(c => {
          const hidden = bool(app.prefs.layout, 'hidden:' + c.key, false)
          const favorite = bool(app.prefs.layout, 'favorite:' + c.key, false)
          const openCard = (): void => { void app.setPref('layout', 'lastCamera', c.key); app.setSelected(c.key); app.showSingle(c, app.preferredHd(c), 'list') }
          return (
            <div key={c.key} className="card" tabIndex={0} role="button" aria-label={`${c.name} camera${multiSource ? ` from ${c.sourceName}` : ''}. View live.`}
              onMouseEnter={() => void api.prewarm(c.key, false, app.transcode)}
              onClick={openCard}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCard() } }}>
              <img className="icon glass" src={markIcon} alt="" />
              <div style={{ minWidth: 0 }}>
                <div className="title">{favorite && <Icon name="star" size={13} className="tile-fav" />}{c.name}</div>
                <div className="sub">{multiSource && <SourceTag name={c.sourceName} providerId={c.providerId} />}{hidden ? 'Hidden from dashboard · View live' : 'View live'}</div>
              </div>
              <span className="chev"><Icon name="chevronRight" size={16} /></span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function LayoutCard(props: { count: 0 | 1 | 4 | 5 | 6 | 9; activeCount?: number; title: string; desc: string; selected: boolean; onClick: () => void }): React.JSX.Element {
  if (props.count === 5) {
    return (
      <button type="button" className={`layout-card${props.selected ? ' selected' : ''}`} onClick={props.onClick}>
        <span className="mini-grid spotlight-mini" aria-hidden="true">
          <span className="mini-main" /><span /><span /><span />
        </span>
        <span className="layout-title">{props.title}</span>
        <span className="layout-desc">{props.desc}</span>
      </button>
    )
  }
  const effective = props.count === 0 ? Math.min(9, Math.max(1, props.activeCount ?? 4)) : props.count
  const cols = effective === 1 ? 1 : effective <= 4 ? 2 : 3
  return (
    <button type="button" className={`layout-card${props.selected ? ' selected' : ''}`} onClick={props.onClick}>
      <span className="mini-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }} aria-hidden="true">
        {Array.from({ length: effective }, (_, i) => <span key={i} />)}
      </span>
      <span className="layout-title">{props.title}</span>
      <span className="layout-desc">{props.desc}</span>
    </button>
  )
}

export function Manage(props: { from?: 'settings' }): React.JSX.Element {
  const app = useApp()
  const layout = app.prefs.layout
  const ordered = orderCameras(app.allCameras, layout)
  const shownCount = app.cameras.length
  const current = num(layout, 'layout', 5)
  const [dragKey, setDragKey] = useState<string | null>(null)
  const done = (): void => app.go(props.from === 'settings' ? { name: 'settings' } : { name: 'grid' })
  const isFav = (c: CameraView): boolean => bool(layout, 'favorite:' + c.key, false)
  const favorites = ordered.filter(isFav)
  const others = ordered.filter(c => !isFav(c))
  const multiSource = hasMultipleSources(app)

  const saveGroupOrder = async (group: CameraView[], isFavoritesGroup: boolean): Promise<void> => {
    const merged = isFavoritesGroup ? [...group, ...others] : [...favorites, ...group]
    const updates: Record<string, number> = {}
    for (let i = 0; i < merged.length; i++) updates['order:' + merged[i].key] = i
    await app.setPrefsMany('layout', updates)
  }
  const moveInGroup = async (group: CameraView[], isFavoritesGroup: boolean, index: number, delta: number): Promise<void> => {
    const other = index + delta
    if (other < 0 || other >= group.length) return
    const next = [...group]
    ;[next[index], next[other]] = [next[other], next[index]]
    await saveGroupOrder(next, isFavoritesGroup)
  }
  const dropInGroup = async (group: CameraView[], isFavoritesGroup: boolean, targetKey: string): Promise<void> => {
    if (!dragKey || dragKey === targetKey) return
    const from = group.findIndex(c => c.key === dragKey)
    const to = group.findIndex(c => c.key === targetKey)
    setDragKey(null)
    if (from < 0 || to < 0) return
    const next = [...group]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    await saveGroupOrder(next, isFavoritesGroup)
  }
  const setLayout = (value: number): void => { void app.setPref('layout', 'layout', value); app.setGridPage(0) }

  const renderGroup = (title: string, group: CameraView[], isFavoritesGroup: boolean, offset: number): React.JSX.Element => (
    <div className="settings-card">
      <Section>{title}</Section>
      {group.map((camera, i) => {
        const favorite = isFav(camera), hidden = bool(layout, 'hidden:' + camera.key, false)
        return (
          <div key={camera.key} className={`manage-row${hidden ? ' muted-row' : ''}${dragKey === camera.key ? ' dragging' : ''}`}
            draggable onDragStart={() => setDragKey(camera.key)} onDragEnd={() => setDragKey(null)}
            onDragOver={e => { if (dragKey && group.some(c => c.key === dragKey)) e.preventDefault() }}
            onDrop={e => { e.preventDefault(); void dropInGroup(group, isFavoritesGroup, camera.key) }}>
            <span className="manage-handle" title="Drag to reorder" aria-hidden="true"><Icon name="grip" size={16} /></span>
            <span className="manage-num">{offset + i + 1}</span>
            <div className="manage-info">
              <div className="manage-name">{camera.name}</div>
              <div className="manage-meta">{multiSource && <SourceTag name={camera.sourceName} providerId={camera.providerId} />}{hidden ? 'Hidden from dashboard (still in All cameras)' : favorite ? 'Pinned to top of dashboard' : 'Shown on dashboard'}</div>
            </div>
            <div className="manage-actions">
              <Button className="small" onClick={() => void app.setPref('layout', 'favorite:' + camera.key, !favorite)} title={favorite ? 'Remove from favorites' : 'Pin as favorite'}><Icon name="star" size={13} className={favorite ? 'tile-fav' : undefined} /> Favorite</Button>
              <Button className="small" onClick={() => void app.setPref('layout', 'hidden:' + camera.key, !hidden)} title={hidden ? 'Show on dashboard' : 'Hide from dashboard'}>{hidden ? 'Show' : 'Hide'}</Button>
              <Button className="small" disabled={i === 0} onClick={() => void moveInGroup(group, isFavoritesGroup, i, -1)} title="Move up"><Icon name="chevronDown" size={14} style={{ transform: 'rotate(180deg)' }} /></Button>
              <Button className="small" disabled={i + 1 >= group.length} onClick={() => void moveInGroup(group, isFavoritesGroup, i, 1)} title="Move down"><Icon name="chevronDown" size={14} /></Button>
            </div>
          </div>
        )
      })}
    </div>
  )

  return (
    <div className="page scroll">
      <Heading title="Organize cameras & layout" status={app.status || 'Choose how many cameras appear per page, pin favorites, or drag rows to reorder.'}
        back={{ label: props.from === 'settings' ? 'Settings' : 'Dashboard', onClick: done }}
        actions={<div className="actions"><Button primary onClick={done}>Done</Button></div>} />
      <div className="manage-shell">
        <div className="settings-card">
          <Section>Dashboard grid</Section>
          <div className="layout-cards">
            <LayoutCard count={0} activeCount={shownCount} title="Auto (recommended)" desc={shownCount <= 1 ? 'Fits 1 camera' : `Fits all ${Math.min(9, shownCount)} cleanly`} selected={current === 0} onClick={() => setLayout(0)} />
            <LayoutCard count={5} title="Spotlight (1+3)" desc="1 large + side strip" selected={current === 5} onClick={() => setLayout(5)} />
            <LayoutCard count={1} title="Focus (1)" desc="1 large camera / page" selected={current === 1} onClick={() => setLayout(1)} />
            <LayoutCard count={4} title="Quad (up to 4)" desc="2×2 grid per page" selected={current === 4} onClick={() => setLayout(4)} />
            <LayoutCard count={6} title="Six (up to 6)" desc="3×2 grid per page" selected={current === 6} onClick={() => setLayout(6)} />
            <LayoutCard count={9} title="Large (up to 9)" desc="3×3 grid per page" selected={current === 9} onClick={() => setLayout(9)} />
          </div>
          <div className="hint">You currently have {shownCount} camera{shownCount === 1 ? '' : 's'} shown on the dashboard. Grids adapt to your camera count with no empty placeholder tiles (2 cameras show side-by-side, 5–6 show 3×2, and extra cameras paginate automatically).</div>
        </div>
        {favorites.length > 0 && renderGroup('Favorites (shown first)', favorites, true, 0)}
        {others.length > 0 && renderGroup(favorites.length > 0 ? 'Other cameras' : 'Your cameras', others, false, favorites.length)}
      </div>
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
      <Heading title="Refreshing cameras" status={error || 'Checking your camera sources for new cameras…'} back={{ label: 'Cancel', onClick: leave }} />
      {!error && <div style={{ display: 'flex', justifyContent: 'center', padding: 30 }}><Spinner /></div>}
      <div className="stack" style={{ maxWidth: 420 }}>
        {error && <Button primary onClick={() => setAttempt(a => a + 1)}>Try again</Button>}
        <Button onClick={leave}>Cancel</Button>
      </div>
    </div>
  )
}
