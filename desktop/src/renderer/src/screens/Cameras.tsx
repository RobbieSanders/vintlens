import { useEffect, useRef, useState } from 'react'
import { api, message } from '../api'
import { Button, ChoiceDialog, Heading, Section, SourceTag, Spinner } from '../components/ui'
import { activeFrameSource, saveSnapshot } from '../components/snapshot'
import { Icon } from '../components/Icon'
import { markIcon } from '../icons'
import { LiveVideo } from '../media/LiveVideo'
import { bool, eventTime, hasMultipleSources, num, orderCameras, useApp } from '../state'
import type { CameraView, HistoryView, LocalAiEvent, SourceStatus, SourceSummary } from '../../../shared/types'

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

function Tile(props: {
  camera: CameraView; local: number; selected: boolean; audioOn: boolean;
  showSource?: boolean; alertKind?: string; snoozedUntil?: number; isSpotlightMain?: boolean; canSpotlight?: boolean; onSpotlight?: () => void;
  onToggleAudio: () => void; onSnapshot: (source: HTMLVideoElement | HTMLCanvasElement | null) => void;
  onPopout: () => void; onOpen: (fullscreen: boolean) => void;
  onOptions: (source: HTMLVideoElement | HTMLCanvasElement | null) => void; onTiming: (m: string) => void
  drag?: TileDrag
}): React.JSX.Element {
  const app = useApp()
  const frame = useRef<HTMLDivElement>(null)
  const [caption, setCaption] = useState<{ text: string; visible: boolean }>({ text: 'Connecting…', visible: true })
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
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const sleeping = onDemand && !awake
  const loadSnapshot = (force: boolean): void => {
    setSnapBusy(true)
    api.cameraSnapshot(props.camera.key, force).then(r => {
      if (!mounted.current) return
      // Never replace a newer still with an older cached one (forced and cached requests can race).
      setSnap(prev => (r.image && (!prev?.image || r.capturedAt >= prev.capturedAt) ? { image: r.image, capturedAt: r.capturedAt } : prev ?? { image: null, capturedAt: r.capturedAt }))
    }, () => {}).finally(() => { if (mounted.current) setSnapBusy(false) })
  }
  useEffect(() => {
    if (!sleeping || !app.windowVisible) return
    loadSnapshot(false)
    const t = window.setInterval(() => loadSnapshot(false), 60000)
    return () => window.clearInterval(t)
  }, [sleeping, app.windowVisible, props.camera.key]) // eslint-disable-line react-hooks/exhaustive-deps
  // Motion / doorbell alerts wake the camera automatically.
  useEffect(() => { if (onDemand && props.alertKind) setAwake(true) }, [onDemand, props.alertKind])
  const wake = (): void => { setRemaining(sleepSeconds); setAwake(true) }
  const sleep = (): void => { setAwake(false); setLive(false); setCaption({ text: '', visible: false }); loadSnapshot(true) }
  useEffect(() => {
    if (!onDemand || !awake) return
    setRemaining(sleepSeconds)
    const t = window.setInterval(() => setRemaining(r => Math.max(0, r - 1)), 1000)
    return () => window.clearInterval(t)
  }, [onDemand, awake, sleepSeconds])
  useEffect(() => { if (onDemand && awake && remaining <= 0) sleep() }, [remaining]) // eslint-disable-line react-hooks/exhaustive-deps
  const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  const snapTime = snap?.capturedAt ? new Date(snap.capturedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : ''

  const drag = props.drag
  const dragHint = drag ? ' · drag to reorder' : ''
  return (
    <div className={`tile glass${props.selected ? ' selected' : ''}${props.alertKind ? ' alerting' : ''}${props.isSpotlightMain ? ' spotlight-main' : ''}${sleeping ? ' sleeping' : ''}${drag?.dragging ? ' dragging' : ''}${drag?.dropLabel ? ' drop-target' : ''}`} tabIndex={0} role="button" aria-label={`${props.camera.name} camera${props.showSource ? ` · ${props.camera.sourceName}` : ''}${sleeping ? ' · On-demand, sleeping' : ''}`}
      title={sleeping ? `Click to wake live video · double-click for full screen${dragHint} · right-click for more` : `Click to open · double-click for full screen${dragHint} · right-click for more`}
      draggable={!!drag} onDragStart={drag?.onDragStart} onDragEnd={drag?.onDragEnd} onDragOver={drag?.onDragOver} onDragLeave={drag?.onDragLeave} onDrop={drag?.onDrop}
      onClick={sleeping ? () => { if (clickTimer.current || drag?.recentlyDragged()) return; clickTimer.current = window.setTimeout(() => { clickTimer.current = null; wake() }, 230) } : click}
      onDoubleClick={doubleClick} onContextMenu={e => { e.preventDefault(); props.onOptions(source()) }}
      onFocus={() => { app.setSelected(props.camera.key); void app.setPref('layout', 'lastCamera', props.camera.key) }}
      onKeyDown={e => { if (e.key === 'Enter') { if (sleeping && !e.altKey) wake(); else props.onOpen(e.altKey) } if (e.key === 'ContextMenu') props.onOptions(source()) }}>
      <div className="frame" ref={frame}>
        {sleeping ? <>
          {snap?.image
            ? <img className="live-video ondemand-still" src={snap.image} alt={`${props.camera.name} snapshot`} draggable={false} />
            : <div className="ondemand-placeholder" aria-hidden="true"><span className="ondemand-glyph">{snapBusy ? '' : <Icon name="camera" size={28} strokeWidth={1.4} />}</span>{snapBusy ? <Spinner /> : <span>Camera sleeping</span>}</div>}
          <div className="ondemand-pill" title="Battery-friendly: this camera streams only when you wake it"><Icon name="battery" size={13} /> {snapTime ? `Snapshot · ${snapTime}` : 'On-demand'}</div>
          <div className="ondemand-center" onClick={stop} onDoubleClick={stop}>
            <button type="button" className="ondemand-wake" onClick={wake} title="Start live video for this camera"><Icon name="play" size={14} /> Wake live</button>
          </div>
        </> : <LiveVideo camera={props.camera} hd={false} audio={props.audioOn} mode="grid" transcode={app.transcode} paused={!app.windowVisible} delayMs={props.local * 25}
          onLabel={(text, visible) => { setCaption({ text, visible }); if (visible && text) setLive(false) }} onTiming={props.onTiming}
          onFirstFrame={d => {
            setLive(true)
            props.onTiming((d.confirmed ? `First frame observed · ${d.attemptMs} ms · Attempt ${d.attempt + 1}` : `Video output ready (frame statistics unavailable) · ${d.attemptMs} ms`) + (d.source ? ` · ${d.source}` : ''))
          }} />}
        {!sleeping && caption.visible && caption.text && <div className="caption">{caption.text}</div>}
        {onDemand && awake && (
          <div className="ondemand-awake" onClick={stop} onDoubleClick={stop}>
            <span className="ondemand-timer" title="Returns to battery-saving snapshot mode automatically">Live · {clock(remaining)}</span>
            <button type="button" className="ondemand-sleep" onClick={sleep} title="Stop live video and return to snapshots">Sleep</button>
          </div>
        )}
        {props.alertKind && <div className="tile-alert-pill"><span className="pill-dot" aria-hidden="true" />{props.alertKind}</div>}
        {!props.alertKind && props.snoozedUntil && props.snoozedUntil > Date.now() && (
          <div className="tile-snooze-pill"><Icon name="bellOff" size={12} /> Snoozed until {new Date(props.snoozedUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</div>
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
        <Button primary autoFocus onClick={() => app.openSettings('Sources')}>{first ? <>Add your first camera <Icon name="chevronRight" size={15} /></> : broken.length ? 'Fix connection' : 'Open camera sources'}</Button>
      </div>
      {first && <div className="empty-pills" aria-label="Works with">
        <span className="empty-pill">Local IP &amp; ONVIF cameras</span>
        <span className="empty-pill">Home Assistant / Frigate / go2rtc</span>
        <span className="empty-pill">Community plugins</span>
      </div>}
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
  const { cameras, overview } = app
  const layoutMode = num(app.prefs.layout, 'layout', 0)
  const isSpotlight = layoutMode === 5 && cameras.length >= 2 && !bool(app.prefs.alerts, 'lowMemory', false)
  const capacity = app.capacity()
  const pages = Math.max(1, Math.ceil(cameras.length / capacity))
  const page = Math.max(0, Math.min(app.gridPage, pages - 1))
  const [options, setOptions] = useState<{ camera: CameraView; source: HTMLVideoElement | HTMLCanvasElement | null } | null>(null)
  const [quickOpen, setQuickOpen] = useState(false)
  const [savedPopouts, setSavedPopouts] = useState(0)
  const [audioKey, setAudioKey] = useState<string>('')
  const [patrolPaused, setPatrolPaused] = useState(false)
  const [feedLocal, setFeedLocal] = useState<LocalAiEvent[]>([])
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [overKey, setOverKey] = useState<string | null>(null)
  const dragEndedAt = useRef(0)
  const openedAt = useRef(performance.now())
  const timings = useRef(new Map<string, string>())
  const snoozeUntil = num(app.prefs.alerts, 'snoozeUntil', 0)
  const snoozed = snoozeUntil > Date.now()
  const dnd = bool(app.prefs.alerts, 'dnd', false)
  const patrolSec = num(app.prefs.layout, 'patrolSeconds', 0)
  const feedOpen = bool(app.prefs.layout, 'alertFeedOpen', false)
  const savedSpot = typeof app.prefs.layout.spotlightCamera === 'string' ? app.prefs.layout.spotlightCamera : ''
  const camSnoozeFor = (key: string): number => { const u = num(app.prefs.alerts, 'snoozeCam:' + key, 0); return u > Date.now() ? u : 0 }
  const snoozedCams = cameras.filter(c => camSnoozeFor(c.key) > 0)
  const multiSource = hasMultipleSources(app)

  useEffect(() => { if (page !== app.gridPage) app.setGridPage(page) }, [page, app])
  useEffect(() => {
    void api.putDiagnostic('gridTiming', 'Connecting dashboard cameras')
    void app.loadOverview(false)
    void api.savedPopoutCount().then(setSavedPopouts, () => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!feedOpen) return
    let active = true
    const loadFeed = (): void => {
      void app.loadOverview(false)
      void api.localEvents().then(r => { if (active) setFeedLocal(r.items.slice(0, 12)) }, () => {})
    }
    loadFeed()
    const t = window.setInterval(loadFeed, 30000)
    return () => { active = false; window.clearInterval(t) }
  }, [feedOpen, app.recentAlert?.time]) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-promote alerting camera to Spotlight when a real alert arrives on the open dashboard.
  const alertMatchKey = app.recentAlert
    ? (cameras.find(c => (app.recentAlert!.cameraKey && c.key === app.recentAlert!.cameraKey) || c.name.toLowerCase() === app.recentAlert!.camera.toLowerCase())?.key ?? '')
    : ''
  const spotlightKey = isSpotlight
    ? (alertMatchKey || (cameras.some(c => c.key === savedSpot) ? savedSpot : cameras[0]?.key ?? ''))
    : ''

  // Camera Patrol / Auto-Cycle mode (pages or Spotlight rotation — stays active even while Quick panel is open).
  useEffect(() => {
    if (!patrolSec || patrolPaused || options || !app.windowVisible || cameras.length < 2) return
    const timer = window.setInterval(() => {
      if (isSpotlight) {
        const idx = Math.max(0, cameras.findIndex(c => c.key === spotlightKey))
        const next = cameras[(idx + 1) % cameras.length]
        if (next) void app.setPref('layout', 'spotlightCamera', next.key)
      } else if (pages > 1) {
        app.setGridPage((page + 1) % pages)
      }
    }, patrolSec * 1000)
    return () => window.clearInterval(timer)
  }, [patrolSec, patrolPaused, options, app.windowVisible, cameras, isSpotlight, spotlightKey, pages, page, app])

  const report = (camera: CameraView, text: string): void => {
    timings.current.set(camera.name, text)
    void api.putDiagnostic('gridTiming', [...timings.current].map(([k, v]) => `${k}: ${v}`).join('\n'))
  }
  // Dashboard tiles stream SD, so opening a camera in SD reuses the warm connection instantly.
  const open = (camera: CameraView, fullscreen: boolean): void => { app.setSelected(camera.key); app.showSingle(camera, app.preferredHd(camera), 'grid', fullscreen) }
  let visible = cameras.slice(page * capacity, page * capacity + capacity)
  if (isSpotlight && spotlightKey) {
    const spotCam = cameras.find(c => c.key === spotlightKey)
    if (spotCam) {
      const rest = cameras.filter(c => c.key !== spotlightKey).slice(0, 3)
      visible = [spotCam, ...rest]
    }
  }
  const gridClass = isSpotlight ? 'spotlight' : visible.length <= 1 ? 'focus' : visible.length === 2 ? 'two' : visible.length <= 4 ? 'quad' : visible.length <= 6 ? 'six' : 'nine'
  const localAiOn = bool(app.prefs.alerts, 'enabled', false) && bool(app.prefs.alerts, 'localDetectionEnabled', true)
  const localOnDash = bool(app.prefs.alerts, 'localRunOnDashboard', false)
  const aiStatusNote = localAiOn ? (localOnDash ? '  ·  Smart detection on' : '  ·  Smart detection paused while you watch') : ''
  const status = `${cameras.length} cameras${overview ? `  ·  ${overview.arm} (last checked)` : ''}${pages > 1 && !isSpotlight ? `  ·  Page ${page + 1} of ${pages}` : ''}${dnd ? '  ·  Do Not Disturb' : ''}${aiStatusNote}`
  const armState = overview?.arm ?? ''
  const armTone = /disarm|off/i.test(armState) ? 'idle' : armState ? 'armed' : 'idle'

  // ── Drag-and-drop reordering, straight on the live dashboard ──
  const canDrag = !app.notificationOnly && cameras.length > 1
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
      ;[next[from], next[to]] = [next[to], next[from]]
      persistOrder(next, fromKey === spotlightKey ? toKey : fromKey)
      app.toast(`${full[fromKey === spotlightKey ? to : from].name} is now in Spotlight.`)
      return
    }
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    persistOrder(next)
  }
  const tileDrag = (camera: CameraView, isMain: boolean): TileDrag | undefined => canDrag ? {
    dragging: dragKey === camera.key,
    dropLabel: dragKey && overKey === camera.key && dragKey !== camera.key
      ? (isSpotlight && isMain ? 'Drop to spotlight' : isSpotlight && dragKey === spotlightKey ? 'Drop to swap with Spotlight' : 'Drop to move here')
      : '',
    recentlyDragged: () => !!dragKey || performance.now() - dragEndedAt.current < 350,
    onDragStart: e => {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData(DRAG_MIME, camera.key)
      e.dataTransfer.setData('text/plain', camera.name)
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
  const quickDnd = (): void => {
    void api.setDnd(!dnd).then(p => {
      app.setPrefs(p)
      app.toast(!dnd ? 'Do Not Disturb turned on.' : 'Do Not Disturb turned off.')
    })
  }
  const quickSnoozeCam = (camera: CameraView, mins: number): void => {
    void api.snoozeCamera(camera.key, mins).then(p => {
      app.setPrefs(p)
      app.toast(mins > 0 ? `Snoozed ${camera.name} alerts for ${mins} minutes.` : `Resumed ${camera.name} alerts.`)
    })
  }
  const feedItems = feedOpen ? (() => {
    const cloud = (overview?.events ?? []).filter(e => !e.system).slice(0, 12).map(e => ({
      id: 'v:' + e.id, time: e.time, camera: e.camera, kind: e.kind, sourceName: e.sourceName ?? '', source: 'Cloud' as const, confidence: 0, cloud: e as HistoryView | null, local: null as LocalAiEvent | null
    }))
    const local = feedLocal.slice(0, 12).map(e => ({
      id: 'l:' + e.id, time: e.time, camera: e.camera, kind: e.kind, sourceName: app.allCameras.find(c => c.key === e.cameraKey)?.sourceName ?? '', source: 'Local AI' as const, confidence: e.confidence, cloud: null as HistoryView | null, local: e as LocalAiEvent | null
    }))
    return [...local, ...cloud].sort((a, b) => b.time - a.time).slice(0, 12)
  })() : []
  const quickLayout = (value: number): void => {
    void app.setPref('layout', 'layout', value)
    app.setGridPage(0)
  }

  return (
    <div className="page">
      <header className="dash-bar">
        <div className="dash-brand">
          <img src={markIcon} alt="" className="dash-mark" />
          <h1>ArgusView</h1>
          <span className="dash-status" title={status}>
            <span className={`dash-dot ${cameras.length ? armTone : 'off'}`} aria-hidden="true" />
            {cameras.length} camera{cameras.length === 1 ? '' : 's'}
            {armState && <><span className="dash-sep" aria-hidden="true">·</span>{armState}</>}
          </span>
          {pages > 1 && !isSpotlight && <span className="dash-chip">Page {page + 1}/{pages}</span>}
          {dnd && <span className="dash-chip warn"><Icon name="moon" size={12} />DND</span>}
          {snoozed && <span className="dash-chip warn"><Icon name="bellOff" size={12} />Snoozed</span>}
          {localAiOn && <span className={`dash-chip${localOnDash ? ' accent' : ''}`} title={localOnDash ? 'Smart detection is running' : 'Smart detection pauses while you watch the dashboard'}><Icon name="sparkles" size={12} />{localOnDash ? 'Smart detection' : 'Detection paused'}</span>}
          {app.status && <span className="dash-note" role="status">{app.status}</span>}
        </div>
        <nav className="dash-cmds" aria-label="Dashboard">
          <div className="cmd-group">
            <button type="button" className="cmd" onClick={() => app.go({ name: 'list' })} title="Browse every camera, including hidden ones"><Icon name="grid" size={15} /><span>All cameras</span></button>
            <button type="button" className="cmd" onClick={() => app.go({ name: 'activity' })} title="Recorded events and alert history"><Icon name="activity" size={15} /><span>Activity</span></button>
            <button type="button" className={`cmd${feedOpen ? ' on' : ''}`} aria-pressed={feedOpen} onClick={() => void app.setPref('layout', 'alertFeedOpen', !feedOpen)} title="Toggle live alert feed sidebar"><Icon name="feed" size={15} /><span>Feed</span></button>
          </div>
          <span className="cmd-divider" aria-hidden="true" />
          <div className="cmd-group">
            <button type="button" className={`cmd${quickOpen ? ' on' : ''}`} aria-expanded={quickOpen} onClick={() => { setQuickOpen(v => !v); void api.savedPopoutCount().then(setSavedPopouts, () => {}) }} title="Quick controls without leaving live cameras"><Icon name="bolt" size={15} /><span>Quick</span></button>
            <button type="button" className="cmd" onClick={() => app.openSettings()} title="Settings"><Icon name="settings" size={15} /><span>Settings</span></button>
            <button type="button" className="cmd lock" onClick={() => app.lock('Camera access locked.')} title="Lock camera access"><Icon name="lock" size={15} /><span>Lock</span></button>
          </div>
        </nav>
      </header>
      <RenewBanner />
      {snoozed && (
        <div className="banner info" role="status">
          <span>Alerts are snoozed until {new Date(snoozeUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.</span>
          <Button onClick={() => quickSnooze(0)}>Resume alerts</Button>
        </div>
      )}
      {(patrolSec > 0 || audioKey || (pages > 1 && !isSpotlight)) && (
        <div className="dash-subbar">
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
      {quickOpen && (
        <div className="quick-panel glass" role="region" aria-label="Quick controls">
          <div className="quick-group">
            <span className="quick-label">Alerts</span>
            {snoozed ? (
              <Button className="small primary" onClick={() => quickSnooze(0)}>Resume alerts</Button>
            ) : <>
              <Button className="small" onClick={() => quickSnooze(30)}>Snooze 30m</Button>
              <Button className="small" onClick={() => quickSnooze(60)}>Snooze 1h</Button>
              <Button className="small" onClick={() => quickSnooze(120)}>Snooze 2h</Button>
            </>}
            <Button className={`small${dnd ? ' primary' : ''}`} onClick={quickDnd}>{dnd ? 'DND: On' : 'DND: Off'}</Button>
          </div>
          {snoozedCams.length > 0 && (
            <div className="quick-group">
              <span className="quick-label">Snoozed</span>
              {snoozedCams.map(cam => (
                <Button key={cam.key} className="small primary" onClick={() => quickSnoozeCam(cam, 0)}>Resume {cam.name}</Button>
              ))}
            </div>
          )}
          <div className="quick-group">
            <span className="quick-label">Layout</span>
            {([['Auto', 0], ['Spotlight', 5], ['1', 1], ['4', 4], ['6', 6], ['9', 9]] as const).map(([label, val]) => (
              <Button key={val} className={`small${layoutMode === val ? ' primary' : ''}`} onClick={() => quickLayout(val)}>{label}</Button>
            ))}
          </div>
          <div className="quick-group">
            <span className="quick-label">Patrol</span>
            {([['Off', 0], ['10s', 10], ['20s', 20], ['30s', 30]] as const).map(([label, sec]) => (
              <Button key={sec} className={`small${patrolSec === sec ? ' primary' : ''}`} onClick={() => { setPatrolPaused(false); void app.setPref('layout', 'patrolSeconds', sec) }}>{label}</Button>
            ))}
            {savedPopouts > 0 && (
              <Button className="small" onClick={() => {
                void api.restorePopouts().then(n => app.toast(n > 0 ? `Restored ${n} pop-out window${n === 1 ? '' : 's'}.` : 'Saved pop-out windows are already open.'))
              }}><Icon name="popout" size={13} /> Restore pop-outs ({savedPopouts})</Button>
            )}
          </div>
        </div>
      )}
      {visible.length > 0 && (
        <div className="dash-body">
          <div className={`grid ${gridClass}${dragKey ? ' drag-active' : ''}`} key={`${page}:${gridClass}:${visible.length}`}>
            {visible.map((camera, local) => (
              <Tile key={camera.key} camera={camera} local={local} selected={app.selected === camera.key}
                audioOn={audioKey === camera.key && camera.capabilities.audio} showSource={multiSource}
                alertKind={alertMatchKey === camera.key ? app.recentAlert?.kind : undefined}
                snoozedUntil={camSnoozeFor(camera.key)}
                isSpotlightMain={isSpotlight && local === 0}
                canSpotlight={isSpotlight}
                onSpotlight={() => void app.setPref('layout', 'spotlightCamera', camera.key)}
                drag={tileDrag(camera, isSpotlight && local === 0)}
                onToggleAudio={() => setAudioKey(prev => (prev === camera.key ? '' : camera.key))}
                onSnapshot={src => { void saveSnapshot(src, camera.name).then(app.setStatus) }}
                onPopout={() => { api.popout(camera.key, app.preferredHd(camera)).catch(e => app.setStatus(message(e))) }}
                onOpen={fullscreen => open(camera, fullscreen)} onOptions={source => setOptions({ camera, source })}
                onTiming={text => report(camera, text.startsWith('First frame') ? text : `${text} · ${Math.round(performance.now() - openedAt.current)} ms since dashboard opened`)} />
            ))}
          </div>
          {feedOpen && (
            <aside className="alert-feed-rail glass" aria-label="Recent alerts">
              <div className="alert-feed-head">
                <span>Recent alerts</span>
                <Button className="small" onClick={() => app.go({ name: 'activity' })}>All <Icon name="chevronRight" size={13} /></Button>
              </div>
              <div className="alert-feed-list">
                {feedItems.length === 0 && <div className="hint">No recent alerts yet.</div>}
                {feedItems.map(item => (
                  <button key={item.id} type="button" className="alert-feed-item" onClick={() => {
                    if (item.cloud?.playable) app.go({ name: 'event', event: item.cloud, download: false })
                    else if (item.local?.hasClip) {
                      void api.playLocalEvent(item.local.id).then(r => app.go({
                        name: 'recorded', title: `${item.camera} · Local AI clip`, detail: `${item.kind} · Local AI`,
                        url: r.url, token: r.token, streaming: false, event: null, localEventId: item.local!.id, timings: '', began: performance.now()
                      }), () => app.go({ name: 'activity' }))
                    } else app.go({ name: 'activity' })
                  }}>
                    <div className="alert-feed-top">
                      <span className="alert-feed-kind">{item.kind}{item.confidence > 0 ? ` · ${item.confidence}%` : ''}</span>
                      <span className={`alert-feed-src${item.source === 'Local AI' ? ' local' : ''}`}>{item.source}</span>
                    </div>
                    <div className="alert-feed-sub">{item.camera} · {eventTime(item.time)}{multiSource && item.sourceName && <SourceTag name={item.sourceName} />}</div>
                  </button>
                ))}
              </div>
            </aside>
          )}
        </div>
      )}
      {app.allCameras.length === 0 && <EmptySources />}
      {app.allCameras.length > 0 && cameras.length === 0 && <div className="hint">No cameras are shown on the dashboard. Use All cameras or Organize cameras in Settings.</div>}
      {options && <ChoiceDialog title={options.camera.name}
        options={[
          ...(options.camera.qualities.includes('HD') ? ['Open HD'] : []),
          'Open SD',
          'Open full screen',
          'Pop out (always on top)',
          camSnoozeFor(options.camera.key) > 0 ? 'Resume camera alerts' : 'Snooze camera 30m',
          'Save snapshot',
          'Refresh camera dashboard'
        ]}
        onClose={() => setOptions(null)}
        onChoose={choice => {
          const { camera, source } = options
          setOptions(null)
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
      <div className="catalog">
        {orderCameras(app.allCameras, app.prefs.layout).map(c => {
          const hidden = bool(app.prefs.layout, 'hidden:' + c.key, false)
          const favorite = bool(app.prefs.layout, 'favorite:' + c.key, false)
          return (
            <div key={c.key} className="card" tabIndex={0} role="button" aria-label={`${c.name} camera${multiSource ? ` from ${c.sourceName}` : ''}. View live.`}
              onMouseEnter={() => void api.prewarm(c.key, false, app.transcode)}
              onClick={() => { void app.setPref('layout', 'lastCamera', c.key); app.setSelected(c.key); app.showSingle(c, app.preferredHd(c), 'list') }}
              onKeyDown={e => { if (e.key === 'Enter') app.showSingle(c, app.preferredHd(c), 'list') }}>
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
  const current = num(layout, 'layout', 0)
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
