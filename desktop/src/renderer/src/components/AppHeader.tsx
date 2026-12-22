import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Button } from './ui'
import { Icon } from './Icon'
import { markIcon } from '../icons'
import { bool, num, useApp, type AppContext, type Screen } from '../state'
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
const isArmed = (arm: string): boolean => !!arm && !/disarm|\boff\b|idle/i.test(arm)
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
      if (!a.arm) continue
      const row = find(a.sourceId, a.sourceName)
      if (row) row.arm = a.arm
      else rows.push({ key: a.sourceId, label: a.sourceName || 'Alarm panel', providerId: '', status: null, cameras: 0, arm: a.arm })
    }
  } else if (overview?.arm) {
    // Older backends report one alarm mode: pin it to the only source, or the only plugin source, if unambiguous.
    const plugins = rows.filter(r => r.providerId && !(r.providerId in PROVIDER_TYPE))
    const owner = rows.length === 1 ? rows[0] : plugins.length === 1 ? plugins[0] : undefined
    if (owner) owner.arm = overview.arm
    else unattributedArm = overview.arm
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
  const { cameras, overview, screen } = app
  const name = screen.name
  const onGrid = name === 'grid'
  const [quickOpen, setQuickOpen] = useState(false)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [savedPopouts, setSavedPopouts] = useState(0)
  const sourcesRef = useRef<HTMLDivElement>(null)

  // The alarm mode lives in the overview, so make sure it is loaded on every screen (cached for 60s).
  useEffect(() => { void app.loadOverview(false) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // Quick controls and the sources popover close whenever the screen changes underneath them.
  useEffect(() => { if (!onGrid) setQuickOpen(false); setSourcesOpen(false) }, [name]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!quickOpen && !sourcesOpen) return
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('.backdrop')) return
      e.stopPropagation()
      if (sourcesOpen) { setSourcesOpen(false); sourcesRef.current?.querySelector<HTMLButtonElement>('.dash-status')?.focus() } else setQuickOpen(false)
    }
    const down = (e: MouseEvent): void => { if (sourcesOpen && sourcesRef.current && !sourcesRef.current.contains(e.target as Node)) setSourcesOpen(false) }
    window.addEventListener('keydown', key, true)
    window.addEventListener('mousedown', down, true)
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('mousedown', down, true) }
  }, [quickOpen, sourcesOpen])

  const snoozeUntil = num(app.prefs.alerts, 'snoozeUntil', 0)
  const snoozed = snoozeUntil > Date.now()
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
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes()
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
    const reportedArm = overview?.sourceArms?.length === 1 ? overview.sourceArms[0].arm : (overview?.arm && overview.arm !== 'Unknown' && !overview.arm.includes('/') ? overview.arm : '')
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
    const foregroundAllowed = name === 'settings' || (onGrid && localOnDash)
    if (!foregroundAllowed) {
      return {
        label: 'AI paused · Viewing',
        accent: false,
        category: 'AI camera settings',
        tab: 'speed',
        title: onGrid
          ? 'Smart detection pauses while watching the dashboard — click to change'
          : 'Smart detection pauses while viewing a camera or other screens — resumes when ArgusView is minimized'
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
  const statusTitle = [
    `${camTotal} camera${camTotal === 1 ? '' : 's'} on the dashboard`,
    ...rows.map(r => `${r.label} — ${healthLabel(r)} · ${r.cameras} camera${r.cameras === 1 ? '' : 's'}${r.arm ? ` · ${r.arm}` : ''}`),
    ...(unattributedArm ? [`Alarm: ${unattributedArm} (last checked)`] : []),
    ...(dnd ? ['Do Not Disturb is on'] : []),
    'Click for camera source status'
  ].join('\n')
  const camSnoozeFor = (key: string): number => { const u = num(app.prefs.alerts, 'snoozeCam:' + key, 0); return u > Date.now() ? u : 0 }
  const snoozedCams = cameras.filter(c => camSnoozeFor(c.key) > 0)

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
            <button type="button" className={`dash-status${sourcesOpen ? ' open' : ''}`} title={sourcesOpen ? undefined : statusTitle}
              aria-haspopup="dialog" aria-expanded={sourcesOpen} aria-controls="app-sources-popover"
              onClick={() => { setSourcesOpen(v => !v); setQuickOpen(false) }}>
              <span className={`dash-dot ${pillTone}`} aria-hidden="true" />
              <span className="dash-count">{camTotal} camera{camTotal === 1 ? '' : 's'}</span>
              {segments.map((seg, i) => (
                <span key={i} className="dash-seg"><span className="dash-sep" aria-hidden="true">·</span>{seg}</span>
              ))}
              <Icon name="chevronDown" size={12} className="dash-status-chev" />
            </button>
            {sourcesOpen && (
              <div id="app-sources-popover" className="sources-pop glass" role="dialog" aria-label="Camera sources status">
                <div className="sources-pop-head">
                  <span className="quick-label">Camera sources</span>
                  <span className="sources-pop-total">{app.allCameras.length} camera{app.allCameras.length === 1 ? '' : 's'} · {rows.length} source{rows.length === 1 ? '' : 's'}</span>
                </div>
                {rows.length === 0 ? (
                  <div className="sources-pop-empty">No camera sources connected yet.</div>
                ) : (
                  <ul className="sources-pop-list">
                    {rows.map(r => {
                      const tone = healthTone(r)
                      return (
                        <li key={r.key} className="sources-pop-row">
                          <span className={`dash-dot ${tone === 'ok' ? 'ok' : tone}`} aria-hidden="true" />
                          <span className="sources-pop-main">
                            <span className="sources-pop-name">{r.label}</span>
                            <span className="sources-pop-sub">{providerType(r.providerId)} · <span className={`sources-pop-health ${tone}`}>{healthLabel(r)}</span></span>
                          </span>
                          <span className="sources-pop-meta">
                            {r.arm && <span className={`arm-badge${isArmed(r.arm) ? ' armed' : ''}`} title="Alarm mode (last checked)"><Icon name="shield" size={11} />{r.arm}</span>}
                            <span className="sources-pop-count" title={`${r.cameras} camera${r.cameras === 1 ? '' : 's'}`}><Icon name="camera" size={12} />{r.cameras}</span>
                          </span>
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
            <button type="button" className={`cmd${feedOpen ? ' on' : ''}`} aria-pressed={feedOpen} onClick={toggleFeed}
              title={feedOpen ? 'Hide the recent alerts drawer' : 'Show recent alerts beside this screen'}><Icon name="feed" size={15} /><span>Feed</span></button>
          </div>
          <span className="cmd-divider" aria-hidden="true" />
          <div className="cmd-group">
            <button type="button" className={`cmd${quickOpen ? ' on' : ''}`} aria-expanded={quickOpen} aria-controls="app-quick-panel"
              onClick={() => { setQuickOpen(v => !v); setSourcesOpen(false); void api.savedPopoutCount().then(setSavedPopouts, () => {}) }} title="Quick controls"><Icon name="bolt" size={15} /><span>Quick</span></button>
            <button type="button" className={`cmd${inSettings ? ' on' : ''}`} aria-current={inSettings ? 'page' : undefined} onClick={toSettings} title="Settings"><Icon name="settings" size={15} /><span>Settings</span></button>
            <button type="button" className="cmd lock" onClick={() => { if (name === 'renew') void api.cancelSourceAuth().catch(() => {}); app.lock('Camera access locked.') }} title="Lock camera access"><Icon name="lock" size={15} /><span>Lock</span></button>
          </div>
        </nav>
      </header>
      {quickOpen && (
        <div id="app-quick-panel" className="quick-panel glass" role="region" aria-label="Quick controls">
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
            {([['Spotlight', 5], ['Auto', 0], ['1', 1], ['4', 4], ['6', 6], ['9', 9]] as const).map(([label, val]) => (
              <Button key={val} className={`small${layoutMode === val ? ' primary' : ''}`} onClick={() => quickLayout(val)}>{label}</Button>
            ))}
          </div>
          <div className="quick-group">
            <span className="quick-label">Patrol</span>
            {([['Off', 0], ['10s', 10], ['20s', 20], ['30s', 30]] as const).map(([label, sec]) => (
              <Button key={sec} className={`small${patrolSec === sec ? ' primary' : ''}`} onClick={() => quickPatrol(sec)}>{label}</Button>
            ))}
            {savedPopouts > 0 && (
              <Button className="small" onClick={() => {
                void api.restorePopouts().then(n => app.toast(n > 0 ? `Restored ${n} pop-out window${n === 1 ? '' : 's'}.` : 'Saved pop-out windows are already open.'))
              }}><Icon name="popout" size={13} /> Restore pop-outs ({savedPopouts})</Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
