import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, message } from '../api'
import { drawBoxes } from '../components/boxes'
import { Button, ChoiceDialog, Dialog, Heading, SourceTag, Spinner } from '../components/ui'
import { Icon } from '../components/Icon'
import { saveSnapshot } from '../components/snapshot'
import { useZoomPan } from '../components/useZoomPan'
import { cameraIcon, systemIcon } from '../icons'
import { bool, cameraForEvent, display, eventTime, hasMultipleSources, hourMinute, playbackClock, useApp, wallClock } from '../state'
import type { HistoryView, ImportedRecording, LocalAiEvent } from '../../../shared/types'

const filters = { type: 'All events', camera: 'All cameras', date: 'All recent', search: '', tab: 'cloud' as 'cloud' | 'local', tabChosen: false }
const TYPES = ['All events', 'Doorbell pressed', 'Person lingering', 'Person seen', 'Vehicle seen', 'Animal seen', 'Motion detected', 'System events']
const DATES = ['All recent', 'Today', 'Last 24 hours']

function LocalSnapshotDialog(props: { item: LocalAiEvent; image: string; onPlay?: () => void; onIgnoreSpot?: () => void; onDelete: () => void; onClose: () => void }): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = canvasRef.current
    if (!c || !props.image) return
    const img = new Image()
    img.onload = () => {
      c.width = img.naturalWidth || 640
      c.height = img.naturalHeight || 360
      const ctx = c.getContext('2d')!
      ctx.drawImage(img, 0, 0, c.width, c.height)
      drawBoxes(ctx, props.item.boxes)
    }
    img.src = props.image
  }, [props.image, props.item.boxes])

  return (
    <Dialog title={`${props.item.kind} · ${props.item.camera}`} onClose={props.onClose} wide
      actions={<>
        {props.onPlay && <Button primary onClick={props.onPlay}><Icon name="play" size={14} /> Play clip</Button>}
        {props.onIgnoreSpot && <Button onClick={props.onIgnoreSpot}>Ignore this spot</Button>}
        <Button className="danger" onClick={props.onDelete}>Delete</Button>
        <Button onClick={props.onClose}>Close</Button>
      </>}>
      <div className="status">{display(props.item.time)} · {props.item.arm}{props.item.confidence > 0 ? ` · ${props.item.confidence}% confidence` : ''}</div>
      <canvas ref={canvasRef} className="sample" style={{ maxHeight: '58vh' }} width={640} height={360} />
    </Dialog>
  )
}

export function Activity(props: { initialTab?: 'cloud' | 'local' } = {}): React.JSX.Element {
  const app = useApp()
  const { overview } = app
  const [, setFilterTick] = useState(0)
  const [dialog, setDialog] = useState<null | 'type' | 'camera' | 'date'>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [localItems, setLocalItems] = useState<LocalAiEvent[]>([])
  const [localBytes, setLocalBytes] = useState(0)
  const [localThumbs, setLocalThumbs] = useState<Record<string, string>>({})
  const [inspectLocal, setInspectLocal] = useState<{ item: LocalAiEvent; image: string } | null>(null)
  const [focusIdx, setFocusIdx] = useState(-1)
  const [error, setError] = useState('')
  const thumbsEnabled = bool(app.prefs.alerts, 'activityThumbnails', true)
  const pageRef = useRef<HTMLDivElement>(null)
  const inView = useRef(new Set<string>())
  const attempted = useRef(new Set<string>())
  const fetching = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    if (props.initialTab && filters.tab !== props.initialTab) {
      filters.tab = props.initialTab
      filters.tabChosen = true
      setFocusIdx(-1)
      setFilterTick(t => t + 1)
    }
  }, [props.initialTab])

  // Auto-open Smart detection clips when no cloud history sources are connected.
  useEffect(() => {
    if (!filters.tabChosen && overview?.signature === 'no-sources' && filters.tab === 'cloud') {
      filters.tab = 'local'
      setFocusIdx(-1)
      setFilterTick(t => t + 1)
    }
  }, [overview?.signature])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const loadLocal = useCallback(() => {
    api.localEvents().then(res => {
      if (!mounted.current) return
      setLocalItems(res.items)
      setLocalBytes(res.bytes)
    }, () => {})
  }, [])

  useEffect(() => {
    let active = true
    const refresh = (): void => {
      void app.loadOverview(true).then(value => { if (active) setError(value ? '' : 'Recent activity could not be loaded. Try refresh.') })
      loadLocal()
    }
    refresh()
    const timer = window.setInterval(refresh, 60000)
    return () => { active = false; window.clearInterval(timer) }
  }, [loadLocal]) // eslint-disable-line react-hooks/exhaustive-deps

  const matchesFilters = (kind: string, camera: string, time: number): boolean => {
    if (filters.type !== 'All events' && !(filters.type === 'System events' ? kind.startsWith('System ') : filters.type === kind)) return false
    if (filters.camera !== 'All cameras' && filters.camera.toLowerCase() !== camera.toLowerCase()) return false
    const today = new Date(); today.setHours(0, 0, 0, 0)
    if (filters.date === 'Today' && time < today.getTime()) return false
    if (filters.date === 'Last 24 hours' && Date.now() - time > 86400000) return false
    const q = filters.search.trim().toLowerCase()
    if (q && !kind.toLowerCase().includes(q) && !camera.toLowerCase().includes(q)) return false
    return true
  }

  const visible = (overview?.events ?? []).filter(e => matchesFilters(e.kind, e.camera, e.time))
  const visibleLocal = localItems.filter(e => matchesFilters(e.kind, e.camera, e.time))

  const eventKey = (e: HistoryView): string => `${e.panel}:${e.device}:${e.time}:${e.kind}`
  const drainThumbs = useCallback(() => {
    if (!thumbsEnabled || fetching.current || !mounted.current) return
    const batch: string[] = []
    for (const id of inView.current) {
      if (attempted.current.has(id)) continue
      attempted.current.add(id)
      batch.push(id)
      if (batch.length >= 8) break
    }
    if (!batch.length) return
    fetching.current = true
    api.thumbnails(batch).then(result => {
      if (!mounted.current || !Object.keys(result).length) return
      const byId = new Map((overview?.events ?? []).map(e => [e.id, eventKey(e)]))
      const mapped: Record<string, string> = {}
      for (const [id, data] of Object.entries(result)) { const k = byId.get(id); if (k) mapped[k] = data }
      setThumbs(t => ({ ...t, ...mapped }))
    }, () => {}).finally(() => {
      fetching.current = false
      if (mounted.current) drainThumbs()
    })
  }, [thumbsEnabled, overview])

  const visibleIdsKey = visible.filter(e => e.hasThumbnail).map(e => e.id).join(',')
  useEffect(() => {
    if (filters.tab !== 'cloud' || !thumbsEnabled || !pageRef.current) return
    inView.current.clear()
    const rows = pageRef.current.querySelectorAll<HTMLElement>('[data-thumb-id]')
    if (!rows.length) return
    if (typeof IntersectionObserver === 'undefined') {
      rows.forEach(r => { const id = r.dataset.thumbId; if (id) inView.current.add(id) })
      drainThumbs()
      return
    }
    const observer = new IntersectionObserver(entries => {
      let added = false
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.thumbId
        if (!id || !entry.isIntersecting) continue
        inView.current.add(id)
        observer.unobserve(entry.target)
        added = true
      }
      if (added) drainThumbs()
    }, { root: pageRef.current, rootMargin: '240px 0px' })
    rows.forEach(r => observer.observe(r))
    return () => observer.disconnect()
  }, [thumbsEnabled, visibleIdsKey, overview?.signature, drainThumbs, filters.tab])

  // Load snapshots lazily for visible Local AI events.
  const localIdsKey = visibleLocal.slice(0, 30).map(e => e.id).join(',')
  useEffect(() => {
    if (filters.tab !== 'local' || !thumbsEnabled) return
    let active = true
    for (const item of visibleLocal.slice(0, 30)) {
      if (!item.hasSnapshot || localThumbs[item.id]) continue
      void api.localEventSnapshot(item.id).then(data => {
        if (active && data) setLocalThumbs(prev => (prev[item.id] ? prev : { ...prev, [item.id]: data }))
      }, () => {})
    }
    return () => { active = false }
  }, [localIdsKey, thumbsEnabled, filters.tab]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!overview) return
    const currentIds = new Set(overview.events.map(e => e.id))
    for (const id of [...attempted.current]) if (!currentIds.has(id)) attempted.current.delete(id)
    const currentKeys = new Set(overview.events.map(eventKey))
    setThumbs(prev => Object.fromEntries(Object.entries(prev).filter(([k]) => currentKeys.has(k))))
  }, [overview])

  const openLocalClip = async (item: LocalAiEvent): Promise<void> => {
    try {
      const r = await api.playLocalEvent(item.id)
      app.go({
        name: 'recorded',
        title: `${item.camera} · Local AI clip`,
        detail: `${item.kind} · ${display(item.time)} · Local AI`,
        url: r.url,
        token: r.token,
        streaming: false,
        event: null,
        localEventId: item.id,
        timings: '',
        began: performance.now()
      })
    } catch (e) {
      app.setStatus(message(e))
    }
  }

  const openLocalItem = async (item: LocalAiEvent): Promise<void> => {
    if (item.hasClip) { await openLocalClip(item); return }
    const img = localThumbs[item.id] ?? await api.localEventSnapshot(item.id).catch(() => null)
    if (img) setInspectLocal({ item, image: img })
    else app.setStatus('No snapshot or clip stored for this event.')
  }

  // Keyboard navigation across Activity items (Up/Down/Enter, Esc back).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (document.querySelector('.backdrop')) return
      if (e.target instanceof HTMLInputElement) {
        if (e.key === 'Escape') (e.target as HTMLInputElement).blur()
        return
      }
      if (e.key === 'Escape') { app.go({ name: 'grid' }); return }
      const count = filters.tab === 'cloud' ? visible.length : visibleLocal.length
      if (!count) return
      if (e.key === 'ArrowDown') { e.preventDefault(); setFocusIdx(i => Math.min(count - 1, i + 1)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setFocusIdx(i => Math.max(0, i - 1)) }
      else if (e.key === 'Enter' && focusIdx >= 0 && focusIdx < count) {
        e.preventDefault()
        if (filters.tab === 'cloud') {
          const ev = visible[focusIdx]
          if (ev?.playable) app.go({ name: 'event', event: ev, download: false })
        } else {
          const item = visibleLocal[focusIdx]
          if (item) void openLocalItem(item)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const noCloudSources = overview?.signature === 'no-sources'
  const summary = filters.tab === 'local'
    ? `${localItems.length} saved clip${localItems.length === 1 ? '' : 's'} · ${(localBytes / 1048576).toFixed(1)} MB used on this computer`
    : noCloudSources ? 'No cloud history sources connected'
    : overview ? `${overview.arm} · History as of ${hourMinute(app.overviewAt)} · Auto refresh: 60s` : 'Loading activity…'
  const target = (event: HistoryView) => cameraForEvent(app.allCameras, event)
  const multiSource = hasMultipleSources(app)
  const localSource = (item: LocalAiEvent): string => app.allCameras.find(c => c.key === item.cameraKey)?.sourceName ?? ''

  // Daily summary filter chips for Today's events.
  const todayStart = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime() })()
  const todaySource = filters.tab === 'cloud' ? (overview?.events ?? []) : localItems
  const todayCounts = {
    doorbell: todaySource.filter(e => e.time >= todayStart && e.kind === 'Doorbell pressed').length,
    person: todaySource.filter(e => e.time >= todayStart && (e.kind === 'Person seen' || e.kind === 'Person lingering')).length,
    vehicle: todaySource.filter(e => e.time >= todayStart && e.kind === 'Vehicle seen').length,
    animal: todaySource.filter(e => e.time >= todayStart && e.kind === 'Animal seen').length,
    motion: todaySource.filter(e => e.time >= todayStart && e.kind === 'Motion detected').length
  }
  const todayTotal = todayCounts.doorbell + todayCounts.person + todayCounts.vehicle + todayCounts.animal + todayCounts.motion
  const toggleChip = (type: string): void => {
    if (filters.date === 'Today' && filters.type === type) { filters.date = 'All recent'; filters.type = 'All events' }
    else { filters.date = 'Today'; filters.type = type }
    setFocusIdx(-1)
    setFilterTick(t => t + 1)
  }

  return (
    <div className="page scroll" ref={pageRef}>
      <Heading title="Recent activity" status={error || app.status || summary} back={{ label: 'Dashboard', onClick: () => app.go({ name: 'grid' }), onMouseEnter: app.prewarmDashboard }} />
      <div className="cam-tabs" role="tablist" aria-label="Activity source">
        <button type="button" role="tab" aria-selected={filters.tab === 'cloud'}
          className={`cam-tab${filters.tab === 'cloud' ? ' active' : ''}`}
          onClick={() => { filters.tab = 'cloud'; filters.tabChosen = true; setFocusIdx(-1); setFilterTick(t => t + 1) }}>
          Cloud history ({overview?.events.length ?? 0})
        </button>
        <button type="button" role="tab" aria-selected={filters.tab === 'local'}
          className={`cam-tab${filters.tab === 'local' ? ' active' : ''}`}
          onClick={() => { filters.tab = 'local'; filters.tabChosen = true; setFocusIdx(-1); setFilterTick(t => t + 1); loadLocal() }}>
          Smart detection clips ({localItems.length})
        </button>
      </div>
      {todayTotal > 0 && (
        <div className="summary-chips" aria-label="Today's event summary">
          <span className="chip-heading">Today:</span>
          {todayCounts.doorbell > 0 && (
            <button type="button" className={`summary-chip${filters.date === 'Today' && filters.type === 'Doorbell pressed' ? ' active' : ''}`} onClick={() => toggleChip('Doorbell pressed')}>
              <Icon name="doorbell" size={13} /> {todayCounts.doorbell} Doorbell
            </button>
          )}
          {todayCounts.person > 0 && (
            <button type="button" className={`summary-chip${filters.date === 'Today' && filters.type === 'Person seen' ? ' active' : ''}`} onClick={() => toggleChip('Person seen')}>
              <Icon name="person" size={13} /> {todayCounts.person} {todayCounts.person === 1 ? 'Person' : 'People'}
            </button>
          )}
          {todayCounts.vehicle > 0 && (
            <button type="button" className={`summary-chip${filters.date === 'Today' && filters.type === 'Vehicle seen' ? ' active' : ''}`} onClick={() => toggleChip('Vehicle seen')}>
              <Icon name="car" size={13} /> {todayCounts.vehicle} {todayCounts.vehicle === 1 ? 'Vehicle' : 'Vehicles'}
            </button>
          )}
          {todayCounts.animal > 0 && (
            <button type="button" className={`summary-chip${filters.date === 'Today' && filters.type === 'Animal seen' ? ' active' : ''}`} onClick={() => toggleChip('Animal seen')}>
              <Icon name="paw" size={13} /> {todayCounts.animal} {todayCounts.animal === 1 ? 'Animal' : 'Animals'}
            </button>
          )}
          {todayCounts.motion > 0 && (
            <button type="button" className={`summary-chip${filters.date === 'Today' && filters.type === 'Motion detected' ? ' active' : ''}`} onClick={() => toggleChip('Motion detected')}>
              <Icon name="activity" size={13} /> {todayCounts.motion} Motion
            </button>
          )}
        </div>
      )}
      <div className="toolbar">
        <Button onClick={() => setDialog('type')}>{filters.type}</Button>
        <Button onClick={() => setDialog('camera')}>{filters.camera}</Button>
        <Button onClick={() => setDialog('date')}>{filters.date}</Button>
        <input className="field activity-search" type="search" placeholder="Search camera or event…" value={filters.search}
          onChange={e => { filters.search = e.target.value; setFocusIdx(-1); setFilterTick(t => t + 1) }} />
      </div>
      <div className="toolbar">
        <Button onClick={() => {
          void app.loadOverview(true).then(v => setError(v ? '' : 'Recent activity could not be loaded. Try refresh.'))
          loadLocal()
        }}>Refresh</Button>
        <Button onClick={() => app.go({ name: 'grid' })} onMouseEnter={app.prewarmDashboard}>Back to cameras</Button>
      </div>

      {filters.tab === 'cloud' ? <>
        {overview && !noCloudSources && <div className="hint">Select an event to play its recording (or use ↑/↓ and Enter)</div>}
        {noCloudSources && <div className="hint">No cloud history sources are connected. Smart detection clips from all cameras appear under Smart detection clips.</div>}
        {overview && !noCloudSources && !overview.historyAvailable && <div className="hint">History unavailable for one or more panels. Refresh to try again.</div>}
        {overview && overview.historyAvailable && overview.events.length === 0 && <div className="hint">No recent recognized camera or alarm events.</div>}
        {overview && overview.events.length > 0 && visible.length === 0 && <div className="hint">No matching events in the available history.</div>}
        {visible.map((event, idx) => {
          const camera = target(event)
          const sub = (event.system ? '' : camera ? `${camera.name}  ·  ` : event.camera ? `${event.camera} (unavailable)  ·  ` : 'Unknown camera  ·  ')
            + eventTime(event.time) + (!event.system && !event.playable ? '  ·  Recording unavailable' : '')
          return (
            <div key={event.id} data-thumb-id={event.hasThumbnail ? event.id : undefined}
              className={`event${event.playable ? ' playable' : ''}${focusIdx === idx ? ' focused' : ''}`}
              tabIndex={event.playable ? 0 : -1} role={event.playable ? 'button' : undefined}
              aria-label={event.playable ? `${event.kind} ${camera?.name ?? ''} ${eventTime(event.time)} Play recording` : undefined}
              onClick={() => event.playable && app.go({ name: 'event', event, download: false })}
              onKeyDown={e => { if (e.key === 'Enter' && event.playable) app.go({ name: 'event', event, download: false }) }}>
              {thumbsEnabled && <div className="thumb">{thumbs[eventKey(event)] ? <img className="photo" src={thumbs[eventKey(event)]} alt="Event thumbnail" /> : <img className="glyph" src={event.system ? systemIcon : cameraIcon} alt="" />}</div>}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="title">{event.kind}</div>
                <div className="sub">{multiSource && (event.sourceName || camera?.sourceName) && <SourceTag name={event.sourceName || camera?.sourceName || ''} providerId={camera?.providerId} />}{sub}</div>
              </div>
              {event.playable && <span className="play"><Icon name="play" size={14} /></span>}
            </div>
          )
        })}
      </> : <>
        <div className="hint">People, vehicles and animals spotted by smart detection, saved only on this computer. The oldest clips are removed automatically when space runs low, and everything is cleared when you sign out.</div>
        {localItems.length === 0 && <div className="hint">No clips saved yet. Turn on smart detection in Settings › Smart detection.</div>}
        {localItems.length > 0 && visibleLocal.length === 0 && <div className="hint">No clips match your filters.</div>}
        {visibleLocal.map((item, idx) => (
          <div key={item.id} className={`event playable${focusIdx === idx ? ' focused' : ''}`} tabIndex={0} role="button"
            onClick={() => void openLocalItem(item)}
            onKeyDown={e => { if (e.key === 'Enter') void openLocalItem(item) }}>
            {thumbsEnabled && <div className="thumb">{localThumbs[item.id] ? <img className="photo" src={localThumbs[item.id]} alt="Detection snapshot" /> : <img className="glyph" src={cameraIcon} alt="" />}</div>}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="title">{item.kind}{item.confidence > 0 ? ` · ${item.confidence}%` : ''}</div>
              <div className="sub">{multiSource && localSource(item) && <SourceTag name={localSource(item)} />}{item.camera}  ·  {eventTime(item.time)}  ·  {item.hasClip ? 'Clip + Snapshot' : 'Snapshot'}</div>
            </div>
            <div className="action-row" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
              {item.hasSnapshot && (
                <Button className="small" onClick={() => {
                  const img = localThumbs[item.id]
                  if (img) setInspectLocal({ item, image: img })
                  else void api.localEventSnapshot(item.id).then(data => { if (data) setInspectLocal({ item, image: data }) })
                }} title="Inspect detection frame"><Icon name="search" size={14} /></Button>
              )}
              <Button className="small" onClick={() => {
                void api.deleteLocalEvent(item.id).then(() => loadLocal())
              }} title="Delete event"><Icon name="trash" size={14} /></Button>
            </div>
            <span className="play"><Icon name={item.hasClip ? 'play' : 'eye'} size={14} /></span>
          </div>
        ))}
      </>}

      {dialog === 'type' && <ChoiceDialog title="Event type" options={TYPES} selected={filters.type} onClose={() => setDialog(null)} onChoose={v => { filters.type = v; setDialog(null); setFilterTick(t => t + 1) }} />}
      {dialog === 'camera' && <ChoiceDialog title="Camera" options={['All cameras', ...new Set(app.allCameras.map(c => c.name))]} selected={filters.camera} onClose={() => setDialog(null)} onChoose={v => { filters.camera = v; setDialog(null); setFilterTick(t => t + 1) }} />}
      {dialog === 'date' && <ChoiceDialog title="Date" options={DATES} selected={filters.date} onClose={() => setDialog(null)} onChoose={v => { filters.date = v; setDialog(null); setFilterTick(t => t + 1) }} />}
      {inspectLocal && (
        <LocalSnapshotDialog item={inspectLocal.item} image={inspectLocal.image}
          onPlay={inspectLocal.item.hasClip ? () => { const it = inspectLocal.item; setInspectLocal(null); void openLocalClip(it) } : undefined}
          onIgnoreSpot={inspectLocal.item.boxes.length > 0 && inspectLocal.item.cameraKey ? () => {
            const it = inspectLocal.item
            const top = it.boxes.slice().sort((x, y) => y.confidence - x.confidence)[0]
            if (!top) return
            setInspectLocal(null)
            void api.ignoreDetectionSpot(it.cameraKey, { left: top.left / 640, top: top.top / 360, right: top.right / 640, bottom: top.bottom / 360 }).then(res => {
              app.setPrefs(res.prefs)
              if (!res.added) { app.setStatus(res.reason ?? 'Could not mask this spot.'); return }
              app.setStatus(`Got it — ArgusView will ignore that spot on ${it.camera}.`)
            }, e => app.setStatus(message(e)))
          } : undefined}
          onDelete={() => { const id = inspectLocal.item.id; setInspectLocal(null); void api.deleteLocalEvent(id).then(() => loadLocal()) }}
          onClose={() => setInspectLocal(null)} />
      )}
    </div>
  )
}

function goLive(app: ReturnType<typeof useApp>, event: HistoryView | null): void {
  const camera = event && cameraForEvent(app.allCameras, event)
  if (camera) app.showSingle(camera, app.preferredHd(camera), 'grid')
  else app.go({ name: 'grid' })
}

export function EventLoading(props: { event: HistoryView; download: boolean }): React.JSX.Element {
  const app = useApp()
  const { event } = props
  const [text, setText] = useState('Opening recorded footage')
  const [status, setStatus] = useState(`${event.kind} · ${display(event.time)}`)
  const [failed, setFailed] = useState(false)
  const [retryable, setRetryable] = useState(true)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setFailed(false); setText('Opening recorded footage')
    const off = api.on('clip:status', label => { if (active) setText(String(label)) })
    const began = performance.now()
    const title = `${event.camera} · Recording`, detail = `${event.kind} · ${display(event.time)} · Not live`
    const request = props.download
      ? api.downloadClip(event.id).then(r => ({ ...r, streaming: false, timings: '' }))
      : api.streamClip(event.id).then(r => ({ ...r, streaming: true }))
    request.then(result => {
      if (!active) { void api.release(result.token); return }
      app.go({ name: 'recorded', title, detail, url: result.url, token: result.token, streaming: result.streaming, event, timings: result.timings, began })
    }, e => {
      if (!active) return
      const error = message(e)
      setFailed(true)
      if (/\b(INVALID_ARGUMENT|NOT_FOUND)\b/.test(error)) {
        setRetryable(false); setText('No compatible recording returned'); setStatus('The camera source rejected this event recording request. Other events may still work.')
      } else if (error === 'No supported recording reference') {
        setRetryable(false); setText('No supported recording reference'); setStatus('This event does not provide a usable recording reference.')
      } else { setText('Recording unavailable'); setStatus(`${error}. Select Retry.`) }
    })
    return () => { active = false; off(); void api.cancelClip() }
  }, [attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="page">
      <Heading title={`${event.camera} · Recording`} status={status} back={{ label: 'Activity', onClick: () => app.go({ name: 'activity' }) }} />
      <div className="loading-stage">
        {!failed && <Spinner />}
        <div>{text}</div>
      </div>
      <div className="toolbar">
        <Button onClick={() => app.go({ name: 'activity' })} autoFocus>Back</Button>
        {retryable && <Button disabled={!failed} onClick={() => setAttempt(a => a + 1)}>Retry</Button>}
        <Button onClick={() => goLive(app, event)}>Go live</Button>
      </div>
    </div>
  )
}

// Defer token release briefly so React StrictMode's dev mount->cleanup->remount cycle
// does not destroy a recording's remote proxy or downloaded temp file before playback starts.
const pendingClipReleases = new Map<string, number>()

export function Recorded(props: { title: string; detail: string; url: string; token: string; streaming: boolean; event: HistoryView | null; localEventId?: string; timings: string; began: number }): React.JSX.Element {
  const app = useApp()
  const video = useRef<HTMLVideoElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [, setTick] = useState(0)
  const [muted, setMuted] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [problem, setProblem] = useState('')
  const [ended, setEnded] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [idle, setIdle] = useState(false)
  const [saving, setSaving] = useState(false)
  const rendered = useRef(false)
  const zp = useZoomPan(stage, props.token)
  const back = (): void => app.go(props.event || props.localEventId ? { name: 'activity' } : { name: 'recordings' })

  // Neighbor playable events for quick Prev / Next stepping inside the player.
  const playableList = (app.overview?.events ?? []).filter(e => e.playable)
  const currentEventIdx = props.event ? playableList.findIndex(e => e.id === props.event!.id) : -1
  const prevEvent = currentEventIdx > 0 ? playableList[currentEventIdx - 1] : null
  const nextEvent = currentEventIdx >= 0 && currentEventIdx + 1 < playableList.length ? playableList[currentEventIdx + 1] : null

  const setAppFullscreen = app.setIsFullscreen
  useLayoutEffect(() => { setAppFullscreen(fullscreen) }, [fullscreen, setAppFullscreen])
  useLayoutEffect(() => () => setAppFullscreen(false), [setAppFullscreen])
  useEffect(() => {
    if (fullscreen) void api.fullscreen(true)
    return () => { if (fullscreen) void api.fullscreen(false) }
  }, [fullscreen])
  useEffect(() => {
    if (!fullscreen) { setIdle(false); return }
    let timer = window.setTimeout(() => setIdle(true), 3000)
    const wake = (): void => { setIdle(false); window.clearTimeout(timer); timer = window.setTimeout(() => setIdle(true), 3000) }
    window.addEventListener('mousemove', wake)
    window.addEventListener('keydown', wake)
    return () => { window.clearTimeout(timer); window.removeEventListener('mousemove', wake); window.removeEventListener('keydown', wake) }
  }, [fullscreen])

  useEffect(() => {
    const cancelled = pendingClipReleases.get(props.token)
    if (cancelled !== undefined) {
      window.clearTimeout(cancelled)
      pendingClipReleases.delete(props.token)
    }
    const v = video.current!
    const timer = window.setInterval(() => setTick(t => t + 1), 500)
    const onFrame = (): void => {
      if (rendered.current || v.currentTime <= 0) return
      rendered.current = true
      if (props.streaming) void api.streamStarted(props.timings, Math.round(performance.now() - props.began))
    }
    const onError = async (): Promise<void> => {
      if (props.streaming) {
        const status = await api.remoteStatus(props.token).catch(() => ({ status: 0, blocked: false }))
        void api.streamFailed(`Streaming failed: ${status.status > 0 ? 'HTTP ' + status.status : 'media error'}`)
        if (!status.blocked && !rendered.current && props.event) { app.go({ name: 'event', event: props.event, download: true }); return }
        setProblem('Playback interrupted. Go back and retry.')
      } else setProblem('Unable to play this recording on this computer. Return and retry.')
    }
    const onEnded = (): void => setEnded(true)
    const onPlay = (): void => setEnded(false)
    v.addEventListener('timeupdate', onFrame)
    v.addEventListener('error', onError)
    v.addEventListener('ended', onEnded)
    v.addEventListener('play', onPlay)
    v.muted = true
    v.src = props.url
    void v.play().catch(() => {})
    return () => {
      window.clearInterval(timer)
      v.removeEventListener('timeupdate', onFrame)
      v.removeEventListener('error', onError)
      v.removeEventListener('ended', onEnded)
      v.removeEventListener('play', onPlay)
      v.removeAttribute('src'); v.load()
      const token = props.token
      pendingClipReleases.set(token, window.setTimeout(() => {
        pendingClipReleases.delete(token)
        void api.release(token)
      }, 150))
    }
  }, [props.token]) // eslint-disable-line react-hooks/exhaustive-deps

  const v = video.current
  const duration = v && Number.isFinite(v.duration) ? v.duration * 1000 : 0
  const current = v ? v.currentTime * 1000 : 0
  const ready = !!v && v.readyState >= 1 && !problem
  const seekTo = (ms: number): void => {
    if (!v || duration <= 0) return
    const wasEnded = ended || v.ended
    const clamped = Math.max(0, Math.min(duration, ms))
    setEnded(false)
    v.currentTime = clamped / 1000
    if (wasEnded && clamped < duration - 250) void v.play().catch(() => {})
    setTick(t => t + 1)
  }
  const seek = (delta: number): void => seekTo(current + delta)
  const toggle = (): void => {
    if (!v || !ready) return
    if (!v.paused && !v.ended) v.pause()
    else {
      if (v.ended || (duration > 0 && current >= duration - 500)) v.currentTime = 0
      setEnded(false)
      void v.play().catch(() => {})
    }
    setTick(t => t + 1)
  }
  const snapshot = (): void => { void saveSnapshot(video.current, props.event?.camera ?? props.title).then(app.setStatus) }
  const saveClip = (): void => {
    if ((!props.event && !props.localEventId) || saving) return
    setSaving(true)
    app.setStatus('Saving clip…')
    const req = props.event ? api.saveEventClip(props.event.id, props.token) : api.saveLocalEventClip(props.localEventId!)
    req.then(name => app.setStatus(name ? `Clip saved: ${name}` : 'Clip not saved.'), e => app.setStatus(message(e)))
      .finally(() => setSaving(false))
  }

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return
      if (e.key === 'Escape') { if (fullscreen) setFullscreen(false); else back() }
      else if (e.key === 'f' || e.key === 'F' || e.key === 'F11') { e.preventDefault(); setFullscreen(f => !f) }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); zp.zoomIn() }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); zp.zoomOut() }
      else if (e.key === '0' && zp.zoom > 1) { e.preventDefault(); zp.reset() }
      else if (e.key === 's' || e.key === 'S') { e.preventDefault(); snapshot() }
      else if (e.key === '[' && prevEvent) { e.preventDefault(); app.go({ name: 'event', event: prevEvent, download: false }) }
      else if (e.key === ']' && nextEvent) { e.preventDefault(); app.go({ name: 'event', event: nextEvent, download: false }) }
      else if (e.key === ' ' || e.key === 'MediaPlayPause' || e.key === 'k') { e.preventDefault(); toggle() }
      else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'MediaRewind') { e.preventDefault(); seek(-10000) }
      else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'MediaFastForward') { e.preventDefault(); seek(10000) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const buffering = !!v && !v.paused && v.readyState < 3
  const position = problem ? (props.streaming ? 'Recording unavailable' : problem) : !ready || buffering ? (props.streaming ? 'Buffering recording…' : 'Loading recording…')
    : ended ? 'Recording complete'
    : `${props.event ? `${wallClock(props.event.time + current)} (approx.)` : 'RECORDED'} · ${playbackClock(current)} / ${duration > 0 ? playbackClock(duration) : '—'}`

  const controls = (
    <div className={fullscreen ? 'controls glass' : 'stack'}>
      <div className="status">{app.status || position}</div>
      <input type="range" min={0} max={Math.max(1, Math.round(duration))} step={100} value={Math.round(current)} disabled={!ready || duration <= 0}
        aria-label="Recording timeline" onChange={e => seekTo(Number(e.target.value))} />
      <div className="toolbar">
        <Button onClick={back}>Back</Button>
        {props.event && <Button disabled={!prevEvent} onClick={() => prevEvent && app.go({ name: 'event', event: prevEvent, download: false })} title="Newer event ([)">‹ Newer</Button>}
        {props.event && <Button disabled={!nextEvent} onClick={() => nextEvent && app.go({ name: 'event', event: nextEvent, download: false })} title="Older event (])">Older ›</Button>}
        <Button disabled={!ready || duration <= 0} onClick={() => seek(-10000)} title="Rewind 10 seconds"><Icon name="rewind" size={15} /> 10s</Button>
        <Button disabled={!ready} onClick={toggle} title={v && !v.paused && !ended ? 'Pause' : 'Play'}>{ended ? 'Replay' : <Icon name={v && !v.paused ? 'pause' : 'play'} size={16} />}</Button>
        <Button disabled={!ready || duration <= 0} onClick={() => seek(10000)} title="Forward 10 seconds">10s <Icon name="rewind" size={15} style={{ transform: 'scaleX(-1)' }} /></Button>
        <Button disabled={!ready} onClick={() => { if (v) { v.muted = !muted; setMuted(!muted) } }}>{muted ? 'Audio off' : 'Audio on'}</Button>
        <Button disabled={!ready} onClick={() => { const next = speed === 1 ? 2 : speed === 2 ? 4 : 1; if (v) v.playbackRate = next; setSpeed(next) }}>{speed}x</Button>
        <Button disabled={!ready} onClick={snapshot} title="Save snapshot (S)"><Icon name="snapshot" size={15} /> Snapshot</Button>
        {(props.event || props.localEventId) && <Button disabled={saving} onClick={saveClip} title="Download this recording as MP4">{saving ? 'Saving…' : <><Icon name="download" size={15} /> Save clip</>}</Button>}
        <Button onClick={() => setFullscreen(f => !f)} title={fullscreen ? 'Exit full screen (Esc)' : 'Full screen (F)'}>{fullscreen ? 'Exit full screen' : <><Icon name="fullscreen" size={15} /> Full screen</>}</Button>
        <Button onClick={() => goLive(app, props.event)}>{props.event ? 'Go live' : 'Cameras'}</Button>
      </div>
    </div>
  )

  return (
    <div className={`page player-page${fullscreen ? ' fullscreen' : ''}`}>
      {!fullscreen && <Heading title={props.title} status={problem && props.streaming ? problem : props.detail} back={{ label: 'Back', onClick: back }} />}
      <div ref={stage} className={`player stage${fullscreen ? ' fullscreen' : ''}${fullscreen && idle ? ' idle' : ''}`}
        onWheel={e => { zp.onWheel(e) }} onMouseDown={zp.onMouseDown}
        onDoubleClick={e => { if (zp.consumeDrag()) return; if ((e.target as HTMLElement).tagName === 'VIDEO') setFullscreen(f => !f) }}>
        {fullscreen && <div className="caption" style={{ top: 18, transform: 'none', background: 'transparent', textShadow: '0 1px 3px #000', opacity: idle ? 0 : 1 }}>{props.title} · {props.detail}</div>}
        <div className="zoom-layer" style={zp.style}>
          <video ref={video} playsInline />
        </div>
        {zp.zoom > 1 && (
          <div className="zoom-badge glass">
            <Button className="small" onClick={zp.zoomOut} title="Zoom out (-)">−</Button>
            <span>{zp.zoom.toFixed(1)}×</span>
            <Button className="small" onClick={zp.zoomIn} title="Zoom in (+)">+</Button>
            <Button className="small" onClick={zp.reset} title="Reset zoom (0)">Reset</Button>
          </div>
        )}
        {fullscreen && <div className="controls" style={{ position: 'absolute', left: 12, right: 12, bottom: 12 }}>{controls}</div>}
      </div>
      {!fullscreen && controls}
    </div>
  )
}

export function Recordings(props: { from?: 'settings' }): React.JSX.Element {
  const app = useApp()
  const [folder, setFolder] = useState('')
  const [items, setItems] = useState<ImportedRecording[] | null>(null)
  const [error, setError] = useState('')
  const load = (): void => { api.recordings().then(r => { setFolder(r.folder); setItems(r.items) }, e => setError(message(e))) }
  useEffect(load, [])
  const play = async (item: ImportedRecording): Promise<void> => {
    try {
      const r = await api.playRecording(item.name)
      app.go({ name: 'recorded', title: 'Recorded playback', detail: `${item.name} · Imported file`, url: r.url, token: r.token, streaming: false, event: null, timings: '', began: performance.now() })
    } catch (e) { setError(message(e)); load() }
  }
  return (
    <div className="page scroll">
      <Heading title="Imported recordings" status={error || 'Play existing clips exported from a camera app. Not direct camera DVR access.'}
        back={{ label: props.from === 'settings' ? 'Settings' : 'Activity', onClick: () => app.go(props.from === 'settings' ? { name: 'settings' } : { name: 'activity' }) }} />
      <div className="hint">Copy an exported MP4 into this folder:</div>
      <div className="hint" style={{ color: 'var(--accent)', userSelect: 'text' }}>{folder}</div>
      <div className="hint">Files are manually imported, not associated automatically with an event. Other programs running as your Windows user can read this folder. Remove exported clips when finished.</div>
      <div className="toolbar">
        <Button onClick={() => void api.openRecordingsFolder()}>Open folder</Button>
        <Button onClick={load}>Refresh recordings</Button>
      </div>
      {items && items.length === 0 && <div className="hint">No exported recordings yet. Copy an MP4 into the folder and refresh.</div>}
      {items?.map(item => <Button key={item.name} className="block" onClick={() => void play(item)}>{item.name} · {(item.size / 1048576).toFixed(1)} MB</Button>)}
      <Button onClick={() => app.go(props.from === 'settings' ? { name: 'settings' } : { name: 'activity' })}>{props.from === 'settings' ? 'Back to settings' : 'Back to activity'}</Button>
    </div>
  )
}
