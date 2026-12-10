import { useEffect, useRef, useState } from 'react'
import { api, message } from '../api'
import { Button, ChoiceDialog, Heading, Spinner } from '../components/ui'
import { cameraIcon, systemIcon } from '../icons'
import { bool, display, eventTime, hourMinute, playbackClock, useApp, wallClock } from '../state'
import type { HistoryView, ImportedRecording } from '../../../shared/types'

const filters = { type: 'All events', camera: 'All cameras', date: 'All recent' }
const TYPES = ['All events', 'Doorbell pressed', 'Person lingering', 'Person seen', 'Motion detected', 'System events']
const DATES = ['All recent', 'Today', 'Last 24 hours']

export function Activity(): React.JSX.Element {
  const app = useApp()
  const { overview } = app
  const [, setFilterTick] = useState(0)
  const [dialog, setDialog] = useState<null | 'type' | 'camera' | 'date'>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const thumbsEnabled = bool(app.prefs.alerts, 'activityThumbnails', true)
  const signature = useRef('')

  useEffect(() => {
    let active = true
    const refresh = (): void => { void app.loadOverview(true).then(value => { if (active) setError(value ? '' : 'Recent activity could not be loaded. Try refresh.') }) }
    refresh()
    const timer = window.setInterval(refresh, 60000)
    return () => { active = false; window.clearInterval(timer) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const visible = (overview?.events ?? []).filter(event => {
    if (filters.type !== 'All events' && !(filters.type === 'System events' ? event.kind.startsWith('System ') : filters.type === event.kind)) return false
    if (filters.camera !== 'All cameras' && filters.camera.toLowerCase() !== event.camera.toLowerCase()) return false
    const today = new Date(); today.setHours(0, 0, 0, 0)
    if (filters.date === 'Today' && event.time < today.getTime()) return false
    if (filters.date === 'Last 24 hours' && Date.now() - event.time > 86400000) return false
    return true
  })

  // Thumbnails for up to eight displayed rows; missing ones are retried when history refreshes.
  const wanted = thumbsEnabled ? visible.filter(e => e.hasThumbnail).slice(0, 8) : []
  const wantedKey = wanted.map(e => e.id).join(',')
  useEffect(() => {
    if (!wanted.length) return
    let active = true
    const missing = wanted.filter(e => !thumbs[e.id]).map(e => e.id)
    if (!missing.length) return
    api.thumbnails(missing).then(result => { if (active) setThumbs(t => ({ ...t, ...result })) }, () => {})
    return () => { active = false }
  }, [wantedKey, overview?.signature]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (overview && signature.current && signature.current !== overview.signature) setThumbs({})
    if (overview) signature.current = overview.signature
  }, [overview])

  const summary = overview ? `${overview.arm} · History as of ${hourMinute(app.overviewAt)} · Auto refresh: 60s` : 'Loading activity…'
  const target = (event: HistoryView) => app.allCameras.find(c => c.key === `${event.panel}:${event.device}`)
  return (
    <div className="page scroll">
      <Heading title="Recent activity" status={error || summary} back={{ label: 'Dashboard', onClick: () => app.go({ name: 'grid' }) }} />
      <div className="toolbar">
        <Button onClick={() => setDialog('type')}>{filters.type}</Button>
        <Button onClick={() => setDialog('camera')}>{filters.camera}</Button>
        <Button onClick={() => setDialog('date')}>{filters.date}</Button>
      </div>
      <div className="toolbar">
        <Button onClick={() => { void app.loadOverview(true).then(v => setError(v ? '' : 'Recent activity could not be loaded. Try refresh.')) }}>Refresh</Button>
        <Button onClick={() => app.go({ name: 'grid' })}>Back to cameras</Button>
      </div>
      {overview && <div className="hint">Select an event to play its recording</div>}
      {overview && !overview.historyAvailable && <div className="hint">History unavailable for one or more panels. Refresh to try again.</div>}
      {overview && overview.historyAvailable && overview.events.length === 0 && <div className="hint">No recent recognized camera or alarm events.</div>}
      {overview && overview.events.length > 0 && visible.length === 0 && <div className="hint">No matching events in the available history.</div>}
      {visible.map(event => {
        const camera = target(event)
        const sub = (event.system ? '' : camera ? `${camera.name}  ·  ` : event.camera ? `${event.camera} (unavailable)  ·  ` : 'Unknown camera  ·  ')
          + eventTime(event.time) + (!event.system && !event.playable ? '  ·  Recording unavailable' : '')
        return (
          <div key={event.id} className={`event${event.playable ? ' playable' : ''}`} tabIndex={event.playable ? 0 : -1} role={event.playable ? 'button' : undefined}
            aria-label={event.playable ? `${event.kind} ${camera?.name ?? ''} ${eventTime(event.time)} Play recording` : undefined}
            onClick={() => event.playable && app.go({ name: 'event', event, download: false })}
            onKeyDown={e => { if (e.key === 'Enter' && event.playable) app.go({ name: 'event', event, download: false }) }}>
            {thumbsEnabled && <div className="thumb">{thumbs[event.id] ? <img className="photo" src={thumbs[event.id]} alt="Event thumbnail" /> : <img className="glyph" src={event.system ? systemIcon : cameraIcon} alt="" />}</div>}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="title">{event.kind}</div>
              <div className="sub">{sub}</div>
            </div>
            {event.playable && <span className="play">▶</span>}
          </div>
        )
      })}
      {dialog === 'type' && <ChoiceDialog title="Event type" options={TYPES} selected={filters.type} onClose={() => setDialog(null)} onChoose={v => { filters.type = v; setDialog(null); setFilterTick(t => t + 1) }} />}
      {dialog === 'camera' && <ChoiceDialog title="Camera" options={['All cameras', ...new Set(app.allCameras.map(c => c.name))]} selected={filters.camera} onClose={() => setDialog(null)} onChoose={v => { filters.camera = v; setDialog(null); setFilterTick(t => t + 1) }} />}
      {dialog === 'date' && <ChoiceDialog title="Date" options={DATES} selected={filters.date} onClose={() => setDialog(null)} onChoose={v => { filters.date = v; setDialog(null); setFilterTick(t => t + 1) }} />}
    </div>
  )
}

function goLive(app: ReturnType<typeof useApp>, event: HistoryView | null): void {
  const camera = event && app.allCameras.find(c => c.key === `${event.panel}:${event.device}`)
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
      if (error === 'Clip gRPC: INVALID_ARGUMENT' || error === 'Clip gRPC: NOT_FOUND') {
        setRetryable(false); setText('No compatible recording returned'); setStatus('Vivint rejected this event recording request. Other events may still work.')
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

export function Recorded(props: { title: string; detail: string; url: string; token: string; streaming: boolean; event: HistoryView | null; timings: string; began: number }): React.JSX.Element {
  const app = useApp()
  const video = useRef<HTMLVideoElement>(null)
  const [, setTick] = useState(0)
  const [muted, setMuted] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [problem, setProblem] = useState('')
  const [ended, setEnded] = useState(false)
  const rendered = useRef(false)
  const back = (): void => app.go(props.event ? { name: 'activity' } : { name: 'recordings' })

  useEffect(() => {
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
    v.addEventListener('timeupdate', onFrame)
    v.addEventListener('error', onError)
    v.addEventListener('ended', () => setEnded(true))
    v.addEventListener('play', () => setEnded(false))
    v.muted = true
    v.src = props.url
    void v.play().catch(() => {})
    return () => {
      window.clearInterval(timer)
      v.removeEventListener('timeupdate', onFrame)
      v.removeEventListener('error', onError)
      v.removeAttribute('src'); v.load()
      void api.release(props.token)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const v = video.current
  const duration = v && Number.isFinite(v.duration) ? v.duration * 1000 : 0
  const current = v ? v.currentTime * 1000 : 0
  const ready = !!v && v.readyState >= 1 && !problem
  const seek = (delta: number): void => { if (v && duration > 0) v.currentTime = Math.max(0, Math.min(duration, current + delta)) / 1000 }
  const toggle = (): void => {
    if (!v || !ready) return
    if (!v.paused && !v.ended) v.pause()
    else { if (v.ended || (duration > 0 && current >= duration - 500)) v.currentTime = 0; void v.play() }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') back()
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

  return (
    <div className="page">
      <Heading title={props.title} status={problem && props.streaming ? problem : props.detail} back={{ label: 'Back', onClick: back }} />
      <div className="player"><video ref={video} playsInline /></div>
      <div className="status">{position}</div>
      <input type="range" min={0} max={Math.max(1, Math.round(duration))} step={1000} value={Math.round(current)} disabled={!ready || duration <= 0}
        aria-label="Recording timeline" onChange={e => { if (v) v.currentTime = Number(e.target.value) / 1000 }} />
      <div className="toolbar">
        <Button onClick={back}>Back</Button>
        <Button disabled={!ready || duration <= 0} onClick={() => seek(-10000)} title="Rewind 10 seconds">⟲ 10s</Button>
        <Button disabled={!ready} onClick={toggle} title={v && !v.paused && !ended ? 'Pause' : 'Play'}>{ended ? 'Replay' : v && !v.paused ? 'Ⅱ' : '▶'}</Button>
        <Button disabled={!ready || duration <= 0} onClick={() => seek(10000)} title="Forward 10 seconds">10s ⟳</Button>
        <Button disabled={!ready} onClick={() => { if (v) { v.muted = !muted; setMuted(!muted) } }}>{muted ? 'Audio off' : 'Audio on'}</Button>
        <Button disabled={!ready} onClick={() => { const next = speed === 1 ? 2 : speed === 2 ? 4 : 1; if (v) v.playbackRate = next; setSpeed(next) }}>{speed}x</Button>
        <Button onClick={() => goLive(app, props.event)}>{props.event ? 'Go live' : 'Cameras'}</Button>
      </div>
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
      <Heading title="Imported recordings" status={error || 'Play existing clips exported from the Vivint app. Not direct camera DVR access.'}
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
