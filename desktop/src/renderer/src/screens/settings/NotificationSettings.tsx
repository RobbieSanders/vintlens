import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, Hint, MultiChoiceDialog, Toggle, useNow } from '../../components/ui'
import { bool, minuteLabel, num, str, useApp } from '../../state'
import { zoneFriendly } from '../../../../shared/zones'
import { MoreOptions, SegmentRow, SettingRow, SettingsCard, type Kit } from './kit'
import { ZoneEditor } from './ZoneEditor'
import { summary } from './notificationSummary'

const PRESETS = ['Casual', 'Balanced', 'Security']
const PRESET_LABELS = ['Just the doorbell', 'Doorbell & people', 'Everything']
const presetLabel = (v: string): string => PRESET_LABELS[PRESETS.indexOf(v)] ?? 'Custom'

export function NotificationSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const a = kit.a
  const [cams, setCams] = useState<{ key: string; name: string; enabled: boolean }[] | null>(null)
  const [editCams, setEditCams] = useState(false)
  const [zoneCamera, setZoneCamera] = useState<{ key: string; name: string } | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const storedWebhookUrl = str(a, 'webhookUrl', '')
  const storedWebhookSecret = str(a, 'webhookSecret', '')
  const [webhookUrlDraft, setWebhookUrlDraft] = useState(storedWebhookUrl)
  const [webhookSecretDraft, setWebhookSecretDraft] = useState(storedWebhookSecret)
  const [testingWebhook, setTestingWebhook] = useState(false)
  const [savingWebhook, setSavingWebhook] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { setWebhookUrlDraft(storedWebhookUrl) }, [storedWebhookUrl])
  useEffect(() => { setWebhookSecretDraft(storedWebhookSecret) }, [storedWebhookSecret])
  const enabled = bool(a, 'enabled', false), setupDone = bool(a, 'notificationSetupDone', false)
  const nowMs = useNow(15000)
  const snoozeUntil = num(a, 'snoozeUntil', 0)
  const snoozed = snoozeUntil > nowMs
  const aiCapableKeys = new Set(app.allCameras.filter(c => c.capabilities.localAiSupported).map(c => c.key))
  const zoneFor = (key: string): string => str(a, 'aiZone:' + key, '') || str(a, 'aiZone', 'Full frame')
  useEffect(() => {
    let active = true
    api.alertCameras().then(list => { if (active) setCams(list) }, e => { if (active) app.setStatus(message(e)) })
    return () => { active = false }
  }, [app.prefs]) // eslint-disable-line react-hooks/exhaustive-deps
  const setup = (): void => app.go({ name: 'setup', returnTo: 'settings' })
  const snooze = (minutes: number): void => {
    void api.snoozeAlerts(minutes).then(() => api.prefs()).then(p => {
      app.setPrefs(p)
      app.setStatus(minutes > 0 ? `Alerts snoozed for ${minutes >= 60 ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}` : `${minutes} minutes`}.` : 'Alerts are back on.')
    }, e => app.setStatus(message(e)))
  }
  const webhookFormat = str(a, 'webhookFormat', 'json')

  return <>
    {!setupDone && !enabled ? (
      <SettingsCard tone="hero" icon="bell" title="Get alerts from your cameras"
        description="Answer four quick questions: which cameras, what to alert you about, when, and how alerts should look.">
        <div className="action-row">
          <Button primary onClick={setup}>Set up notifications</Button>
        </div>
      </SettingsCard>
    ) : (
      <SettingsCard tone="hero" icon="bell" title="Notifications" description="Your current alert setup at a glance.">
        <Toggle label="Camera notifications" checked={enabled} onChange={v => { if (v && !setupDone) setup(); else kit.set('alerts', 'enabled', v) }}
          description={enabled ? (snoozed ? `Snoozed until ${new Date(snoozeUntil).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : 'On') : 'Off — you won’t get any alerts from ArgusView.'} />
        {cams && enabled && (
          <div className="summary-lines">
            {summary(a, cams.filter(c => c.enabled).length, cams.length).map(line => {
              const [label, ...rest] = line.split(': ')
              return <div className="line" key={line}>{label}: <b>{rest.join(': ')}</b></div>
            })}
          </div>
        )}
        {enabled && (
          <div className="action-row">
            {snoozed ? (
              <Button primary onClick={() => snooze(0)}>Turn alerts back on now</Button>
            ) : <>
              <span className="hint" style={{ margin: '0 4px 0 0' }}>Snooze for</span>
              <Button className="small" onClick={() => snooze(30)}>30 min</Button>
              <Button className="small" onClick={() => snooze(60)}>1 hour</Button>
              <Button className="small" onClick={() => snooze(120)}>2 hours</Button>
            </>}
          </div>
        )}
        <div className="action-row">
          <Button onClick={setup}>Run quick setup again</Button>
          <Button onClick={() => setAdvanced(v => !v)}>{advanced ? 'Hide detailed settings' : 'Show detailed settings'}</Button>
        </div>
      </SettingsCard>
    )}
    {advanced && <>
      <SettingsCard icon="sliders" title="What to alert me about" description="Pick a starting point, then fine-tune below.">
        <SettingRow title="Quick preset" value={presetLabel(str(a, 'profile', 'Custom'))}
          onClick={() => kit.ask({
            title: 'Quick preset',
            options: PRESET_LABELS,
            details: ['Only when someone rings the doorbell.', 'Doorbell rings, plus people seen or hanging around.', 'Also vehicles, animals and any other motion. Can be frequent.'],
            selected: presetLabel(str(a, 'profile', 'Custom')),
            apply: (_v, i) => { void api.applyProfile(PRESETS[i]).then(app.setPrefs) }
          })} />
        <SettingRow icon="camera" title="Cameras" subtitle="Which cameras can send alerts." value={cams ? `${cams.filter(c => c.enabled).length} of ${cams.length}` : 'Choose'} onClick={() => setEditCams(true)} />
        <Toggle icon="doorbell" label="Doorbell rings" checked={bool(a, 'doorbell', true)} onChange={v => kit.set('alerts', 'doorbell', v)} />
        <Toggle icon="person" label="People spotted" checked={bool(a, 'person', bool(a, 'motion', false))} onChange={v => kit.set('alerts', 'person', v)} />
        <Toggle icon="clock" label="Someone hanging around" checked={bool(a, 'linger', true)} onChange={v => kit.set('alerts', 'linger', v)} />
        <Toggle icon="activity" label="Other movement" checked={bool(a, 'motion', false)} onChange={v => kit.set('alerts', 'motion', v)} description="Cars, animals, and anything else your camera source reports as motion." />
      </SettingsCard>
      <SettingsCard icon="shield" title="When to alert me" description="Based on your connected security system’s alarm mode.">
        {kit.toggle('Armed – Stay (you’re home)', 'stay', true)}
        {kit.toggle('Armed – Away', 'away', true)}
        {kit.toggle('Disarmed', 'disarmed', false)}
      </SettingsCard>
      <SettingsCard icon="moon" title="Quiet time" description="Keep things calm when you don’t want to be disturbed.">
        {kit.toggle('Do not disturb', 'dnd', false, 'Silences all alerts until you turn this off.')}
        {kit.toggle('Quiet hours every day', 'quietEnabled', false, bool(a, 'quietEnabled', false)
          ? `Quiet from ${minuteLabel(num(a, 'quietStart', 1320))} to ${minuteLabel(num(a, 'quietEnd', 420))} · Alerts active ${minuteLabel(num(a, 'quietEnd', 420))} – ${minuteLabel(num(a, 'quietStart', 1320))}.`
          : 'Silence alerts between the times you choose.')}
        {bool(a, 'quietEnabled', false) && <>
          <div className="time-pair">
            <SettingRow title="From" value={minuteLabel(num(a, 'quietStart', 1320))} onClick={() => kit.askTime('Quiet hours start', 'quietStart', num(a, 'quietStart', 1320), num(a, 'quietEnd', 420))} />
            <SettingRow title="Until" value={minuteLabel(num(a, 'quietEnd', 420))} onClick={() => kit.askTime('Quiet hours end', 'quietEnd', num(a, 'quietEnd', 420), num(a, 'quietStart', 1320))} />
          </div>
          {kit.toggle('Still alert me for urgent events', 'quietOverride', false, 'Like someone hanging around while you’re armed.')}
        </>}
      </SettingsCard>
      <SettingsCard icon="volume" title="Sound & extras">
        {kit.toggle('Play a sound', 'chime', false, 'A different chime for each kind of alert.')}
        {kit.toggle('Read alerts out loud', 'speakAlerts', false, 'For example, “Person at Front Door”. Works offline.')}
        {kit.toggle('Faster doorbell alerts', 'realtime', false, 'Doorbell presses arrive in about a second.')}
        {kit.toggle('Start ArgusView when Windows starts', 'startWithWindows', true, 'Runs quietly in the background so you never miss an alert.')}
        {kit.toggle('Keyboard shortcuts', 'globalHotkeys', false, 'Ctrl+Alt+V show/hide ArgusView · Ctrl+Alt+D dismiss popup · Ctrl+Alt+M Do not disturb.')}
        <Hint>While notifications are on, closing the window keeps ArgusView running near the clock in the taskbar.</Hint>
      </SettingsCard>
      <SettingsCard icon="zone" title="Detection areas" description="Choose which parts of each picture smart detection watches. This doesn’t change your cameras or their own apps.">
        {(cams ?? []).filter(c => c.enabled && aiCapableKeys.has(c.key)).map(c => (
          <SettingRow key={c.key} title={c.name} value={zoneFriendly(zoneFor(c.key))}
            onClick={() => setZoneCamera({ key: c.key, name: c.name })} />
        ))}
        <div className="action-row">
          <Button className="small" onClick={() => app.setSettingsCategory('AI camera settings')}>More smart detection settings</Button>
        </div>
      </SettingsCard>
      <SettingsCard icon="send" title="Send alerts to other apps" description="For smart-home fans: forward alerts to Home Assistant, ntfy or any web address.">
        {kit.toggle('Forward alerts', 'webhookEnabled', false)}
        {bool(a, 'webhookEnabled', false) && <>
          <SegmentRow title="Send to" value={webhookFormat}
            options={[{ value: 'json', label: 'Home Assistant / other' }, { value: 'ntfy', label: 'ntfy' }, { value: 'discord', label: 'Discord' }]}
            onChange={v => kit.set('alerts', 'webhookFormat', v)} />
          <input className="field" type="url" placeholder="Web address, e.g. https://ntfy.sh/my-topic"
            value={webhookUrlDraft}
            onChange={e => setWebhookUrlDraft(e.target.value)} />
          <input className="field" type="password" placeholder="Secret key (optional)"
            value={webhookSecretDraft}
            onChange={e => setWebhookSecretDraft(e.target.value)} />
          {['json', 'ntfy', 'discord'].includes(webhookFormat) && kit.toggle('Include a photo', 'webhookSnapshot', false, 'Attaches the smart detection snapshot.')}
          <div className="action-row">
            <Button className="small" disabled={savingWebhook} onClick={() => {
              const cleanUrl = webhookUrlDraft.trim()
              if (cleanUrl && !/^https?:\/\/\S+$/i.test(cleanUrl)) {
                app.setStatus('Webhook address must start with http:// or https://.')
                return
              }
              setSavingWebhook(true)
              void api.setPrefs('alerts', { webhookUrl: cleanUrl, webhookSecret: webhookSecretDraft.trim() })
                .then(p => { if (alive.current) { app.setPrefs(p); app.setStatus('Saved.') } }, e => { if (alive.current) app.setStatus(message(e)) })
                .finally(() => { if (alive.current) setSavingWebhook(false) })
            }}>{savingWebhook ? 'Saving…' : 'Save'}</Button>
            <Button className="small primary" disabled={testingWebhook} onClick={() => {
              const cleanUrl = webhookUrlDraft.trim()
              if (!/^https?:\/\/\S+$/i.test(cleanUrl)) {
                app.setStatus('Enter a valid http:// or https:// webhook address first.')
                return
              }
              setTestingWebhook(true)
              void api.setPrefs('alerts', { webhookUrl: cleanUrl, webhookSecret: webhookSecretDraft.trim() })
                .then(p => { if (alive.current) app.setPrefs(p); return api.testWebhook() })
                .then(res => { if (alive.current) app.setStatus(res) }, e => { if (alive.current) app.setStatus(message(e)) })
                .finally(() => { if (alive.current) setTestingWebhook(false) })
            }}>{testingWebhook ? 'Sending…' : 'Send a test'}</Button>
          </div>
          <MoreOptions label="What gets sent?">
            <Hint>Camera name, event type, alarm mode and time (plus a photo if you turn that on). Passwords and camera stream links are never sent. A secret key, if set, is sent in the X-ArgusView-Secret header.</Hint>
          </MoreOptions>
        </>}
      </SettingsCard>
      <SettingsCard icon="history" title="History & popups">
        <div className="action-row">
          <Button onClick={() => { const show = (): void => { void api.alertHistory().then(body => { if (alive.current) kit.showText('Recent alerts', body, show) }, e => { if (alive.current) app.setStatus(message(e)) }) }; show() }}>Recent alerts</Button>
          <Button onClick={() => app.setSettingsCategory('Popups')}>Popup look & test</Button>
        </div>
      </SettingsCard>
    </>}
    {zoneCamera && (
      <ZoneEditor cameraKey={zoneCamera.key} cameraName={zoneCamera.name} initialRaw={zoneFor(zoneCamera.key)}
        onClose={() => setZoneCamera(null)}
        onSave={serialized => kit.set('alerts', 'aiZone:' + zoneCamera.key, serialized)} />
    )}
    {editCams && cams && <MultiChoiceDialog title="Which cameras can send alerts?" options={cams.map(c => c.name)} checked={cams.map(c => c.enabled)} onClose={() => setEditCams(false)}
      onSave={checked => { const values = Object.fromEntries(cams.map((c, i) => [c.key, checked[i]])); setEditCams(false); void api.setAlertCameras(values).then(app.setPrefs) }} />}
  </>
}
