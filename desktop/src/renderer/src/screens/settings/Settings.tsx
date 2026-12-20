// Settings shell: category navigation plus a clear way back to the cameras.
import { useEffect } from 'react'
import { api } from '../../api'
import { Button, Heading } from '../../components/ui'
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

const CATEGORIES = [
  { id: 'Cameras', icon: '📷', subtitle: 'Dashboard grid, favorites, camera discovery and Activity thumbnails' },
  { id: 'Playback', icon: '▶', subtitle: 'Live streaming, local DVR rewind buffer and video compatibility' },
  { id: 'Security', icon: '🔒', subtitle: 'PIN prompt schedule, idle lock and wake protection' },
  { id: 'Notifications', icon: '🔔', subtitle: 'Master alert switch, Vivint cloud events, armed modes and quiet hours' },
  { id: 'AI camera settings', icon: '🎯', subtitle: 'Offline Local AI on this PC — D-FINE-M / YOLOX-s, detection zones, object types and live test (separate from Vivint)' },
  { id: 'Popups', icon: '🪟', subtitle: 'Always-on-top alert window position, monitor, preview and tests' },
  { id: 'Diagnostics', icon: '🛠', subtitle: 'Safe bug reports, live status and advanced troubleshooting' },
  { id: 'Account', icon: '👤', subtitle: 'Vivint session renewal, automatic updates and license notices' }
] as const

export function Settings(): React.JSX.Element {
  const app = useApp()
  const { kit, dialogs } = useKit()
  const category = app.settingsCategory
  const active = CATEGORIES.find(c => c.id === category) ?? CATEGORIES[0]
  const close = (): void => app.go({ name: 'grid' })

  useEffect(() => {
    api.accessState().then(state => { if (state.settingsUntil <= Date.now()) app.go({ name: 'settingsPin', then: 'settings' }) }, () => {})
  }, [app.prefs]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !document.querySelector('.backdrop')) close() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const content = (): React.JSX.Element => {
    switch (category) {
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

  return (
    <div className="page">
      <Heading title="Settings" status={app.status || 'Manage your cameras, privacy and notifications'} back={{ label: 'Back to cameras', onClick: close, onMouseEnter: app.prewarmDashboard }}
        actions={<div className="actions"><Button primary onClick={close} onMouseEnter={app.prewarmDashboard}>Done</Button></div>} />
      <div className="settings">
        <nav aria-label="Settings categories">
          {CATEGORIES.map(c => (
            <button key={c.id} type="button" className={`nav-item${category === c.id ? ' current' : ''}`}
              onClick={() => { app.setStatus(''); app.setSettingsCategory(c.id) }}>
              <span className="nav-icon" aria-hidden="true">{c.icon}</span>
              <span>{c.id}</span>
            </button>
          ))}
        </nav>
        <div className="content">
          <div className="settings-head">
            <h2>{active.id}</h2>
            <p>{active.subtitle}</p>
          </div>
          <div className="settings-cards">
            {content()}
          </div>
        </div>
      </div>
      {dialogs}
    </div>
  )
}
