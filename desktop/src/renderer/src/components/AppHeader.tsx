import { useEffect, useState } from 'react'
import { api } from '../api'
import { Button } from './ui'
import { Icon } from './Icon'
import { markIcon } from '../icons'
import { bool, num, useApp, type Screen } from '../state'
import type { CameraView } from '../../../shared/types'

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
  const [savedPopouts, setSavedPopouts] = useState(0)

  // Quick controls close whenever the screen changes underneath them.
  useEffect(() => { if (!onGrid) setQuickOpen(false) }, [name]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!quickOpen) return
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !document.querySelector('.backdrop')) { e.stopPropagation(); setQuickOpen(false) } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [quickOpen])

  const snoozeUntil = num(app.prefs.alerts, 'snoozeUntil', 0)
  const snoozed = snoozeUntil > Date.now()
  const dnd = bool(app.prefs.alerts, 'dnd', false)
  const feedOpen = bool(app.prefs.layout, 'alertFeedOpen', false)
  const layoutMode = num(app.prefs.layout, 'layout', 0)
  const patrolSec = num(app.prefs.layout, 'patrolSeconds', 0)
  const isSpotlight = layoutMode === 5 && cameras.length >= 2 && !bool(app.prefs.alerts, 'lowMemory', false)
  const pages = Math.max(1, Math.ceil(cameras.length / app.capacity()))
  const page = Math.max(0, Math.min(app.gridPage, pages - 1))
  const localAiOn = bool(app.prefs.alerts, 'enabled', false) && bool(app.prefs.alerts, 'localDetectionEnabled', true)
  const localOnDash = bool(app.prefs.alerts, 'localRunOnDashboard', false)
  const armState = overview?.arm ?? ''
  const armTone = /disarm|off/i.test(armState) ? 'idle' : armState ? 'armed' : 'idle'
  const statusTitle = `${cameras.length} cameras${armState ? `  ·  ${armState} (last checked)` : ''}${dnd ? '  ·  Do Not Disturb' : ''}`
  const camSnoozeFor = (key: string): number => { const u = num(app.prefs.alerts, 'snoozeCam:' + key, 0); return u > Date.now() ? u : 0 }
  const snoozedCams = cameras.filter(c => camSnoozeFor(c.key) > 0)

  const inActivity = name === 'activity' || name === 'event' || name === 'recorded'
  const inSettings = name === 'settings' || name === 'changePin' || name === 'setup'

  /** Navigate away from the current screen, releasing any in-flight connector sign-in first. */
  const nav = (next: Screen): void => {
    if (name === 'renew') void api.cancelSourceAuth().catch(() => {})
    setQuickOpen(false)
    app.go(next)
  }
  const toGrid = (): void => { if (!onGrid) nav({ name: 'grid' }) }
  const toggleFeed = (): void => {
    if (onGrid) { void app.setPref('layout', 'alertFeedOpen', !feedOpen); return }
    if (!feedOpen) void app.setPref('layout', 'alertFeedOpen', true)
    nav({ name: 'grid' })
  }
  const toSettings = (): void => {
    if (name === 'settings') return
    if (name === 'renew') void api.cancelSourceAuth().catch(() => {})
    setQuickOpen(false)
    app.openSettings()
  }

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
          <span className="dash-status" title={statusTitle}>
            <span className={`dash-dot ${cameras.length ? armTone : 'off'}`} aria-hidden="true" />
            {cameras.length} camera{cameras.length === 1 ? '' : 's'}
            {armState && <><span className="dash-sep" aria-hidden="true">·</span>{armState}</>}
          </span>
          {onGrid && pages > 1 && !isSpotlight && <span className="dash-chip">Page {page + 1}/{pages}</span>}
          {dnd && <span className="dash-chip warn"><Icon name="moon" size={12} />DND</span>}
          {snoozed && <span className="dash-chip warn"><Icon name="bellOff" size={12} />Snoozed</span>}
          {localAiOn && <span className={`dash-chip${localOnDash ? ' accent' : ''}`} title={localOnDash ? 'Smart detection is running' : 'Smart detection pauses while you watch the dashboard'}><Icon name="sparkles" size={12} />{localOnDash ? 'Smart detection' : 'Detection paused'}</span>}
          {onGrid && app.status && <span className="dash-note" role="status">{app.status}</span>}
        </div>
        <nav className="dash-cmds" aria-label="App">
          <div className="cmd-group">
            <button type="button" className={`cmd${name === 'list' ? ' on' : ''}`} aria-current={name === 'list' ? 'page' : undefined}
              onClick={() => { if (name !== 'list') nav({ name: 'list' }) }} title="Browse every camera, including hidden ones"><Icon name="grid" size={15} /><span>All cameras</span></button>
            <button type="button" className={`cmd${inActivity ? ' on' : ''}`} aria-current={inActivity ? 'page' : undefined}
              onClick={() => { if (name !== 'activity') nav({ name: 'activity' }) }} title="Recorded events and alert history"><Icon name="activity" size={15} /><span>Activity</span></button>
            <button type="button" className={`cmd${onGrid && feedOpen ? ' on' : ''}`} aria-pressed={onGrid && feedOpen} onClick={toggleFeed}
              title={onGrid ? 'Toggle live alert feed sidebar' : 'Open the live dashboard with the alert feed'}><Icon name="feed" size={15} /><span>Feed</span></button>
          </div>
          <span className="cmd-divider" aria-hidden="true" />
          <div className="cmd-group">
            <button type="button" className={`cmd${quickOpen ? ' on' : ''}`} aria-expanded={quickOpen} aria-controls="app-quick-panel"
              onClick={() => { setQuickOpen(v => !v); void api.savedPopoutCount().then(setSavedPopouts, () => {}) }} title="Quick controls"><Icon name="bolt" size={15} /><span>Quick</span></button>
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
            {([['Auto', 0], ['Spotlight', 5], ['1', 1], ['4', 4], ['6', 6], ['9', 9]] as const).map(([label, val]) => (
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
