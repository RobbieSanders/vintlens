import { useEffect, useState } from 'react'
import { api, message } from '../../api'
import { Button, Hint, MultiChoiceDialog, Section, Toggle } from '../../components/ui'
import { bool, minuteLabel, num, str, useApp } from '../../state'
import type { Kit } from './kit'
import { summary } from './notificationSummary'

export function NotificationSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const a = kit.a
  const [cams, setCams] = useState<{ key: string; name: string; enabled: boolean }[] | null>(null)
  const [editCams, setEditCams] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const enabled = bool(a, 'enabled', false), setupDone = bool(a, 'notificationSetupDone', false)
  useEffect(() => { api.alertCameras().then(setCams, e => app.setStatus(message(e))) }, [app.prefs]) // eslint-disable-line react-hooks/exhaustive-deps
  const setup = (): void => app.go({ name: 'setup', returnTo: 'settings' })

  return <>
    {!setupDone && !enabled ? (
      <div className="summary-card glass">
        <div style={{ fontSize: 17, fontWeight: 600 }}>Get alerts for your cameras</div>
        <div className="line">Answer four quick questions: which cameras, which events, when, and how alerts should appear.</div>
        <Button primary onClick={setup}>Set up notifications</Button>
      </div>
    ) : (
      <div className="summary-card glass">
        <Toggle label="Camera notifications" checked={enabled} onChange={v => { if (v && !setupDone) setup(); else kit.set('alerts', 'enabled', v) }} />
        {cams && summary(a, cams.filter(c => c.enabled).length, cams.length).map(line => {
          const [label, ...rest] = line.split(': ')
          return <div className="line" key={line}>{label}: <b>{rest.join(': ')}</b></div>
        })}
        <div className="toolbar"><Button onClick={setup}>Run quick setup again</Button><Button onClick={() => setAdvanced(v => !v)}>{advanced ? 'Hide advanced settings' : 'Advanced settings'}</Button></div>
      </div>
    )}
    {advanced && <>
      <Section>General</Section>
      {kit.toggle('Start in the background when Windows starts', 'startWithWindows', true)}
      {kit.toggle('Do not disturb', 'dnd', false)}
      {kit.toggle('Instant alerts when available', 'realtime', false)}
      <Hint>Receives camera updates as they happen. Regular event checks continue if instant updates are unavailable. While notifications are on, closing the window keeps VintLens running in the system tray.</Hint>
      {kit.toggle('Play notification sound', 'chime', false)}
      <Section>Which events to show</Section>
      <Button className="block" onClick={() => kit.ask({ title: 'Alert preset', options: ['Casual', 'Balanced', 'Security'], selected: str(a, 'profile', 'Custom'),
        apply: v => { void api.applyProfile(v).then(app.setPrefs) } })}>Alert preset: {str(a, 'profile', 'Custom')}</Button>
      <Button className="block" onClick={() => setEditCams(true)}>Choose cameras</Button>
      {kit.toggle('Doorbell rings', 'doorbell', true)}
      {kit.toggle('People detected', 'person', bool(a, 'motion', false))}
      {kit.toggle('People lingering', 'linger', true)}
      {kit.toggle('Other motion', 'motion', false)}
      <Section>When to notify</Section>
      {kit.toggle('Home / Armed Stay', 'stay', true)}
      {kit.toggle('Away / Armed Away', 'away', true)}
      {kit.toggle('Disarmed', 'disarmed', false)}
      <Section>Quiet hours</Section>
      {kit.toggle('Schedule quiet hours', 'quietEnabled', false)}
      {bool(a, 'quietEnabled', false) && <>
        <Button className="block" onClick={() => kit.askTime('Quiet hours start', 'quietStart', num(a, 'quietStart', 1320))}>Starts at {minuteLabel(num(a, 'quietStart', 1320))}</Button>
        <Button className="block" onClick={() => kit.askTime('Quiet hours end', 'quietEnd', num(a, 'quietEnd', 420))}>Ends at {minuteLabel(num(a, 'quietEnd', 420))}</Button>
        {kit.toggle('Allow highest-priority alerts', 'quietOverride', false)}
      </>}
      <Section>Manage alerts</Section>
      <Button className="block" onClick={() => { const show = (): void => { void api.alertHistory().then(body => kit.showText('Notification history (local)', body, show)) }; show() }}>Notification history</Button>
      <Button className="block" onClick={() => app.setSettingsCategory('Popups')}>Popup appearance & tests</Button>
    </>}
    {editCams && cams && <MultiChoiceDialog title="Camera notifications" options={cams.map(c => c.name)} checked={cams.map(c => c.enabled)} onClose={() => setEditCams(false)}
      onSave={checked => { const values = Object.fromEntries(cams.map((c, i) => [c.key, checked[i]])); setEditCams(false); void api.setAlertCameras(values).then(app.setPrefs) }} />}
  </>
}
