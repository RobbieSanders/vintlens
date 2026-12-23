import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Button, SourceTag } from './ui'
import { Icon } from './Icon'
import { eventTime, useApp, type Screen } from '../state'
import type { HistoryView, LocalAiEvent } from '../../../shared/types'

interface FeedItem {
  id: string; time: number; camera: string; kind: string; sourceName: string; providerId?: string
  source: 'Cloud' | 'Local AI'; confidence: number; cloud: HistoryView | null; local: LocalAiEvent | null
}

/** Global "Recent alerts" side drawer, rendered beside any unlocked screen when the Feed command is on. */
export function AlertFeed(): React.JSX.Element {
  const app = useApp()
  const [local, setLocal] = useState<LocalAiEvent[]>([])
  const [loaded, setLoaded] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    let active = true
    const load = (force: boolean): void => {
      void app.loadOverview(force)
      void api.localEvents().then(r => { if (active) { setLocal(r.items.slice(0, 12)); setLoaded(true) } }, () => { if (active) setLoaded(true) })
    }
    load(Boolean(app.recentAlert?.time))
    const t = window.setInterval(() => load(false), 30000)
    return () => { active = false; window.clearInterval(t) }
  }, [app.recentAlert?.time, app.loadOverview])

  const cloud: FeedItem[] = (app.overview?.events ?? []).filter(e => !e.system).slice(0, 12).map(e => {
    const cam = app.allCameras.find(c => (e.cameraKey && c.key === e.cameraKey) || c.key === `${e.panel}:${e.device}`)
    const matched = app.sources.find(s => e.sourceId === s.instanceId || e.sourceId === `${s.providerId}:${s.instanceId}` || cam?.sourceId === `${s.providerId}:${s.instanceId}`)
    return {
      id: 'v:' + e.id, time: e.time, camera: e.camera, kind: e.kind,
      sourceName: e.sourceName || cam?.sourceName || matched?.label || '',
      providerId: e.providerId || cam?.providerId || matched?.providerId,
      source: 'Cloud', confidence: 0, cloud: e, local: null
    }
  })
  const localItems: FeedItem[] = local.map(e => {
    const cam = app.allCameras.find(c => c.key === e.cameraKey)
    const matched = app.sources.find(s =>
      cam?.sourceId === `${s.providerId}:${s.instanceId}` ||
      e.cameraKey.startsWith(`${s.providerId}:${s.instanceId}:`) ||
      e.cameraKey.startsWith(`${s.instanceId}:`)
    )
    return {
      id: 'l:' + e.id, time: e.time, camera: e.camera, kind: e.kind,
      sourceName: e.sourceName || cam?.sourceName || matched?.label || '',
      providerId: e.providerId || cam?.providerId || matched?.providerId,
      source: 'Local AI', confidence: e.confidence, cloud: null, local: e
    }
  })
  const items = [...localItems, ...cloud].sort((a, b) => b.time - a.time).slice(0, 12)

  const nav = (next: Screen): void => {
    if (app.screen.name === 'renew') void api.cancelSourceAuth().catch(() => {})
    app.go(next)
  }
  const openItem = (item: FeedItem): void => {
    if (item.cloud?.playable) { nav({ name: 'event', event: item.cloud, download: false }); return }
    if (item.local?.hasClip) {
      const ev = item.local
      void api.playLocalEvent(ev.id).then(r => {
        if (!alive.current) { void api.release(r.token).catch(() => {}); return }
        nav({
          name: 'recorded', title: `${item.camera} · Local AI clip`, detail: `${item.kind}${item.sourceName ? ` · ${item.sourceName}` : ''} · Local AI`,
          url: r.url, token: r.token, streaming: false, event: null, localEventId: ev.id, timings: '', began: performance.now()
        })
      }, () => { if (alive.current) nav({ name: 'activity', tab: 'local' }) })
      return
    }
    nav({ name: 'activity', tab: item.local ? 'local' : 'cloud' })
  }

  return (
    <aside className="alert-feed-rail app-feed glass" aria-label="Recent alerts">
      <div className="alert-feed-head">
        <span className="alert-feed-title"><Icon name="feed" size={14} />Recent alerts</span>
        <span className="alert-feed-actions">
          <Button className="small" onClick={() => { if (app.screen.name !== 'activity') nav({ name: 'activity' }) }} title="Open the full activity history">All <Icon name="chevronRight" size={13} /></Button>
          <button type="button" className="alert-feed-close" aria-label="Close alert feed" title="Close alert feed"
            onClick={() => void app.setPref('layout', 'alertFeedOpen', false)}><Icon name="x" size={14} /></button>
        </span>
      </div>
      <div className="alert-feed-list">
        {items.length === 0 && <div className="hint">{loaded || app.overview ? 'No recent alerts yet.' : 'Loading recent alerts…'}</div>}
        {items.map(item => (
          <button key={item.id} type="button" className="alert-feed-item" onClick={() => openItem(item)}>
            <div className="alert-feed-top">
              <span className="alert-feed-kind">{item.kind}{item.confidence > 0 ? ` · ${item.confidence}%` : ''}</span>
              <span className={`alert-feed-src${item.source === 'Local AI' ? ' local' : ''}`}>{item.source}</span>
            </div>
            <div className="alert-feed-sub">{item.camera} · {eventTime(item.time)}{item.sourceName && <SourceTag name={item.sourceName} providerId={item.providerId} />}</div>
          </button>
        ))}
      </div>
    </aside>
  )
}
