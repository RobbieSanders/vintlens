// Settings shell: category navigation plus a clear way back to the cameras.
import { useEffect } from 'react'
import { api } from '../../api'
import { Button, Heading, Section } from '../../components/ui'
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

const CATEGORIES = ['Cameras', 'Playback', 'Security', 'Notifications', 'Local detection', 'Popups', 'Diagnostics', 'Account'] as const

export function Settings(): React.JSX.Element {
  const app = useApp()
  const { kit, dialogs } = useKit()
  const category = app.settingsCategory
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
      case 'Local detection': return <LocalDetectionSettings kit={kit} />
      case 'Popups': return <PopupSettings kit={kit} />
      case 'Diagnostics': return <DiagnosticsSettings kit={kit} />
      default: return <AccountSettings kit={kit} />
    }
  }

  return (
    <div className="page">
      <Heading title="Settings" status={app.status || 'Manage your cameras, privacy and notifications'} back={{ label: 'Back to cameras', onClick: close }}
        actions={<div className="actions"><Button primary onClick={close}>Done</Button></div>} />
      <div className="settings">
        <nav aria-label="Settings categories">
          {CATEGORIES.map(c => <Button key={c} className={category === c ? 'current' : ''} onClick={() => { app.setStatus(''); app.setSettingsCategory(c) }}>{category === c ? '●  ' : ''}{c}</Button>)}
        </nav>
        <div className="content glass">
          <Section>{category}</Section>
          {content()}
        </div>
      </div>
      {dialogs}
    </div>
  )
}
