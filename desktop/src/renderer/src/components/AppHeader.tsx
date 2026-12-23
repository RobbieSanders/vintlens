import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Icon } from './Icon'
import { useNow } from './ui'
import { openShortcuts } from './ShortcutsDialog'
import { markIcon } from '../icons'
import { bool, cameraInSource, filteredCameras, num, sourceFilterLabel, useApp, type AppContext, type Screen } from '../state'
import type { CameraView, SourceStatus } from '../../../shared/types'

/** One connected camera source as summarized in the header status pill and its popover. */
interface SourceRow {
  key: string
  label: string
  providerId: string
  status: SourceStatus | 'off' | null
  days?: number
  cameras: number
  arm: string
}
type Tone = 'ok' | 'armed' | 'warn' | 'bad' | 'off'

const PROVIDER_TYPE: Record<string, string> = { rtsp: 'IP camera (RTSP)', onvif: 'ONVIF camera', bridge: 'Smart-home bridge' }
const providerType = (id: string): string => PROVIDER_TYPE[id] ?? (id ? 'Connector plugin' : 'Camera source')
/** A real alarm mode reported by a source, or '' when nothing meaningful was reported ("Unknown", "None", "N/A", blank…). */
const reportedArmOf = (arm: string | null | undefined): string => {
  const v = (arm ?? '').trim()
  return !v || /^(unknown|none|n\/?a|null|undefined|-+|—)$/i.test(v) ? '' : v
}
const isArmed = (arm: string): boolean => { const v = reportedArmOf(arm); return !!v && !/disarm|\boff\b|idle/i.test(v) }
const norm = (s: string): string => s.trim().toLowerCase()

function healthLabel(r: SourceRow): string {
  switch (r.status) {
    case 'expiring': return r.days ? `Expiring in ${Math.max(1, r.days)}d` : 'Expiring soon'
    case 'expired': return 'Expired'
    case 'error': return 'Error'
    case 'off': return 'Disabled'
    case 'connected': return 'Connected'
    default: return 'Connected'
  }
}
function healthTone(r: SourceRow): Tone {
  if (r.status === 'expired' || r.status === 'error') return 'bad'
  if (r.status === 'expiring') return 'warn'
  if (r.status === 'off') return 'off'
  return 'ok'
}

/** Per-source breakdown: camera counts, sign-in health and alarm mode, attributed to the source that reports it. */
function sourceRows(app: Pick<AppContext, 'sources' | 'allCameras' | 'overview'>): { rows: SourceRow[]; unattributedArm: string } {
  const { sources, allCameras, overview } = app
  const rows: SourceRow[] = sources.map(s => {
    const ids = new Set([`${s.providerId}:${s.instanceId}`, s.instanceId])
    const live = allCameras.filter(c => ids.has(c.sourceId)).length
    return {
      key: `${s.providerId}:${s.instanceId}`, label: s.label, providerId: s.providerId,
      status: s.enabled ? s.status : 'off', days: s.daysRemaining,
      cameras: live || (allCameras.length ? 0 : s.cameraCount ?? 0), arm: ''
    }
  })
  // Cameras whose source isn't in the summary list yet (e.g. sources still loading) still get a row.
  const known = new Set(sources.flatMap(s => [`${s.providerId}:${s.instanceId}`, s.instanceId]))
  const orphans = new Map<string, SourceRow>()
  for (const c of allCameras) {
    if (known.has(c.sourceId)) continue
    const row = orphans.get(c.sourceId)
    if (row) row.cameras++
    else orphans.set(c.sourceId, { key: c.sourceId, label: c.sourceName || 'Cameras', providerId: c.providerId, status: null, cameras: 1, arm: '' })
  }
  rows.push(...orphans.values())
  const instanceOf = (id: string): string => id.slice(id.indexOf(':') + 1)
  const find = (sourceId: string, sourceName: string): SourceRow | undefined =>
    rows.find(r => r.key === sourceId || instanceOf(r.key) === sourceId || instanceOf(r.key) === instanceOf(sourceId))
    ?? rows.find(r => norm(r.label) === norm(sourceName))
  let unattributedArm = ''
  const arms = overview?.sourceArms ?? []
  if (arms.length) {
    for (const a of arms) {
      const arm = reportedArmOf(a.arm)
      if (!arm) continue
      const row = find(a.sourceId, a.sourceName)
      if (row) row.arm = arm
      else rows.push({ key: a.sourceId, label: a.sourceName || 'Alarm panel', providerId: '', status: null, cameras: 0, arm })
    }
  } else if (reportedArmOf(overview?.arm) && rows.length) {
    // Older backends report one alarm mode: pin it to the only source, or the only plugin source, if unambiguous.
    // With no sources at all there is nothing that could report an alarm mode, so it is never shown.
    const arm = reportedArmOf(overview?.arm)
    const plugins = rows.filter(r => r.providerId && !(r.providerId in PROVIDER_TYPE))
    const owner = rows.length === 1 ? rows[0] : plugins.length === 1 ? plugins[0] : undefined
    if (owner) owner.arm = arm
    else unattributedArm = arm
  }
  return { rows, unattributedArm }
}

/** Short inline text for one source inside the header pill. */
function segmentText(r: SourceRow): string {
  const tone = healthTone(r)
  if (tone === 'bad' || tone === 'warn') return `${r.label}: ${healthLabel(r)}`
  if (r.arm) return `${r.label}: ${r.arm}`
  return `${r.label}: ${r.cameras}`
}
const rank = (r: SourceRow): number => {
  const t = healthTone(r)
  return t === 'bad' ? 0 : t === 'warn' ? 1 : r.arm ? 2 : 3
}

/** Unlocked app screens that show the global command bar. */
const HEADER_SCREENS: ReadonlySet<Screen['name']> = new Set<Screen['name']>([
  'grid', 'list', 'activity', 'single', 'recorded', 'recordings', 'event', 'manage', 'refresh', 'settings', 'changePin', 'renew', 'setup'
])

export function showsAppHeader(screen: Screen): boolean { return HEADER_SCREENS.has(screen.name) }

/** The single-row ArgusView command bar shared by every unlocked screen. */
export function AppHeader(): React.JSX.Element {
  const app = useApp()
  const { overview, screen, sourceFilter } = app
  // The dashboard's working set (visible cameras, narrowed to the active source group).
  const cameras = filteredCameras(app.cameras, sourceFilter)
  const filterLabel = sourceFilter ? sourceFilterLabel(app, sourceFilter) : ''
  const name = screen.name
  const onGrid = name === 'grid'
  const [quickOpen, setQuickOpen] = useState(false)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [savedPopouts, setSavedPopouts] = useState(0)
  const sourcesRef = useRef<HTMLDivElement>(null)
  const quickRef = useRef<HTMLDivElement>(null)

  // The alarm mode lives in the overview, so make sure it is loaded on every screen (cached for 60s).
  useEffect(() => { void app.loadOverview(false) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const nowMs = useNow(15000)
  // Quick controls and the sources popover close whenever the screen changes underneath them.
  useEffect(() => { setQuickOpen(false); setSourcesOpen(false) }, [name])
  useEffect(() => {
    if (!quickOpen && !sourcesOpen) return
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('.backdrop')) return
      e.stopPropagation()
      if (sourcesOpen) { setSourcesOpen(false); sourcesRef.current?.querySelector<HTMLButtonElement>('.dash-status')?.focus() } else { setQuickOpen(false); quickRef.current?.querySelector<HTMLButtonElement>('.quick-trigger')?.focus() }
    }
    const down = (e: MouseEvent): void => {
      const target = e.target as Node
      if (sourcesOpen && sourcesRef.current && !sourcesRef.current.contains(target)) setSourcesOpen(false)
      if (quickOpen && quickRef.current && !quickRef.current.contains(target)) setQuickOpen(false)
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('mousedown', down, true)
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('mousedown', down, true) }
  }, [quickOpen, sourcesOpen])

  const snoozeUntil = num(app.prefs.alerts, 'snoozeUntil', 0)
  const snoozed = snoozeUntil > nowMs
  const dnd = bool(app.prefs.alerts, 'dnd', false)
  const feedOpen = bool(app.prefs.layout, 'alertFeedOpen', false)
  const layoutMode = num(app.prefs.layout, 'layout', 5)
  const patrolSec = num(app.prefs.layout, 'patrolSeconds', 0)
  const isSpotlight = layoutMode === 5 && cameras.length >= 2 && !bool(app.prefs.alerts, 'lowMemory', false)
  const pages = Math.max(1, Math.ceil(cameras.length / app.capacity()))
  const page = Math.max(0, Math.min(app.gridPage, pages - 1))
  const localAiOn = bool(app.prefs.alerts, 'enabled', false) && bool(app.prefs.alerts, 'localDetectionEnabled', true)
  const localOnDash = bool(app.prefs.alerts, 'localRunOnDashboard', false)

  // Determine the exact reason Smart detection is paused (or active) and link straight to that control.
  const aiChip = ((): { label: string; accent: boolean; category: string; tab?: string; title: string } | null => {
    if (!localAiOn || dnd || snoozed) return null
    const aiCams = app.allCameras.filter(c => c.capabilities.localAiSupported)
    if (!aiCams.length) return null
    if (bool(app.prefs.alerts, 'lowMemory', false)) {
      return {
        label: 'AI paused · Low memory',
        accent: false,
        category: 'Playback',
        title: 'Smart detection is paused while Save memory mode is on — click to open Video & playback'
      }
    }
    if (bool(app.prefs.alerts, 'localQuietEnabled', false)) {
      const nowDate = new Date(nowMs)
      const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes()
      const start = num(app.prefs.alerts, 'localQuietStart', 22 * 60)
      const end = num(app.prefs.alerts, 'localQuietEnd', 7 * 60)
      const inQuiet = start === end ? true : start < end ? nowMin >= start && nowMin < end : nowMin >= start || nowMin < end
      if (inQuiet) {
        return {
          label: 'AI paused · Schedule',
          accent: false,
          category: 'AI camera settings',
          tab: 'clips',
          title: 'Smart detection is paused by your schedule — click to adjust'
        }
      }
    }
    const hasPanelLess = aiCams.some(c => c.providerId === 'rtsp' || c.providerId === 'onvif' || c.providerId === 'bridge')
    const globalAlways = bool(app.prefs.alerts, 'localAlwaysAlert', false)
    const anyAlways = globalAlways || aiCams.some(c => bool(app.prefs.alerts, 'localAlwaysAlert:' + c.key, false))
    const reportedArm = overview?.sourceArms?.length === 1 ? reportedArmOf(overview.sourceArms[0].arm) : (reportedArmOf(overview?.arm) && !overview!.arm.includes('/') ? reportedArmOf(overview?.arm) : '')
    if (!hasPanelLess && !anyAlways && reportedArm) {
      const armAllowed = reportedArm === 'Armed Stay'
        ? bool(app.prefs.alerts, 'stay', true)
        : reportedArm === 'Armed Away'
          ? bool(app.prefs.alerts, 'away', true)
          : reportedArm === 'Disarmed'
            ? bool(app.prefs.alerts, 'disarmed', false)
            : true
      if (!armAllowed) {
        return {
          label: `AI paused · ${reportedArm}`,
          accent: false,
          category: 'Notifications',
          title: `Alerts while ${reportedArm} are turned off — click to open Notifications`
        }
      }
    }
    const onBrowseScreen = ['grid', 'list', 'activity', 'recordings'].includes(name)
    const foregroundAllowed = name === 'settings' || (onBrowseScreen && localOnDash)
    if (!foregroundAllowed) {
      return {
        label: 'AI paused · Viewing',
        accent: false,
        category: 'AI camera settings',
        tab: 'speed',
        title: onBrowseScreen
          ? 'Smart detection pauses while the app is open — click to change'
          : 'Smart detection pauses while playing a camera or recording — resumes when ArgusView returns to the dashboard or is minimized'
      }
    }
    return {
      label: 'AI active',
      accent: true,
      category: 'AI camera settings',
      tab: 'cameras',
      title: 'Smart detection is active — click to open settings'
    }
  })()
  const { rows, unattributedArm } = sourceRows({ sources: app.sources, allCameras: app.allCameras, overview })
  const ranked = [...rows].sort((a, b) => rank(a) - rank(b) || b.cameras - a.cameras)
  const segments = rows.length <= 2 ? ranked.map(segmentText) : [segmentText(ranked[0]), `+${rows.length - 1} sources`]
  if (unattributedArm) segments.push(`Alarm: ${unattributedArm}`)
  const tones = rows.map(healthTone)
  const pillTone: Tone = !app.allCameras.length && !rows.length ? 'off'
    : tones.includes('bad') ? 'bad' : tones.includes('warn') ? 'warn'
      : rows.some(r => isArmed(r.arm)) || isArmed(unattributedArm) ? 'armed' : 'ok'
  const camTotal = cameras.length
  const dashTotal = app.cameras.length
  const statusTitle = [
    sourceFilter ? `Showing ${camTotal} of ${dashTotal} cameras · ${filterLabel}` : `${camTotal} camera${camTotal === 1 ? '' : 's'} on the dashboard`,
    ...rows.map(r => `${r.label} — ${healthLabel(r)} · ${r.cameras} camera${r.cameras === 1 ? '' : 's'}${r.arm ? ` · ${r.arm}` : ''}`),
    ...(unattributedArm ? [`Alarm: ${unattributedArm} (last checked)`] : []),
    ...(dnd ? ['Do Not Disturb is on'] : []),
    'Click to filter the dashboard by source'
  ].join('\n')
  const camSnoozeFor = (key: string): number => { const u = num(app.prefs.alerts, 'snoozeCam:' + key, 0); return u > Date.now() ? u : 0 }
  const snoozedCams = app.cameras.filter(c => camSnoozeFor(c.key) > 0)

  const inActivity = name === 'activity' || name === 'event' || name === 'recorded'
  const inSettings = name === 'settings' || name === 'changePin' || name === 'setup'

  /** Navigate away from the current screen, releasing any in-flight connector sign-in first. */
  const nav = (next: Screen): void => {
    if (name === 'renew') void api.cancelSourceAuth().catch(() => {})
    setQuickOpen(false); setSourcesOpen(false)
    app.go(next)
  }
  const toGrid = (): void => { if (!onGrid) nav({ name: 'grid' }) }
  // The feed is a global drawer: toggling it never leaves the current screen.
  const toggleFeed = (): void => { void app.setPref('layout', 'alertFeedOpen', !feedOpen) }
  const settingsAt = (category?: string, tab?: string): void => {
    // From the focused first-run wizard, the header's Settings opens the full sidebar view.
    if (name === 'settings' && app.settingsFocused && !category) { setQuickOpen(false); setSourcesOpen(false); app.setSettingsFocused(false); return }
    if (name === 'settings' && (!category || (category === app.settingsCategory && !tab))) { setSourcesOpen(false); return }
    if (name === 'renew') void api.cancelSourceAuth().catch(() => {})
    setQuickOpen(false); setSourcesOpen(false)
    app.openSettings(category, tab)
  }
  const toSettings = (): void => settingsAt()
  const onCameras = name === 'grid' || name === 'single' || name === 'list'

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
  // Layout and patrol only make sense on the live dashboard, so they jump there.
  const quickLayout = (value: number): void => {
    void app.setPref('layout', 'layout', value)
    app.setGridPage(0)
    toGrid()
  }
  const quickPatrol = (sec: number): void => {
    app.setPatrolPaused(false)
    void app.setPref('layout', 'patrolSeconds', sec)
    if (sec > 0) toGrid()
  }

  // ── Source-group filtering from the status popover ──
  const spotlightLayout = layoutMode === 5 && !bool(app.prefs.alerts, 'lowMemory', false)
  const PILL_MAX = 8
  const camsOf = (key: string): CameraView[] => app.cameras.filter(c => cameraInSource(c, key))
  const filterTo = (key: string | null): void => {
    app.setSourceFilter(key)
    setSourcesOpen(false)
    if (!onGrid) nav({ name: 'grid' })
  }
  /** One click on a camera: straight into Spotlight on the dashboard, or opened live when Spotlight isn't the layout. */
  const pickCamera = (camera: CameraView): void => {
    if (sourceFilter && !cameraInSource(camera, sourceFilter)) app.setSourceFilter(null)
    setSourcesOpen(false)
    app.setSelected(camera.key)
    if (spotlightLayout) {
      void app.setPref('layout', 'spotlightCamera', camera.key)
      if (!onGrid) nav({ name: 'grid' })
      return
    }
    if (name === 'renew') void api.cancelSourceAuth().catch(() => {})
    setQuickOpen(false)
    app.showSingle(camera, app.preferredHd(camera), 'grid')
  }

  return (
    <div className="app-header">
      <header className="dash-bar">
        <div className="dash-brand">
          <button type="button" className={`dash-home${onGrid ? ' current' : ''}`} aria-label="Go to live dashboard" aria-current={onGrid ? 'page' : undefined}
            title={onGrid ? 'Live dashboard' : 'Back to live dashboard'} onClick={toGrid} onMouseEnter={onGrid ? undefined : app.prewarmDashboard}>
            <img src={markIcon} alt="" className="dash-mark" />
            <h1>ArgusView</h1>
          </button>
          <div className="dash-sources" ref={sourcesRef}>
            <button type="button" className={`dash-status${sourcesOpen ? ' open' : ''}${sourceFilter ? ' filtered' : ''}`} title={sourcesOpen ? undefined : statusTitle}
              aria-haspopup="dialog" aria-expanded={sourcesOpen} aria-controls="app-sources-popover"
              onClick={() => { setSourcesOpen(v => !v); setQuickOpen(false) }}>
              <span className={`dash-dot ${pillTone}`} aria-hidden="true" />
              {sourceFilter ? <>
                <span className="dash-count"><Icon name="filter" size={11} className="dash-count-filter" />{camTotal} of {dashTotal} cameras</span>
              </> : <>
                <span className="dash-count">{camTotal} camera{camTotal === 1 ? '' : 's'}</span>
                {segments.map((seg, i) => (
                  <span key={i} className="dash-seg"><span className="dash-sep" aria-hidden="true">·</span>{seg}</span>
                ))}
              </>}
              <Icon name="chevronDown" size={12} className="dash-status-chev" />
            </button>
            {sourcesOpen && (
              <div id="app-sources-popover" className="sources-pop glass" role="dialog" aria-label="Camera sources and filters">
                <div className="sources-pop-head">
                  <span className="quick-label">Camera sources</span>
                  <span className="sources-pop-total">{app.allCameras.length} camera{app.allCameras.length === 1 ? '' : 's'} · {rows.length} source{rows.length === 1 ? '' : 's'}</span>
                </div>
                {rows.length === 0 ? (
                  <div className="sources-pop-empty">No camera sources connected yet.</div>
                ) : (
                  <ul className="sources-pop-list">
                    <li className="sources-pop-item">
                      <button type="button" className={`sources-pop-row clickable all${sourceFilter === null ? ' active' : ''}`} aria-pressed={sourceFilter === null}
                        onClick={() => filterTo(null)} title="Show every camera on the dashboard">
                        <span className="sources-pop-glyph" aria-hidden="true"><Icon name="grid" size={13} /></span>
                        <span className="sources-pop-main">
                          <span className="sources-pop-name">All cameras</span>
                          <span className="sources-pop-sub">Every source on the dashboard</span>
                        </span>
                        <span className="sources-pop-meta">
                          <span className="sources-pop-count"><Icon name="camera" size={12} />{dashTotal}</span>
                          <span className="sources-pop-check" aria-hidden="true">{sourceFilter === null && <Icon name="check" size={14} strokeWidth={2.2} />}</span>
                        </span>
                      </button>
                    </li>
                    {rows.map(r => {
                      const tone = healthTone(r)
                      const active = sourceFilter === r.key
                      const cams = camsOf(r.key)
                      const pills = cams.slice(0, PILL_MAX)
                      return (
                        <li key={r.key} className={`sources-pop-item${active ? ' active' : ''}`}>
                          <button type="button" className={`sources-pop-row clickable${active ? ' active' : ''}`} aria-pressed={active} disabled={!cams.length}
                            onClick={() => filterTo(active ? null : r.key)}
                            title={!cams.length ? `${r.label} has no cameras on the dashboard` : active ? 'Click to show every camera again' : `Show only ${r.label} cameras`}>
                            <span className={`dash-dot ${tone === 'ok' ? 'ok' : tone}`} aria-hidden="true" />
                            <span className="sources-pop-main">
                              <span className="sources-pop-name">{r.label}</span>
                              <span className="sources-pop-sub">{providerType(r.providerId)} · <span className={`sources-pop-health ${tone}`}>{healthLabel(r)}</span></span>
                            </span>
                            <span className="sources-pop-meta">
                              {r.arm && <span className={`arm-badge${isArmed(r.arm) ? ' armed' : ''}`} title="Alarm mode (last checked)"><Icon name="shield" size={11} />{r.arm}</span>}
                              <span className="sources-pop-count" title={`${r.cameras} camera${r.cameras === 1 ? '' : 's'}`}><Icon name="camera" size={12} />{r.cameras}</span>
                              <span className="sources-pop-check" aria-hidden="true">{active && <Icon name="check" size={14} strokeWidth={2.2} />}</span>
                            </span>
                          </button>
                          {pills.length > 0 && (
                            <div className="sources-pop-cams" role="group" aria-label={`${r.label} cameras`}>
                              {pills.map(c => (
                                <button key={c.key} type="button" className={`sources-pop-cam${app.selected === c.key ? ' current' : ''}`} onClick={() => pickCamera(c)}
                                  title={spotlightLayout ? `Put ${c.name} in Spotlight` : `Open ${c.name} live`}>
                                  <Icon name={spotlightLayout ? 'expand' : 'camera'} size={11} />
                                  <span>{c.name}</span>
                                </button>
                              ))}
                              {cams.length > pills.length && (
                                <button type="button" className="sources-pop-cam more" onClick={() => filterTo(r.key)} title={`Show all ${cams.length} ${r.label} cameras`}>
                                  +{cams.length - pills.length} more
                                </button>
                              )}
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
                {unattributedArm && <div className="sources-pop-note"><Icon name="shield" size={12} />Alarm panel: <b>{unattributedArm}</b></div>}
                <button type="button" className="sources-pop-foot" onClick={() => settingsAt('Sources')}>
                  {rows.length ? 'Manage camera sources' : 'Add a camera source'}<Icon name="chevronRight" size={14} />
                </button>
              </div>
            )}
          </div>
          {sourceFilter && (
            <button type="button" className="dash-chip clickable accent dash-filter" onClick={() => app.setSourceFilter(null)}
              title={`Showing only ${filterLabel} cameras — click to show all`} aria-label={`Clear filter ${filterLabel} and show all cameras`}>
              <span className="dash-filter-text">Showing: {filterLabel}</span><Icon name="x" size={12} />
            </button>
          )}
          {onGrid && pages > 1 && !isSpotlight && <span className="dash-chip">Page {page + 1}/{pages}</span>}
          {dnd && <span className="dash-chip warn"><Icon name="moon" size={12} />DND</span>}
          {snoozed && <span className="dash-chip warn"><Icon name="bellOff" size={12} />Snoozed</span>}
          {aiChip && (
            <button type="button" className={`dash-chip clickable${aiChip.accent ? ' accent' : ''}`} onClick={() => settingsAt(aiChip.category, aiChip.tab)}
              title={aiChip.title}>
              <Icon name="sparkles" size={12} />{aiChip.label}
            </button>
          )}
          {onGrid && app.status && <span className="dash-note" role="status">{app.status}</span>}
        </div>
        <nav className="dash-cmds" aria-label="App">
          <div className="cmd-group">
            <button type="button" className={`cmd${onCameras ? ' on' : ''}`} aria-current={onGrid ? 'page' : undefined}
              onClick={toGrid} onMouseEnter={onGrid ? undefined : app.prewarmDashboard} title={onGrid ? 'Live dashboard' : 'Back to the live dashboard'}><Icon name="grid" size={15} /><span>Cameras</span></button>
            <button type="button" className={`cmd${inActivity ? ' on' : ''}`} aria-current={inActivity ? 'page' : undefined}
              onClick={() => { if (name !== 'activity') nav({ name: 'activity' }) }} title="Recorded events and alert history"><Icon name="activity" size={15} /><span>Activity</span></button>
            {name !== 'activity' && (
              <button type="button" className={`cmd${feedOpen ? ' on' : ''}`} aria-pressed={feedOpen} onClick={toggleFeed}
                title={feedOpen ? 'Hide the recent alerts drawer' : 'Show recent alerts beside this screen'}><Icon name="feed" size={15} /><span>Feed</span></button>
            )}
          </div>
          <span className="cmd-divider" aria-hidden="true" />
          <div className="dash-quick" ref={quickRef}>
            <div className="cmd-group">
              <button type="button" className={`cmd quick-trigger${quickOpen ? ' on' : ''}`} aria-haspopup="dialog" aria-expanded={quickOpen} aria-controls="app-quick-panel"
                onClick={() => { setQuickOpen(v => !v); setSourcesOpen(false); void api.savedPopoutCount().then(setSavedPopouts, () => {}) }} title="Quick controls"><Icon name="bolt" size={15} /><span>Quick</span></button>
              <button type="button" className={`cmd${inSettings ? ' on' : ''}`} aria-current={inSettings ? 'page' : undefined} onClick={toSettings} title="Settings"><Icon name="settings" size={15} /><span>Settings</span></button>
              <button type="button" className="cmd lock" onClick={() => { if (name === 'renew') void api.cancelSourceAuth().catch(() => {}); app.lock('Camera access locked.') }} title="Lock camera access"><Icon name="lock" size={15} /><span>Lock</span></button>
            </div>
            {quickOpen && (
              <div id="app-quick-panel" className="quick-pop" role="dialog" aria-label="Quick controls">
                <div className="quick-pop-head">
                  <span className="quick-label"><Icon name="bolt" size={12} />Quick controls</span>
                  <button type="button" className="quick-pop-close" aria-label="Close quick controls" title="Close"
                    onClick={() => { setQuickOpen(false); quickRef.current?.querySelector<HTMLButtonElement>('.quick-trigger')?.focus() }}>
                    <Icon name="x" size={14} />
                  </button>
                </div>

                <section className="quick-sec" aria-labelledby="quick-sec-alerts">
                  <div className="quick-sec-head">
                    <Icon name="bell" size={13} /><span id="quick-sec-alerts">Alerts</span>
                  </div>
                  {snoozed ? (
                    <div className="quick-row warn">
                      <Icon name="bellOff" size={15} className="quick-row-icon" />
                      <span className="quick-row-main">
                        <span className="quick-row-title">Alerts snoozed</span>
                        <span className="quick-row-sub">Until {new Date(snoozeUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                      </span>
                      <button type="button" className="quick-chip-btn" onClick={() => quickSnooze(0)}>Resume alerts</button>
                    </div>
                  ) : (
                    <div className="quick-row">
                      <Icon name="bellOff" size={15} className="quick-row-icon" />
                      <span className="quick-row-main"><span className="quick-row-title">Snooze</span></span>
                      <div className="quick-seg compact" role="group" aria-label="Snooze all alerts">
                        <button type="button" className="quick-opt" onClick={() => quickSnooze(30)} title="Snooze alerts for 30 minutes">30m</button>
                        <button type="button" className="quick-opt" onClick={() => quickSnooze(60)} title="Snooze alerts for 1 hour">1h</button>
                        <button type="button" className="quick-opt" onClick={() => quickSnooze(120)} title="Snooze alerts for 2 hours">2h</button>
                      </div>
                    </div>
                  )}
                  <button type="button" className={`quick-row toggle${dnd ? ' warn' : ''}`} role="switch" aria-checked={dnd} onClick={quickDnd}>
                    <Icon name="moon" size={15} className="quick-row-icon" />
                    <span className="quick-row-main">
                      <span className="quick-row-title">Do Not Disturb</span>
                      <span className="quick-row-sub">{dnd ? 'On — alerts are silenced' : 'Off'}</span>
                    </span>
                    <span className={`quick-switch${dnd ? ' on' : ''}`} aria-hidden="true"><span /></span>
                  </button>
                </section>

                {snoozedCams.length > 0 && (
                  <section className="quick-sec" aria-labelledby="quick-sec-snoozed">
                    <div className="quick-sec-head">
                      <Icon name="bellOff" size={13} /><span id="quick-sec-snoozed">Snoozed cameras</span>
                      <span className="quick-count">{snoozedCams.length}</span>
                    </div>
                    <ul className="quick-cams">
                      {snoozedCams.map(cam => (
                        <li key={cam.key} className="quick-cam">
                          <Icon name="camera" size={13} />
                          <span className="quick-cam-name" title={cam.name}>{cam.name}</span>
                          <span className="quick-cam-until">until {new Date(camSnoozeFor(cam.key)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                          <button type="button" className="quick-chip-btn" onClick={() => quickSnoozeCam(cam, 0)} aria-label={`Resume ${cam.name}`}>Resume</button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                <section className="quick-sec" aria-labelledby="quick-sec-layout">
                  <div className="quick-sec-head">
                    <Icon name="layout" size={13} /><span id="quick-sec-layout">Dashboard layout</span>
                  </div>
                  <div className="quick-seg" role="group" aria-label="Dashboard layout">
                    {([['Spotlight', 5], ['Auto', 0], ['1', 1], ['4', 4], ['6', 6], ['9', 9]] as const).map(([label, val]) => (
                      <button key={val} type="button" className={`quick-opt${layoutMode === val ? ' on' : ''}${val === 5 ? ' wide' : ''}`} aria-pressed={layoutMode === val}
                        onClick={() => quickLayout(val)} title={val === 5 ? 'Spotlight layout' : val === 0 ? 'Automatic grid' : `${val} camera${val === 1 ? '' : 's'} per page`}>{label}</button>
                    ))}
                  </div>
                </section>

                <section className="quick-sec" aria-labelledby="quick-sec-patrol">
                  <div className="quick-sec-head">
                    <Icon name="refresh" size={13} /><span id="quick-sec-patrol">Camera patrol</span>
                  </div>
                  <div className="quick-seg" role="group" aria-label="Camera patrol interval">
                    {([['Off', 0], ['10s', 10], ['20s', 20], ['30s', 30]] as const).map(([label, sec]) => (
                      <button key={sec} type="button" className={`quick-opt${patrolSec === sec ? ' on' : ''}`} aria-pressed={patrolSec === sec}
                        onClick={() => quickPatrol(sec)} title={sec ? `Cycle pages every ${sec} seconds` : 'Patrol off'}>{label}</button>
                    ))}
                  </div>
                </section>

                {savedPopouts > 0 && (
                  <button type="button" className="sources-pop-foot quick-pop-foot" onClick={() => {
                    void api.restorePopouts().then(n => app.toast(n > 0 ? `Restored ${n} pop-out window${n === 1 ? '' : 's'}.` : 'Saved pop-out windows are already open.'))
                  }}>
                    <span className="quick-pop-foot-label"><Icon name="popout" size={14} />Restore pop-outs<span className="quick-count">{savedPopouts}</span></span>
                    <Icon name="chevronRight" size={14} />
                  </button>
                )}
                <button type="button" className="sources-pop-foot quick-pop-foot quick-shortcuts" title="Show keyboard shortcuts (?)"
                  onClick={() => { setQuickOpen(false); openShortcuts() }}>
                  <span className="quick-pop-foot-label"><Icon name="keyboard" size={14} />Keyboard shortcuts</span>
                  <kbd className="quick-kbd" aria-hidden="true">?</kbd>
                </button>
              </div>
            )}
          </div>
        </nav>
      </header>
    </div>
  )
}
