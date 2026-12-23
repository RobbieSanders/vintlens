// Settings shell: category navigation plus a clear way back to the cameras.
import { useCallback, useEffect, useRef } from 'react'
import { api } from '../../api'
import { Button, Heading } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { useApp } from '../../state'
import { AccountSettings } from './AccountSettings'
import { CamerasSettings } from './CamerasSettings'
import { DiagnosticsSettings } from './DiagnosticsSettings'
import { useKit } from './kit'
import { LocalDetectionSettings } from './LocalDetectionSettings'
import { NotificationSettings } from './NotificationSettings'
import { PlaybackSettings } from './PlaybackSettings'
import { PopupSettings } from './PopupSettings'
import { SecuritySettings } from './SecuritySettings'
import { SourcesSettings } from './SourcesSettings'

// `id` is the stable internal key used for navigation; `label` is what people see.
const CATEGORIES = [
  { id: 'Sources', label: 'Camera sources', icon: 'signal', subtitle: 'Add IP cameras, smart-home hubs, or connector plugins.' },
  { id: 'Cameras', label: 'Cameras', icon: 'camera', subtitle: 'Choose your dashboard layout, favorite cameras and which cameras to show.' },
  { id: 'Playback', label: 'Video & playback', icon: 'play', subtitle: 'How live video plays, instant rewind, and fixes for choppy video.' },
  { id: 'Security', label: 'Privacy & PIN', icon: 'shield', subtitle: 'When ArgusView asks for your PIN and how your cameras stay private.' },
  { id: 'Notifications', label: 'Notifications', icon: 'bell', subtitle: 'Choose what alerts you, when it alerts you, and quiet times.' },
  { id: 'AI camera settings', label: 'Smart detection', icon: 'sparkles', subtitle: 'Spots people, vehicles and animals right on this computer — fewer false alarms, nothing sent to the cloud.' },
  { id: 'Popups', label: 'Alert popups', icon: 'window', subtitle: 'Where alert windows appear, how big they are and how long they stay.' },
  { id: 'Diagnostics', label: 'Help & troubleshooting', icon: 'lifeBuoy', subtitle: 'Send a problem report to the developer or check what’s going on behind the scenes.' },
  { id: 'Account', label: 'App & updates', icon: 'info', subtitle: 'Reset this PC, app updates and information about ArgusView.' }
] as const

// Soft ambient glow that trails the pointer. Settings-only (never mounted on live video screens),
// one passive listener, rAF-throttled, and skipped entirely for reduced-motion users.
function useCursorGlow(): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0
    let x = 0
    let y = 0
    const paint = (): void => {
      frame = 0
      const el = ref.current
      if (!el) return
      el.style.setProperty('--cursor-x', `${x}px`)
      el.style.setProperty('--cursor-y', `${y}px`)
      el.classList.add('on')
    }
    const move = (e: PointerEvent): void => {
      x = e.clientX
      y = e.clientY
      if (!frame) frame = requestAnimationFrame(paint)
    }
    const leave = (): void => {
      if (frame) { cancelAnimationFrame(frame); frame = 0 }
      ref.current?.classList.remove('on')
    }
    const root = document.documentElement
    window.addEventListener('pointermove', move, { passive: true })
    root.addEventListener('pointerleave', leave, { passive: true })
    return () => {
      window.removeEventListener('pointermove', move)
      root.removeEventListener('pointerleave', leave)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
  return ref
}

export function Settings(): React.JSX.Element {
  const glow = useCursorGlow()
  const app = useApp()
  const { kit, dialogs } = useKit()
  const category = app.settingsCategory
  const active = CATEGORIES.find(c => c.id === category) ?? CATEGORIES[0]
  const close = useCallback((): void => { app.setSettingsFocused(false); app.go({ name: 'grid' }) }, [app])

  useEffect(() => {
    api.accessState().then(state => { if (state.settingsUntil <= Date.now()) app.go({ name: 'settingsPin', then: 'settings' }) }, () => {})
  }, [app.prefs]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.backdrop')) close() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [close])

  const content = (): React.JSX.Element => {
    switch (active.id) {
      case 'Sources': return <SourcesSettings />
      case 'Cameras': return <CamerasSettings kit={kit} />
      case 'Playback': return <PlaybackSettings kit={kit} />
      case 'Security': return <SecuritySettings kit={kit} />
      case 'Notifications': return <NotificationSettings kit={kit} />
      case 'AI camera settings': return <LocalDetectionSettings kit={kit} />
      case 'Popups': return <PopupSettings kit={kit} />
      case 'Diagnostics': return <DiagnosticsSettings kit={kit} />
      default: return <AccountSettings kit={kit} />
    }
  }

  // First run: just the Add-a-camera wizard, centered on its own (same 'settings' screen, so the PIN timer still applies).
  if (app.settingsFocused && active.id === 'Sources') {
    return (
      <div className="page first-run-page glow-host">
        <div ref={glow} className="cursor-glow" aria-hidden="true" />
        <div className="first-run">
          <div className="first-run-intro">
            <span className="first-run-kicker"><Icon name="sparkles" size={13} /> Getting started</span>
            <h2>Add your first camera</h2>
            <p>Three quick steps — choose how your camera connects, sign in, and watch it live.</p>
          </div>
          <SourcesSettings focused />
          <div className="first-run-foot">
            <button type="button" className="link-btn" onClick={close} onMouseEnter={app.prewarmDashboard}>
              <Icon name="chevronLeft" size={13} /> Back to dashboard
            </button>
            <span className="first-run-dot" aria-hidden="true">·</span>
            <button type="button" className="link-btn" onClick={() => { app.setStatus(''); app.setSettingsFocused(false) }}>
              All settings <Icon name="chevronRight" size={13} />
            </button>
          </div>
        </div>
        {dialogs}
      </div>
    )
  }

  return (
    <div className="page glow-host">
      <div ref={glow} className="cursor-glow" aria-hidden="true" />
      <Heading title="Settings" status={app.status || 'Manage your cameras, privacy and notifications'} back={{ label: 'Back to cameras', onClick: close, onMouseEnter: app.prewarmDashboard }}
        actions={<div className="actions"><Button primary onClick={close} onMouseEnter={app.prewarmDashboard}>Done</Button></div>} />
      <div className="settings">
        <nav aria-label="Settings categories">
          {CATEGORIES.map(c => (
            <button key={c.id} type="button" className={`nav-item${category === c.id ? ' current' : ''}`}
              onClick={() => { app.setStatus(''); app.setSettingsCategory(c.id) }}>
              <span className="nav-icon" aria-hidden="true"><Icon name={c.icon} size={17} /></span>
              <span>{c.label}</span>
            </button>
          ))}
        </nav>
        <div className="content">
          <div className="settings-head">
            <span className="settings-head-icon" aria-hidden="true"><Icon name={active.icon} size={22} strokeWidth={1.5} /></span>
            <div>
              <h2>{active.label}</h2>
              <p>{active.subtitle}</p>
            </div>
          </div>
          <div className={`settings-cards${active.id === 'Sources' || active.id === 'AI camera settings' ? ' single' : ''}`}>
            {content()}
          </div>
        </div>
      </div>
      {dialogs}
    </div>
  )
}
