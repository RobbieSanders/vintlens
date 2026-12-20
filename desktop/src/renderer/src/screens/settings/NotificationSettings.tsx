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
  const [webhookUrlDraft, setWebhookUrlDraft] = useState(() => str(a, 'webhookUrl', ''))
  const [webhookSecretDraft, setWebhookSecretDraft] = useState(() => str(a, 'webhookSecret', ''))
  const [testingWebhook, setTestingWebhook] = useState(false)
  const enabled = bool(a, 'enabled', false), setupDone = bool(a, 'notificationSetupDone', false)
  const snoozeUntil = num(a, 'snoozeUntil', 0)
  const snoozed = snoozeUntil > Date.now()
  const zoneFor = (key: string): string => str(a, 'aiZone:' + key, '') || str(a, 'aiZone', 'Full frame')
  useEffect(() => { api.alertCameras().then(setCams, e => app.setStatus(message(e))) }, [app.prefs]) // eslint-disable-line react-hooks/exhaustive-deps
  const setup = (): void => app.go({ name: 'setup', returnTo: 'settings' })
  const snooze = (minutes: number): void => {
    void api.snoozeAlerts(minutes).then(() => api.prefs()).then(p => {
      app.setPrefs(p)
      app.setStatus(minutes > 0 ? `Alerts snoozed for ${minutes >= 60 ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}` : `${minutes} minutes`}.` : 'Alerts resumed.')
    }, e => app.setStatus(message(e)))
  }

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
        {enabled && (
          <div className="action-row">
            {snoozed ? (
              <Button primary onClick={() => snooze(0)}>Resume alerts (snoozed until {new Date(snoozeUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })})</Button>
            ) : <>
              <Button className="small" onClick={() => snooze(30)}>Snooze 30m</Button>
              <Button className="small" onClick={() => snooze(60)}>Snooze 1h</Button>
              <Button className="small" onClick={() => snooze(120)}>Snooze 2h</Button>
            </>}
          </div>
        )}
      </SettingsCard>
    )}
    {advanced && <>
      <SettingsCard>
        <Section>General</Section>
        {kit.toggle('Start in the background when Windows starts', 'startWithWindows', true)}
        {kit.toggle('Do not disturb', 'dnd', false)}
        {kit.toggle('Instant alerts when available', 'realtime', false)}
        {kit.toggle('Play notification sound (distinct chimes per event)', 'chime', false)}
        {kit.toggle('Speak alert announcements (offline voice)', 'speakAlerts', false)}
        {kit.toggle('Global Windows hotkeys (Ctrl+Alt+V / D / M)', 'globalHotkeys', false)}
        <Hint>While notifications are on, closing the window keeps VintLens running in the system tray. Global hotkeys: Ctrl+Alt+V show/hide, Ctrl+Alt+D dismiss popup, Ctrl+Alt+M toggle Do Not Disturb.</Hint>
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
        <Section>Webhooks (Home Assistant, Discord, ntfy)</Section>
        {kit.toggle('Send alerts to a webhook URL', 'webhookEnabled', false)}
        <Hint>Sends event metadata (camera name, event type, alarm mode, timestamp — never passwords or RTSP links) to Home Assistant, Discord, ntfy, or any HTTP endpoint.</Hint>
        {bool(a, 'webhookEnabled', false) && <>
          <SettingRow title="Payload format" value={str(a, 'webhookFormat', 'json') === 'discord' ? 'Discord' : str(a, 'webhookFormat', 'json') === 'ntfy' ? 'ntfy' : 'JSON (Home Assistant / Generic)'}
            onClick={() => kit.ask({ title: 'Webhook payload format', options: ['JSON (Home Assistant / Generic)', 'Discord', 'ntfy'],
              selected: str(a, 'webhookFormat', 'json') === 'discord' ? 'Discord' : str(a, 'webhookFormat', 'json') === 'ntfy' ? 'ntfy' : 'JSON (Home Assistant / Generic)',
              apply: (_v, i) => kit.set('alerts', 'webhookFormat', ['json', 'discord', 'ntfy'][i]) })} />
          <input className="field" type="url" placeholder="https://ntfy.sh/my-topic or http://homeassistant.local:8123/api/webhook/..."
            value={webhookUrlDraft}
            onChange={e => setWebhookUrlDraft(e.target.value)}
            onBlur={() => kit.set('alerts', 'webhookUrl', webhookUrlDraft.trim())} />
          <input className="field" type="password" placeholder="Optional X-VintLens-Secret header"
            value={webhookSecretDraft}
            onChange={e => setWebhookSecretDraft(e.target.value)}
            onBlur={() => kit.set('alerts', 'webhookSecret', webhookSecretDraft.trim())} />
          {['json', 'ntfy'].includes(str(a, 'webhookFormat', 'json')) && kit.toggle(
            str(a, 'webhookFormat', 'json') === 'ntfy' ? 'Upload Local AI JPEG snapshot to ntfy notification' : 'Include Local AI snapshot in JSON payload',
            'webhookSnapshot',
            false
          )}
          <div className="action-row">
            <Button className="small" onClick={() => {
              kit.set('alerts', 'webhookUrl', webhookUrlDraft.trim())
              kit.set('alerts', 'webhookSecret', webhookSecretDraft.trim())
              app.setStatus('Webhook settings saved.')
            }}>Save webhook</Button>
            <Button className="small primary" disabled={testingWebhook} onClick={() => {
              setTestingWebhook(true)
              void api.setPrefs('alerts', { webhookUrl: webhookUrlDraft.trim(), webhookSecret: webhookSecretDraft.trim() })
                .then(p => { app.setPrefs(p); return api.testWebhook() })
                .then(res => app.setStatus(res), e => app.setStatus(message(e)))
                .finally(() => setTestingWebhook(false))
            }}>{testingWebhook ? 'Testing…' : 'Test webhook'}</Button>
          </div>
        </>}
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
