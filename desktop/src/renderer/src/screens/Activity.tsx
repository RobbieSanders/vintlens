import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, message } from '../api'
import { drawBoxes } from '../components/boxes'
import { Button, ChoiceDialog, Dialog, Heading, SourceTag, Spinner } from '../components/ui'
import { Icon, type IconName } from '../components/Icon'
import { FORWARD, PBtn, Scrubber, StatusPill, type PillTone } from '../components/player'
import { saveSnapshot } from '../components/snapshot'
import { useZoomPan } from '../components/useZoomPan'
import { bool, cameraForEvent, display, hourMinute, playbackClock, useApp, wallClock } from '../state'
import type { HistoryView, ImportedRecording, LocalAiEvent } from '../../../shared/types'

interface ActivityFilters {
  type: string
  camera: string
  date: string
  search: string
  tab: 'cloud' | 'local'
  tabChosen: boolean
}
const DEFAULT_FILTERS: ActivityFilters = { type: 'All events', camera: 'All cameras', date: 'All recent', search: '', tab: 'cloud', tabChosen: false }
const TYPES = ['All events', 'Doorbell pressed', 'Person lingering', 'Person seen', 'Vehicle seen', 'Animal seen', 'Motion detected', 'System events']
const DATES = ['All recent', 'Today', 'Last 24 hours']
const DEFAULTS = { type: 'All events', camera: 'All cameras', date: 'All recent' }

/** Event categories drive the monochrome glyph + subtle color accent on every row and chip. */
type Category = 'doorbell' | 'person' | 'vehicle' | 'animal' | 'motion' | 'system' | 'other'
const CATEGORY_ICON: Record<Category, IconName> = { doorbell: 'doorbell', person: 'person', vehicle: 'car', animal: 'paw', motion: 'activity', system: 'shield', other: 'camera' }
function categoryOf(kind: string, system = false): Category {
  const k = kind.toLowerCase()
  if (system || k.startsWith('system ')) return 'system'
  if (k.includes('doorbell') || k.includes('ring')) return 'doorbell'
  if (k.includes('person') || k.includes('people')) return 'person'
  if (k.includes('vehicle') || k.includes('car')) return 'vehicle'
  if (k.includes('animal') || k.includes('pet')) return 'animal'
  if (k.includes('motion')) return 'motion'
  return 'other'
}

const dayStart = (t: number): number => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const yearFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
function dayLabel(start: number): string {
  const today = dayStart(Date.now())
  if (start === today) return 'Today'
  if (start === dayStart(today - 43200000)) return 'Yesterday'
  return new Date(start).getFullYear() === new Date().getFullYear() ? weekdayFormat.format(start) : yearFormat.format(start)
}

/** Groups consecutive items by calendar day, keeping each item's flat index for keyboard focus. */
function groupByDay<T extends { time: number }>(items: T[]): { day: number; label: string; rows: { item: T; idx: number }[] }[] {
  const groups: { day: number; label: string; rows: { item: T; idx: number }[] }[] = []
  items.forEach((item, idx) => {
    const day = dayStart(item.time)
    const last = groups[groups.length - 1]
    if (last && last.day === day) last.rows.push({ item, idx })
    else groups.push({ day, label: dayLabel(day), rows: [{ item, idx }] })
  })
  return groups
}

function EmptyState(props: { icon: IconName; title: string; children?: React.ReactNode; actions?: React.ReactNode; tone?: 'quiet' }): React.JSX.Element {
  return (
    <div className={`act-empty${props.tone ? ' ' + props.tone : ''}`} role="status">
      <span className="act-empty-icon" aria-hidden="true"><Icon name={props.icon} size={24} strokeWidth={1.5} /></span>
      <div className="act-empty-title">{props.title}</div>
      {props.children && <div className="act-empty-desc">{props.children}</div>}
      {props.actions && <div className="act-empty-actions">{props.actions}</div>}
    </div>
  )
}

function Notice(props: { tone: 'warn' | 'danger' | 'info'; icon: IconName; children: React.ReactNode; action?: React.ReactNode }): React.JSX.Element {
  return (
    <div className={`act-notice ${props.tone}`} role={props.tone === 'info' ? 'note' : 'alert'}>
      <Icon name={props.icon} size={16} />
      <div className="act-notice-text">{props.children}</div>
      {props.action}
    </div>
  )
}

function LocalSnapshotDialog(props: { item: LocalAiEvent; image: string; sourceName?: string; onPlay?: () => void; onIgnoreSpot?: () => void; onDelete: () => void; onClose: () => void }): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = canvasRef.current
    if (!c || !props.image) return
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (cancelled || !canvasRef.current) return
      c.width = img.naturalWidth || 640
      c.height = img.naturalHeight || 360
      const ctx = c.getContext('2d')!
      ctx.drawImage(img, 0, 0, c.width, c.height)
      drawBoxes(ctx, props.item.boxes)
    }
    img.src = props.image
    return () => { cancelled = true }
  }, [props.image, props.item.boxes])

  return (
    <Dialog title={`${props.item.kind} · ${props.item.camera}`} onClose={props.onClose} wide
      actions={<>
        {props.onPlay && <Button primary onClick={props.onPlay}><Icon name="play" size={14} /> Play clip</Button>}
        {props.onIgnoreSpot && <Button onClick={props.onIgnoreSpot}>Ignore this spot</Button>}
        <Button className="danger" onClick={props.onDelete}>Delete</Button>
        <Button onClick={props.onClose}>Close</Button>
      </>}>
      <div className="status">{display(props.item.time)}{props.sourceName ? ` · ${props.sourceName}` : ''} · {props.item.arm}{props.item.confidence > 0 ? ` · ${props.item.confidence}% confidence` : ''}</div>
      <canvas ref={canvasRef} className="sample" style={{ maxHeight: '58vh' }} width={640} height={360} />
    </Dialog>
  )
}

export function Activity(props: { initialTab?: 'cloud' | 'local' } = {}): React.JSX.Element {
  const app = useApp()
  const { overview } = app
  const [filters, setFilters] = useState<ActivityFilters>(() => ({
    ...DEFAULT_FILTERS,
    ...(props.initialTab ? { tab: props.initialTab, tabChosen: true } : {})
  }))
  const updateFilters = (patch: Partial<ActivityFilters>): void => {
    setFocusIdx(-1)
    setFilters(prev => ({ ...prev, ...patch }))
  }
  const [dialog, setDialog] = useState<null | 'type' | 'camera' | 'date'>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [localItems, setLocalItems] = useState<LocalAiEvent[]>([])
  const [localBytes, setLocalBytes] = useState(0)
  const [localThumbs, setLocalThumbs] = useState<Record<string, string>>({})
  const localThumbsRef = useRef<Record<string, string>>(localThumbs)
  localThumbsRef.current = localThumbs
  const [inspectLocal, setInspectLocal] = useState<{ item: LocalAiEvent; image: string } | null>(null)
  const [focusIdx, setFocusIdx] = useState(-1)
  const [error, setError] = useState('')
  const thumbsEnabled = bool(app.prefs.alerts, 'activityThumbnails', true)
  const pageRef = useRef<HTMLDivElement>(null)
  const inView = useRef(new Set<string>())
  const attempted = useRef(new Set<string>())
  const fetching = useRef(false)
  const localThumbQueue = useRef<string[]>([])
  const localThumbInflight = useRef(0)
  const localThumbAttempted = useRef(new Set<string>())
  const mounted = useRef(true)

  useEffect(() => {
    if (props.initialTab) {
      setFocusIdx(-1)
      setFilters(prev => (prev.tab === props.initialTab && prev.tabChosen ? prev : { ...prev, tab: props.initialTab!, tabChosen: true }))
    }
  }, [props.initialTab])

  // Auto-open Smart detection clips when no cloud history sources are connected.
  useEffect(() => {
    if (overview?.signature === 'no-sources') {
      setFilters(prev => (!prev.tabChosen && prev.tab === 'cloud' ? { ...prev, tab: 'local' } : prev))
    }
  }, [overview?.signature])

  // Clear deleted camera filter if the selected camera no longer exists in cameras or events.
  useEffect(() => {
    if (filters.camera === 'All cameras') return
    const known = new Set<string>([
      ...app.allCameras.map(c => c.name.toLowerCase()),
      ...(overview?.events ?? []).map(e => e.camera.toLowerCase()),
      ...localItems.map(i => i.camera.toLowerCase())
    ])
    if (known.size > 0 && !known.has(filters.camera.toLowerCase())) {
      setFilters(prev => ({ ...prev, camera: 'All cameras' }))
    }
  }, [filters.camera, app.allCameras, overview?.events, localItems])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const loadLocal = useCallback((): Promise<void> => {
    return api.localEvents().then(res => {
      if (!mounted.current) return
      setLocalItems(res.items)
      setLocalBytes(res.bytes)
    }, () => {})
  }, [])

  const [refreshing, setRefreshing] = useState(false)
  const refreshNow = (): void => {
    if (refreshing) return
    setRefreshing(true)
    const began = Date.now()
    void Promise.all([
      app.loadOverview(true).then(v => { if (mounted.current) setError(v ? '' : 'Recent activity could not be loaded. Try refresh.') }),
      loadLocal()
    ]).finally(() => {
      // Keep the spin visible briefly so a fast refresh still reads as "done".
      window.setTimeout(() => { if (mounted.current) setRefreshing(false) }, Math.max(0, 450 - (Date.now() - began)))
    })
  }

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

  const target = (event: HistoryView) => cameraForEvent(app.allCameras, event)
  const cloudSource = (event: HistoryView, camera = target(event)): { name: string; providerId?: string } => {
    const matched = app.sources.find(s =>
      event.sourceId === s.instanceId || event.sourceId === `${s.providerId}:${s.instanceId}` || camera?.sourceId === `${s.providerId}:${s.instanceId}`
    )
    return {
      name: event.sourceName || camera?.sourceName || matched?.label || '',
      providerId: event.providerId || camera?.providerId || matched?.providerId
    }
  }
  const localSource = (item: LocalAiEvent): { name: string; providerId?: string } => {
    const cam = app.allCameras.find(c => c.key === item.cameraKey)
    const matched = app.sources.find(s =>
      cam?.sourceId === `${s.providerId}:${s.instanceId}` ||
      item.cameraKey.startsWith(`${s.providerId}:${s.instanceId}:`) ||
      item.cameraKey.startsWith(`${s.instanceId}:`)
    )
    return {
      name: item.sourceName || cam?.sourceName || matched?.label || '',
      providerId: item.providerId || cam?.providerId || matched?.providerId
    }
  }

  const matchesFilters = (kind: string, camera: string, time: number, sourceName = ''): boolean => {
    if (filters.type !== 'All events') {
      const ok = filters.type === 'System events'
        ? kind.startsWith('System ')
        : filters.type === 'Person seen'
          ? (kind === 'Person seen' || kind === 'Person lingering')
          : filters.type === kind
      if (!ok) return false
    }
    if (filters.camera !== 'All cameras' && filters.camera.toLowerCase() !== camera.toLowerCase()) return false
    const today = new Date(); today.setHours(0, 0, 0, 0)
    if (filters.date === 'Today' && time < today.getTime()) return false
    if (filters.date === 'Last 24 hours' && Date.now() - time > 86400000) return false
    const q = filters.search.trim().toLowerCase()
    if (q && !kind.toLowerCase().includes(q) && !camera.toLowerCase().includes(q) && !sourceName.toLowerCase().includes(q)) return false
    return true
  }

  const visible = (overview?.events ?? []).filter(e => matchesFilters(e.kind, e.camera, e.time, cloudSource(e).name))
  const visibleLocal = localItems.filter(e => matchesFilters(e.kind, e.camera, e.time, localSource(e).name))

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

  // Load snapshots lazily via IntersectionObserver for ALL Local AI events (bounded concurrency of 4).
  const localIdsKey = visibleLocal.filter(e => e.hasSnapshot).map(e => e.id).join(',')
  useEffect(() => {
    if (filters.tab !== 'local' || !thumbsEnabled || !pageRef.current) return
    let active = true
    const drainLocal = (): void => {
      while (active && localThumbInflight.current < 4 && localThumbQueue.current.length > 0) {
        const id = localThumbQueue.current.shift()!
        if (localThumbsRef.current[id]) continue
        localThumbInflight.current++
        void api.localEventSnapshot(id).then(data => {
          if (active && data) setLocalThumbs(prev => (prev[id] ? prev : { ...prev, [id]: data }))
        }, () => {}).finally(() => {
          localThumbInflight.current--
          drainLocal()
        })
      }
    }
    const enqueue = (id: string): void => {
      if (localThumbsRef.current[id] || localThumbAttempted.current.has(id)) return
      localThumbAttempted.current.add(id)
      localThumbQueue.current.push(id)
      drainLocal()
    }
    const rows = pageRef.current.querySelectorAll<HTMLElement>('[data-local-thumb-id]')
    if (!rows.length) return
    if (typeof IntersectionObserver === 'undefined') {
      rows.forEach(r => { const id = r.dataset.localThumbId; if (id) enqueue(id) })
      return () => { active = false; localThumbQueue.current = [] }
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const id = (entry.target as HTMLElement).dataset.localThumbId
        observer.unobserve(entry.target)
        if (id) enqueue(id)
      }
    }, { root: pageRef.current, rootMargin: '240px 0px' })
    rows.forEach(r => observer.observe(r))
    return () => { active = false; localThumbQueue.current = []; observer.disconnect() }
  }, [localIdsKey, thumbsEnabled, filters.tab])

  // Prune deleted local event thumbnails & attempted ids.
  useEffect(() => {
    const validIds = new Set(localItems.map(i => i.id))
    for (const id of [...localThumbAttempted.current]) if (!validIds.has(id)) localThumbAttempted.current.delete(id)
    setLocalThumbs(prev => {
      const entries = Object.entries(prev).filter(([k]) => validIds.has(k))
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries)
    })
  }, [localItems])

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
      const src = localSource(item)
      app.go({
        name: 'recorded',
        title: `${item.camera} · Local AI clip`,
        detail: `${item.kind} · ${display(item.time)}${src.name ? ` · ${src.name}` : ''} · Local AI`,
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
  const actKeyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  actKeyRef.current = (e: KeyboardEvent): void => {
    if (document.querySelector('.backdrop, .quick-pop, .sources-pop')) return
    if (e.target instanceof HTMLInputElement) {
      if (e.key === 'Escape') (e.target as HTMLInputElement).blur()
      return
    }
    if (e.key === 'Escape') { app.go({ name: 'grid' }); return }
    if (e.target instanceof HTMLElement && e.target.closest('button, a, textarea, select, [role="button"]')) return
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => actKeyRef.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Keep the keyboard-focused row comfortably in view (below the sticky day header).
  useEffect(() => {
    if (focusIdx < 0 || !pageRef.current) return
    pageRef.current.querySelector<HTMLElement>(`[data-row-idx="${focusIdx}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [focusIdx])

  const setTab = (tab: 'cloud' | 'local'): void => {
    updateFilters({ tab, tabChosen: true })
    if (tab === 'local') void loadLocal()
  }
  const clearFilters = (): void => {
    updateFilters({ type: DEFAULTS.type, camera: DEFAULTS.camera, date: DEFAULTS.date, search: '' })
  }
  const typeActive = filters.type !== DEFAULTS.type
  const cameraActive = filters.camera !== DEFAULTS.camera
  const dateActive = filters.date !== DEFAULTS.date
  const searchActive = filters.search.trim() !== ''
  const anyFilter = typeActive || cameraActive || dateActive || searchActive

  const noCloudSources = overview?.signature === 'no-sources'
  const armTone = !overview ? 'off' : /disarm|off/i.test(overview.arm) ? 'ok' : /arm/i.test(overview.arm) ? 'armed' : 'off'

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
    if (filters.date === 'Today' && filters.type === type) updateFilters({ date: 'All recent', type: 'All events' })
    else updateFilters({ date: 'Today', type })
  }
  const chips: { cat: Category; type: string; count: number; label: string }[] = [
    { cat: 'doorbell', type: 'Doorbell pressed', count: todayCounts.doorbell, label: 'Doorbell' },
    { cat: 'person', type: 'Person seen', count: todayCounts.person, label: todayCounts.person === 1 ? 'Person' : 'People' },
    { cat: 'vehicle', type: 'Vehicle seen', count: todayCounts.vehicle, label: todayCounts.vehicle === 1 ? 'Vehicle' : 'Vehicles' },
    { cat: 'animal', type: 'Animal seen', count: todayCounts.animal, label: todayCounts.animal === 1 ? 'Animal' : 'Animals' },
    { cat: 'motion', type: 'Motion detected', count: todayCounts.motion, label: 'Motion' }
  ]

  const inspect = (item: LocalAiEvent): void => {
    const img = localThumbsRef.current[item.id]
    if (img) setInspectLocal({ item, image: img })
    else void api.localEventSnapshot(item.id).then(data => { if (mounted.current && data) setInspectLocal({ item, image: data }) }, () => {})
  }

  const filterPill = (key: 'type' | 'camera' | 'date', icon: IconName, label: string, value: string, active: boolean): React.JSX.Element => (
    <button type="button" className={`act-filter${active ? ' on' : ''}`} onClick={() => setDialog(key)} aria-label={`${label}: ${value}`} title={`${label}: ${value}`}>
      <Icon name={icon} size={15} />
      <span className="act-filter-text">{value}</span>
      <Icon name="chevronDown" size={13} className="act-filter-chev" />
    </button>
  )

  const thumbBox = (cat: Category, src: string | undefined, pending: boolean, alt: string): React.JSX.Element => (
    thumbsEnabled
      ? <div className={`act-thumb${src ? ' has-photo' : ''}${!src && pending ? ' pending' : ''}`}>
          {src ? <img src={src} alt={alt} /> : <Icon name={CATEGORY_ICON[cat]} size={24} strokeWidth={1.5} />}
        </div>
      : <div className="act-glyph" aria-hidden="true"><Icon name={CATEGORY_ICON[cat]} size={18} /></div>
  )

  const count = filters.tab === 'cloud' ? visible.length : visibleLocal.length

  const cloudList = (): React.JSX.Element | null => {
    if (!overview) return <div className="act-loading"><Spinner /><span>Loading activity…</span></div>
    if (noCloudSources) {
      return (
        <EmptyState icon="history" title="No cloud history connected"
          actions={<>
            <Button primary onClick={() => setTab('local')}><Icon name="sparkles" size={15} /> View Smart detection clips</Button>
            <Button onClick={() => app.openSettings('Sources')}>Camera sources</Button>
          </>}>
          None of your camera sources provide cloud event history. Detections from smart detection are saved on this computer instead.
        </EmptyState>
      )
    }
    if (overview.events.length === 0) {
      return overview.historyAvailable
        ? <EmptyState icon="shieldCheck" title="All quiet" tone="quiet">No recent camera or alarm events. New activity appears here automatically.</EmptyState>
        : null
    }
    if (visible.length === 0) {
      return (
        <EmptyState icon="search" title="No matching events" actions={<Button onClick={clearFilters}><Icon name="x" size={14} /> Clear filters</Button>}>
          Nothing in the available history matches your current filters.
        </EmptyState>
      )
    }
    return (
      <div className="act-timeline">
        {groupByDay(visible).map(group => (
          <section key={group.day} className="act-day" aria-label={group.label}>
            <div className="act-day-head"><span className="act-day-label">{group.label}</span><span className="act-day-count">{group.rows.length}</span></div>
            <div className="act-rows">
              {group.rows.map(({ item: event, idx }) => {
                const camera = target(event)
                const cat = categoryOf(event.kind, event.system)
                const key = eventKey(event)
                const cameraName = event.system ? 'System' : camera ? camera.name : event.camera ? `${event.camera} (unavailable)` : 'Unknown camera'
                const src = cloudSource(event, camera)
                const play = (): void => { if (event.playable) app.go({ name: 'event', event, download: false }) }
                return (
                  <div key={event.id} data-thumb-id={event.hasThumbnail ? event.id : undefined} data-row-idx={idx}
                    className={`act-row cat-${cat}${event.playable ? ' playable' : ''}${focusIdx === idx ? ' focused' : ''}`}
                    tabIndex={event.playable ? 0 : -1} role={event.playable ? 'button' : undefined}
                    aria-label={event.playable ? `${event.kind} ${camera?.name ?? ''} ${display(event.time)} Play recording` : undefined}
                    onClick={play}
                    onKeyDown={e => { if (e.key === 'Enter') play() }}>
                    {thumbBox(cat, thumbs[key], event.hasThumbnail, 'Event thumbnail')}
                    <div className="act-main">
                      <div className="act-title">
                        <span className="act-cat-dot" aria-hidden="true" />
                        <span className="act-kind">{event.kind}</span>
                      </div>
                      <div className="act-meta">
                        {src.name && <SourceTag name={src.name} providerId={src.providerId} />}
                        <span className={`act-cam${!event.system && !camera ? ' missing' : ''}`}>{!event.system && <Icon name="camera" size={13} />}{cameraName}</span>
                      </div>
                    </div>
                    <div className="act-side">
                      <time className="act-time" dateTime={new Date(event.time).toISOString()} title={display(event.time)}>{hourMinute(event.time)}</time>
                      {event.playable
                        ? <span className="act-play" aria-hidden="true"><Icon name="play" size={12} /> Play</span>
                        : !event.system && <span className="act-badge muted" title="This event has no recording">No recording</span>}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    )
  }

  const localList = (): React.JSX.Element => {
    if (localItems.length === 0) {
      return (
        <EmptyState icon="sparkles" title="No smart detection clips yet"
          actions={<Button primary onClick={() => app.openSettings('AI camera settings')}><Icon name="settings" size={15} /> Smart detection settings</Button>}>
          Turn on smart detection to save short clips and snapshots whenever people, vehicles or animals are spotted.
        </EmptyState>
      )
    }
    if (visibleLocal.length === 0) {
      return (
        <EmptyState icon="search" title="No clips match your filters" actions={<Button onClick={clearFilters}><Icon name="x" size={14} /> Clear filters</Button>}>
          Try another event type, camera or date range.
        </EmptyState>
      )
    }
    return (
      <div className="act-timeline">
        {groupByDay(visibleLocal).map(group => (
          <section key={group.day} className="act-day" aria-label={group.label}>
            <div className="act-day-head"><span className="act-day-label">{group.label}</span><span className="act-day-count">{group.rows.length}</span></div>
            <div className="act-rows">
              {group.rows.map(({ item, idx }) => {
                const cat = categoryOf(item.kind)
                const src = localSource(item)
                return (
                  <div key={item.id} data-row-idx={idx} data-local-thumb-id={item.hasSnapshot ? item.id : undefined} className={`act-row cat-${cat} playable${focusIdx === idx ? ' focused' : ''}`} tabIndex={0} role="button"
                    aria-label={`${item.kind} ${item.camera} ${display(item.time)} ${item.hasClip ? 'Play clip' : 'View snapshot'}`}
                    onClick={() => void openLocalItem(item)}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); void openLocalItem(item) } }}>
                    {thumbBox(cat, localThumbs[item.id], item.hasSnapshot, 'Detection snapshot')}
                    <div className="act-main">
                      <div className="act-title">
                        <span className="act-cat-dot" aria-hidden="true" />
                        <span className="act-kind">{item.kind}</span>
                        {item.confidence > 0 && <span className="act-badge conf" title="Detection confidence">{item.confidence}%</span>}
                      </div>
                      <div className="act-meta">
                        {src.name && <SourceTag name={src.name} providerId={src.providerId} />}
                        <span className="act-cam"><Icon name="camera" size={13} />{item.camera}</span>
                        <span className="act-badge">{item.hasClip ? <><Icon name="video" size={12} /> Clip</> : <><Icon name="snapshot" size={12} /> Snapshot</>}</span>
                      </div>
                    </div>
                    <div className="act-side">
                      <time className="act-time" dateTime={new Date(item.time).toISOString()} title={display(item.time)}>{hourMinute(item.time)}</time>
                      <div className="act-tools" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                        {item.hasSnapshot && (
                          <button type="button" className="act-icon-btn" onClick={() => inspect(item)} title="Inspect detection frame" aria-label="Inspect detection frame">
                            <Icon name="search" size={15} />
                          </button>
                        )}
                        <button type="button" className="act-icon-btn danger" onClick={() => { void api.deleteLocalEvent(item.id).then(() => loadLocal()) }} title="Delete event" aria-label="Delete event">
                          <Icon name="trash" size={15} />
                        </button>
                      </div>
                      <span className="act-play" aria-hidden="true"><Icon name={item.hasClip ? 'play' : 'eye'} size={12} /> {item.hasClip ? 'Play' : 'View'}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    )
  }

  return (
    <div className="page scroll act-page" ref={pageRef}>
      <div className="act-wrap">
        <header className="act-head">
          <span className="act-head-icon" aria-hidden="true"><Icon name="activity" size={22} strokeWidth={1.5} /></span>
          <div className="act-head-text">
            <h1>Activity</h1>
            <div className="act-head-meta">
              {filters.tab === 'local' ? <>
                <span className="dash-chip"><Icon name="sparkles" size={12} /> {localItems.length} saved clip{localItems.length === 1 ? '' : 's'}</span>
                <span className="act-meta-text">{(localBytes / 1048576).toFixed(1)} MB used on this computer</span>
              </> : noCloudSources ? (
                <span className="act-meta-text">No cloud history sources connected</span>
              ) : overview ? <>
                <span className="dash-chip"><span className={`dash-dot ${armTone}`} />{overview.arm}</span>
                <span className="act-meta-text">Updated {hourMinute(app.overviewAt)}<span className="dash-sep"> · </span>Auto-refresh 60s</span>
              </> : <span className="act-meta-text">Loading activity…</span>}
              {app.status && <span className="act-meta-text act-status-text" title={app.status}>{app.status}</span>}
            </div>
          </div>
          <button type="button" className={`act-refresh${refreshing ? ' spinning' : ''}`} onClick={refreshNow} disabled={refreshing} title="Refresh activity" aria-label="Refresh activity">
            <Icon name="refresh" size={15} /><span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
          </button>
        </header>

        <div className="settings-tabs act-tabs" role="tablist" aria-label="Activity source">
          <button type="button" role="tab" aria-selected={filters.tab === 'cloud'} className={`settings-tab${filters.tab === 'cloud' ? ' on' : ''}`} onClick={() => setTab('cloud')}>
            <span className="settings-tab-icon"><Icon name="history" size={16} /></span>
            Cloud history
            <span className="settings-tab-badge">{overview?.events.length ?? 0}</span>
          </button>
          <button type="button" role="tab" aria-selected={filters.tab === 'local'} className={`settings-tab${filters.tab === 'local' ? ' on' : ''}`} onClick={() => setTab('local')}>
            <span className="settings-tab-icon"><Icon name="sparkles" size={16} /></span>
            Smart detection clips
            <span className="settings-tab-badge">{localItems.length}</span>
          </button>
        </div>

        {error && <Notice tone="danger" icon="alert" action={<Button className="small" onClick={refreshNow}>Retry</Button>}>{error}</Notice>}
        {filters.tab === 'cloud' && overview && !noCloudSources && !overview.historyAvailable && (
          <Notice tone="warn" icon="alert" action={<Button className="small" onClick={refreshNow}>Retry</Button>}>History is unavailable for one or more sources. Refresh to try again.</Notice>
        )}

        <div className="act-panel">
          <div className="act-bar">
            <div className="act-filters">
              {filterPill('type', typeActive ? CATEGORY_ICON[categoryOf(filters.type, filters.type === 'System events')] : 'sliders', 'Event type', filters.type, typeActive)}
              {filterPill('camera', 'camera', 'Camera', filters.camera, cameraActive)}
              {filterPill('date', 'calendar', 'Date', filters.date, dateActive)}
            </div>
            <label className={`act-search${searchActive ? ' filled' : ''}`}>
              <Icon name="search" size={15} />
              <input type="search" placeholder="Search camera, event, or source…" value={filters.search} aria-label="Search camera, event, or source"
                onChange={e => updateFilters({ search: e.target.value })} />
              {searchActive && (
                <button type="button" className="act-search-clear" onClick={() => updateFilters({ search: '' })} title="Clear search" aria-label="Clear search">
                  <Icon name="x" size={13} />
                </button>
              )}
            </label>
            {anyFilter && (
              <button type="button" className="act-clear" onClick={clearFilters}><Icon name="x" size={13} /> Clear filters</button>
            )}
          </div>
          {todayTotal > 0 && (
            <div className="act-today" aria-label="Today's event summary">
              <span className="act-today-label">Today<span className="act-today-total">{todayTotal}</span></span>
              {chips.filter(c => c.count > 0).map(c => {
                const on = filters.date === 'Today' && filters.type === c.type
                return (
                  <button key={c.cat} type="button" className={`act-chip cat-${c.cat}${on ? ' on' : ''}`} aria-pressed={on} onClick={() => toggleChip(c.type)}>
                    <Icon name={CATEGORY_ICON[c.cat]} size={13} />
                    <b>{c.count}</b> {c.label}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {filters.tab === 'local' && (
          <Notice tone="info" icon="info">
            Saved only on this computer. The oldest clips are removed automatically when space runs low, and everything is cleared when you sign out.
          </Notice>
        )}

        {filters.tab === 'cloud' ? cloudList() : localList()}

        {count > 0 && (
          <div className="act-foot">
            <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
            <span><kbd>Enter</kbd> {filters.tab === 'cloud' ? 'play' : 'open'}</span>
            <span><kbd>Esc</kbd> cameras</span>
          </div>
        )}
      </div>

      {dialog === 'type' && <ChoiceDialog title="Event type" options={TYPES} selected={filters.type} onClose={() => setDialog(null)} onChoose={v => { setDialog(null); updateFilters({ type: v }) }} />}
      {dialog === 'camera' && <ChoiceDialog title="Camera" options={['All cameras', ...new Set(app.allCameras.map(c => c.name))]} selected={filters.camera} onClose={() => setDialog(null)} onChoose={v => { setDialog(null); updateFilters({ camera: v }) }} />}
      {dialog === 'date' && <ChoiceDialog title="Date" options={DATES} selected={filters.date} onClose={() => setDialog(null)} onChoose={v => { setDialog(null); updateFilters({ date: v }) }} />}
      {inspectLocal && (
        <LocalSnapshotDialog item={inspectLocal.item} image={inspectLocal.image} sourceName={localSource(inspectLocal.item).name}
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

export function EventLoading(props: { event: HistoryView; download: boolean; fullscreen?: boolean }): React.JSX.Element {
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
    const title = `${event.camera} · Recording`, detail = `${event.kind} · ${display(event.time)}${event.sourceName ? ` · ${event.sourceName}` : ''} · Not live`
    const request = props.download
      ? api.downloadClip(event.id).then(r => ({ ...r, streaming: false, timings: '' }))
      : api.streamClip(event.id).then(r => ({ ...r, streaming: true }))
    request.then(result => {
      if (!active) { void api.release(result.token); return }
      app.go({ name: 'recorded', title, detail, url: result.url, token: result.token, streaming: result.streaming, event, timings: result.timings, began, fullscreen: props.fullscreen })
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
      <div className="plyr-actions">
        <PBtn className="solid" icon="chevronLeft" label="Back" onClick={() => app.go({ name: 'activity' })} autoFocus />
        {retryable && <PBtn className="solid" icon="refresh" label="Retry" disabled={!failed} onClick={() => setAttempt(a => a + 1)} />}
        <PBtn className="plyr-live" onClick={() => goLive(app, event)} title="Watch this camera live"><span className="plyr-live-dot" aria-hidden="true" /><span className="lbl">Go live</span></PBtn>
      </div>
    </div>
  )
}

// Defer token release briefly so React StrictMode's dev mount->cleanup->remount cycle
// does not destroy a recording's remote proxy or downloaded temp file before playback starts.
const pendingClipReleases = new Map<string, number>()

let recordedFullscreenViews = 0

export function Recorded(props: { title: string; detail: string; url: string; token: string; streaming: boolean; event: HistoryView | null; localEventId?: string; timings: string; began: number; fullscreen?: boolean }): React.JSX.Element {
  const app = useApp()
  const video = useRef<HTMLVideoElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [, setTick] = useState(0)
  const [muted, setMuted] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [problem, setProblem] = useState('')
  const [ended, setEnded] = useState(false)
  const [fullscreen, setFullscreen] = useState(!!props.fullscreen)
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
    recordedFullscreenViews += fullscreen ? 1 : 0
    if (fullscreen) void api.fullscreen(true)
    return () => {
      if (!fullscreen) return
      recordedFullscreenViews--
      window.setTimeout(() => { if (recordedFullscreenViews === 0) void api.fullscreen(false) }, 250)
    }
  }, [fullscreen])
  useEffect(() => api.on('window:fullscreen', on => { if (!on) setFullscreen(false) }), [])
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
    let active = true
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
        if (!active) return
        void api.streamFailed(`Streaming failed: ${status.status > 0 ? 'HTTP ' + status.status : 'media error'}`)
        if (!status.blocked && !rendered.current && props.event) { app.go({ name: 'event', event: props.event, download: true }); return }
        setProblem('Playback interrupted. Go back and retry.')
      } else if (active) setProblem('Unable to play this recording on this computer. Return and retry.')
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
      active = false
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

  const recKeyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  recKeyRef.current = (e: KeyboardEvent): void => {
    const isRange = e.target instanceof HTMLInputElement && e.target.type === 'range'
    if (e.target instanceof HTMLInputElement && !isRange) return
    if (document.querySelector('.backdrop, .quick-pop, .sources-pop')) return
    if (e.key === 'Escape') { if (fullscreen) setFullscreen(false); else back(); return }
    if (e.key === 'F11') { e.preventDefault(); setFullscreen(f => !f); return }
    if (e.ctrlKey || e.altKey || e.metaKey) return
    const onInteractive = e.target instanceof HTMLElement && e.target.closest('button, a, [role="button"]') !== null
    if (e.key === 'f' || e.key === 'F') { e.preventDefault(); setFullscreen(f => !f) }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); zp.zoomIn() }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); zp.zoomOut() }
    else if (e.key === '0' && zp.zoom > 1) { e.preventDefault(); zp.reset() }
    else if (e.key === 's' || e.key === 'S') { e.preventDefault(); snapshot() }
    else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); if (video.current) { const nextMuted = !video.current.muted; video.current.muted = nextMuted; setMuted(nextMuted); setTick(t => t + 1) } }
    else if (e.key === '[' && prevEvent) { e.preventDefault(); app.go({ name: 'event', event: prevEvent, download: false, fullscreen }) }
    else if (e.key === ']' && nextEvent) { e.preventDefault(); app.go({ name: 'event', event: nextEvent, download: false, fullscreen }) }
    else if ((e.key === ' ' && !onInteractive) || e.key === 'MediaPlayPause' || e.key === 'k') { e.preventDefault(); toggle() }
    else if ((e.key === 'ArrowLeft' && !isRange) || e.key === 'j' || e.key === 'MediaRewind') { e.preventDefault(); seek(-10000) }
    else if ((e.key === 'ArrowRight' && !isRange) || e.key === 'l' || e.key === 'MediaFastForward') { e.preventDefault(); seek(10000) }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent): void => recKeyRef.current(e)
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const buffering = !!v && !v.paused && v.readyState < 3
  const playing = !!v && !v.paused && !ended
  const canSeek = ready && duration > 0
  const [stateTone, stateText]: [PillTone, string] = problem ? ['bad', props.streaming ? 'Recording unavailable' : problem]
    : !ready || buffering ? ['busy', props.streaming ? 'Buffering…' : 'Loading…']
    : ended ? ['idle', 'Recording complete']
    : playing ? ['rec', 'Playing'] : ['paused', 'Paused']
  const approx = props.event && ready && !problem ? `${wallClock(props.event.time + current)} (approx.)` : ''
  const sourceDetail = problem && props.streaming ? problem : props.detail

  const controls = (
    <div className={`plyr-dock${fullscreen ? ' overlay' : ''}`}>
      <div className="plyr-meta">
        <StatusPill tone={stateTone}>{stateText}</StatusPill>
        <span className="plyr-note">{app.status || approx || (props.event ? '' : 'Recorded footage')}</span>
        <span className="plyr-time"><b>{playbackClock(current)}</b><span className="plyr-sep">/</span>{duration > 0 ? playbackClock(duration) : '—'}</span>
      </div>
      <div className="plyr-track">
        <Scrubber max={Math.round(duration)} value={Math.round(current)} step={100} disabled={!canSeek} label="Recording timeline" onChange={seekTo} />
      </div>
      <div className="plyr-bar">
        <div className="plyr-zone left">
          <div className="plyr-group">
            <PBtn icon="chevronLeft" label="Back" onClick={back} title="Back (Esc)" />
          </div>
          {props.event && (
            <div className="plyr-group" role="group" aria-label="Event navigation">
              <PBtn icon="chevronLeft" label="Newer" disabled={!prevEvent} onClick={() => prevEvent && app.go({ name: 'event', event: prevEvent, download: false })} title="Newer event ([)" />
              <span className="plyr-divider" aria-hidden="true" />
              <PBtn label="Older" disabled={!nextEvent} onClick={() => nextEvent && app.go({ name: 'event', event: nextEvent, download: false })} title="Older event (])"><Icon name="chevronRight" size={16} /></PBtn>
            </div>
          )}
        </div>
        <div className="plyr-zone center">
          <div className="plyr-transport">
            <PBtn icon="rewind" label="10s" disabled={!canSeek} onClick={() => seek(-10000)} title="Rewind 10 seconds (←)" />
            <PBtn className="plyr-play" icon={ended ? 'refresh' : playing ? 'pause' : 'play'} disabled={!ready} onClick={toggle} title={ended ? 'Replay (Space)' : playing ? 'Pause (Space)' : 'Play (Space)'} />
            <PBtn label="10s" disabled={!canSeek} onClick={() => seek(10000)} title="Forward 10 seconds (→)"><Icon name="rewind" size={16} style={FORWARD} /></PBtn>
          </div>
          <div className="plyr-group">
            <PBtn icon={muted ? 'volumeOff' : 'volume'} on={!muted} disabled={!ready} onClick={() => { if (v) { v.muted = !muted; setMuted(!muted) } }} title={muted ? 'Turn audio on' : 'Mute audio'} />
            <PBtn className="plyr-speed" label={`${speed}×`} on={speed > 1} disabled={!ready} title="Playback speed"
              onClick={() => { const next = speed === 1 ? 2 : speed === 2 ? 4 : 1; if (v) v.playbackRate = next; setSpeed(next) }} />
          </div>
        </div>
        <div className="plyr-zone right">
          <div className="plyr-group">
            <PBtn icon="snapshot" label="Snapshot" disabled={!ready} onClick={snapshot} title="Save snapshot (S)" />
            {(props.event || props.localEventId) && <PBtn icon="download" label={saving ? 'Saving…' : 'Save clip'} disabled={saving} onClick={saveClip} title="Download this recording as MP4" />}
            <PBtn icon="fullscreen" label={fullscreen ? 'Exit' : 'Full screen'} on={fullscreen} onClick={() => setFullscreen(f => !f)} title={fullscreen ? 'Exit full screen (Esc)' : 'Full screen (F)'} />
          </div>
          <PBtn className="plyr-live" icon={props.event ? undefined : 'grid'} onClick={() => goLive(app, props.event)} title={props.event ? 'Watch this camera live' : 'Back to cameras'}>
            {props.event && <span className="plyr-live-dot" aria-hidden="true" />}<span className="lbl">{props.event ? 'Go live' : 'Cameras'}</span>
          </PBtn>
        </div>
      </div>
    </div>
  )

  return (
    <div className={`page player-page${fullscreen ? ' fullscreen' : ''}`}>
      {!fullscreen && (
        <header className="plyr-head">
          <button type="button" className="plyr-head-back" onClick={back} title="Back (Esc)" aria-label="Back"><Icon name="chevronLeft" size={17} /></button>
          <div className="plyr-head-title">
            <h1>{props.title}</h1>
            <span className={`plyr-head-sub${problem && props.streaming ? ' bad' : ''}`}>{sourceDetail}</span>
          </div>
          <span className="plyr-badge"><Icon name="history" size={13} /> Recorded</span>
        </header>
      )}
      <div ref={stage} className={`player stage${fullscreen ? ' fullscreen' : ''}${fullscreen && idle ? ' idle' : ''}`}
        onWheel={e => { zp.onWheel(e) }} onMouseDown={zp.onMouseDown}
        onDoubleClick={e => { if (zp.consumeDrag()) return; if ((e.target as HTMLElement).tagName === 'VIDEO') setFullscreen(f => !f) }}>
        {fullscreen && <div className="plyr-caption"><span className="plyr-caption-title">{props.title}</span><span className="plyr-caption-sub">{sourceDetail}</span></div>}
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
        {fullscreen && controls}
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
