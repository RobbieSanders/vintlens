import { useEffect, useState } from 'react'
import { api, message } from '../../api'
import { Button, Hint, MultiChoiceDialog, Section, Toggle } from '../../components/ui'
import { bool, minuteLabel, num, str, useApp } from '../../state'
import { zoneSummary } from '../../../../shared/zones'
import { SettingRow, SettingsCard, type Kit } from './kit'
import { ZoneEditor } from './ZoneEditor'
import { summary } from './notificationSummary'

export function NotificationSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const a = kit.a
  const [cams, setCams] = useState<{ key: string; name: string; enabled: boolean }[] | null>(null)
  const [editCams, setEditCams] = useState(false)
  const [zoneCamera, setZoneCamera] = useState<{ key: string; name: string } | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const enabled = bool(a, 'enabled', false), setupDone = bool(a, 'notificationSetupDone', false)
  const zoneFor = (key: string): string => str(a, 'aiZone:' + key, '') || str(a, 'aiZone', 'Full frame')
  useEffect(() => { api.alertCameras().then(setCams, e => app.setStatus(message(e))) }, [app.prefs]) // eslint-disable-line react-hooks/exhaustive-deps
  const setup = (): void => app.go({ name: 'setup', returnTo: 'settings' })

  return <>
    {!setupDone && !enabled ? (
      <SettingsCard>
        <div style={{ fontSize: 16, fontWeight: 600 }}>Get alerts for your cameras</div>
        <div className="hint" style={{ margin: 0 }}>Answer four quick questions: which cameras, which events, when, and how alerts should appear.</div>
        <div className="action-row">
          <Button primary onClick={setup}>Set up notifications</Button>
        </div>
      </SettingsCard>
    ) : (
      <SettingsCard>
        <Toggle label="Camera notifications" checked={enabled} onChange={v => { if (v && !setupDone) setup(); else kit.set('alerts', 'enabled', v) }} />
        {cams && (
          <div className="summary-lines">
            {summary(a, cams.filter(c => c.enabled).length, cams.length).map(line => {
              const [label, ...rest] = line.split(': ')
              return <div className="line" key={line}>{label}: <b>{rest.join(': ')}</b></div>
            })}
          </div>
        )}
        <div className="action-row">
          <Button onClick={setup}>Run quick setup</Button>
          <Button onClick={() => setAdvanced(v => !v)}>{advanced ? 'Hide advanced' : 'Advanced settings'}</Button>
        </div>
      </SettingsCard>
    )}
    {advanced && <>
      <SettingsCard>
        <Section>General</Section>
        {kit.toggle('Start in the background when Windows starts', 'startWithWindows', true)}
        {kit.toggle('Do not disturb', 'dnd', false)}
        {kit.toggle('Instant alerts when available', 'realtime', false)}
        {kit.toggle('Play notification sound', 'chime', false)}
        <Hint>While notifications are on, closing the window keeps VintLens running in the system tray.</Hint>
      </SettingsCard>
      <SettingsCard>
        <Section>Which events to show</Section>
        <SettingRow title="Alert preset" value={str(a, 'profile', 'Custom')}
          onClick={() => kit.ask({ title: 'Alert preset', options: ['Casual', 'Balanced', 'Security'], selected: str(a, 'profile', 'Custom'),
            apply: v => { void api.applyProfile(v).then(app.setPrefs) } })} />
        <SettingRow title="Monitored cameras" value={cams ? `${cams.filter(c => c.enabled).length} of ${cams.length}` : 'Choose'} onClick={() => setEditCams(true)} />
        {kit.toggle('Doorbell rings', 'doorbell', true)}
        {kit.toggle('People detected', 'person', bool(a, 'motion', false))}
        {kit.toggle('People lingering', 'linger', true)}
        {kit.toggle('Other motion', 'motion', false)}
      </SettingsCard>
      <SettingsCard>
        <Section>When to notify</Section>
        {kit.toggle('Home / Armed Stay', 'stay', true)}
        {kit.toggle('Away / Armed Away', 'away', true)}
        {kit.toggle('Disarmed', 'disarmed', false)}
      </SettingsCard>
      <SettingsCard>
        <Section>Quiet hours</Section>
        {kit.toggle('Schedule quiet hours', 'quietEnabled', false)}
        {bool(a, 'quietEnabled', false) && <>
          <SettingRow title="Starts at" value={minuteLabel(num(a, 'quietStart', 1320))} onClick={() => kit.askTime('Quiet hours start', 'quietStart', num(a, 'quietStart', 1320))} />
          <SettingRow title="Ends at" value={minuteLabel(num(a, 'quietEnd', 420))} onClick={() => kit.askTime('Quiet hours end', 'quietEnd', num(a, 'quietEnd', 420))} />
          {kit.toggle('Allow highest-priority alerts during quiet hours', 'quietOverride', false)}
        </>}
      </SettingsCard>
      <SettingsCard>
        <Section>Local AI detection zones (this PC only)</Section>
        <Hint>Draw active or masked areas for VintLens’s local YOLOX-s AI. These zones do not change your Vivint app settings.</Hint>
        {(cams ?? []).filter(c => c.enabled).map(c => (
          <SettingRow key={c.key} title={c.name} subtitle="Local YOLOX-s AI zone (separate from Vivint)" value={zoneSummary(zoneFor(c.key))}
            onClick={() => setZoneCamera({ key: c.key, name: c.name })} />
        ))}
        <div className="action-row">
          <Button onClick={() => app.setSettingsCategory('AI camera settings')}>Open AI camera settings</Button>
        </div>
      </SettingsCard>
      <SettingsCard>
        <Section>Manage alerts</Section>
        <div className="action-row">
          <Button onClick={() => { const show = (): void => { void api.alertHistory().then(body => kit.showText('Notification history (local)', body, show)) }; show() }}>Notification history</Button>
          <Button onClick={() => app.setSettingsCategory('Popups')}>Popup appearance & tests</Button>
        </div>
      </SettingsCard>
    </>}
    {zoneCamera && (
      <ZoneEditor cameraKey={zoneCamera.key} cameraName={zoneCamera.name} initialRaw={zoneFor(zoneCamera.key)}
        onClose={() => setZoneCamera(null)}
        onSave={serialized => kit.set('alerts', 'aiZone:' + zoneCamera.key, serialized)} />
    )}
    {editCams && cams && <MultiChoiceDialog title="Camera notifications" options={cams.map(c => c.name)} checked={cams.map(c => c.enabled)} onClose={() => setEditCams(false)}
      onSave={checked => { const values = Object.fromEntries(cams.map((c, i) => [c.key, checked[i]])); setEditCams(false); void api.setAlertCameras(values).then(app.setPrefs) }} />}
  </>
}
