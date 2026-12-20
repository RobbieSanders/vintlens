// First-run notification setup: four plain questions; everything else stays under Advanced.
import { useEffect, useState } from 'react'
import { api, message } from '../../api'
import { Button, Heading, Hint, Progress } from '../../components/ui'
import { bool, useApp } from '../../state'
import { RECORDING, TEXT } from './kit'
import { eventChoice, EVENT_LABELS, styleChoice, whenChoice, WHEN_LABELS, type EventChoice, type StyleChoice, type WhenChoice } from './notificationSummary'

function Option(props: { selected: boolean; label: string; description: string; onClick: () => void; multi?: boolean }): React.JSX.Element {
  return (
    <div className={`option${props.selected ? ' selected' : ''}`} role={props.multi ? 'checkbox' : 'radio'} aria-checked={props.selected} tabIndex={0}
      onClick={props.onClick} onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); props.onClick() } }}>
      <span className="mark">{props.multi ? (props.selected ? '☑' : '☐') : props.selected ? '●' : '○'}</span>
      <div><div className="label">{props.label}</div>{props.description && <div className="desc">{props.description}</div>}</div>
    </div>
  )
}

export function NotificationSetup(props: { returnTo: 'settings' | 'grid' }): React.JSX.Element {
  const app = useApp()
  const a = app.prefs.alerts
  const [step, setStep] = useState(0)
  const [cameras, setCameras] = useState<{ key: string; name: string; enabled: boolean }[] | null>(null)
  const [events, setEvents] = useState<EventChoice>(eventChoice(a) ?? 'people')
  const [when, setWhen] = useState<WhenChoice>(whenChoice(a) ?? 'armed')
  const [style, setStyle] = useState<StyleChoice>(bool(a, 'overlay', false) ? styleChoice(a) : 'preview')
  const [instant, setInstant] = useState(bool(a, 'realtime', true) || !bool(a, 'notificationSetupDone', false))
  const [useLocalAi, setUseLocalAi] = useState(bool(a, 'localDetectionEnabled', true))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const back = (): void => app.go(props.returnTo === 'settings' ? { name: 'settings' } : { name: 'grid' })

  useEffect(() => { api.alertCameras().then(list => setCameras(list.map(c => ({ ...c, enabled: c.enabled })))).catch(e => setError(message(e))) }, [])

  const finish = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      await api.setAlertCameras(Object.fromEntries((cameras ?? []).map(c => [c.key, c.enabled])))
      await api.applyProfile(events === 'doorbell' ? 'Casual' : events === 'people' ? 'Balanced' : 'Security')
      await api.setPref('alerts', 'stay', when !== 'away')
      await api.setPref('alerts', 'away', true)
      await api.setPref('alerts', 'disarmed', when === 'always')
      await api.setPref('alerts', 'overlay', style !== 'windows')
      if (style === 'preview') await api.setPreviewMode(RECORDING)
      if (style === 'popup') await api.setPreviewMode(TEXT)
      await api.setPref('alerts', 'passivePopup', false)
      await api.setPref('alerts', 'realtime', instant)
      await api.setPref('alerts', 'localDetectionEnabled', useLocalAi)
      if (useLocalAi) {
        const chosenKeys = (cameras ?? []).filter(c => c.enabled).map(c => c.key).slice(0, 6)
        await api.setLocalCameras(chosenKeys)
      }
      await api.setPref('alerts', 'notificationSetupDone', true)
      app.setPrefs(await api.setPref('alerts', 'enabled', true))
      app.setSettingsCategory('Notifications')
      app.go({ name: 'settings' })
      window.setTimeout(() => app.setStatus('Notifications are on. Fine-tune anything under Advanced.'), 0)
    } catch (e) {
      setBusy(false); setError(message(e))
    }
  }

  const steps = [
    {
      title: 'Which cameras should alert you?',
      body: <>
        {cameras === null && <Progress />}
        {cameras?.map((c, i) => <Option key={c.key} multi selected={c.enabled} label={c.name} description=""
          onClick={() => setCameras(list => list!.map((x, j) => (j === i ? { ...x, enabled: !x.enabled } : x)))} />)}
        {cameras?.length === 0 && <Hint>No cameras found. Refresh cameras from Settings first.</Hint>}
      </>,
      valid: !!cameras && cameras.some(c => c.enabled)
    },
    {
      title: 'What should alert you?',
      body: <>
        <Option selected={events === 'doorbell'} label={EVENT_LABELS.doorbell} description="Only when someone rings the doorbell." onClick={() => setEvents('doorbell')} />
        <Option selected={events === 'people'} label={EVENT_LABELS.people + ' (recommended)'} description="Doorbell rings, plus people seen or lingering near your cameras." onClick={() => setEvents('people')} />
        <Option selected={events === 'everything'} label={EVENT_LABELS.everything} description="Also cars, animals and anything else your cameras report as motion. Can be frequent." onClick={() => setEvents('everything')} />
      </>,
      valid: true
    },
    {
      title: 'When should VintLens alert you?',
      body: <>
        <Option selected={when === 'armed'} label={WHEN_LABELS.armed + ' (recommended)'} description="Quiet while disarmed, when you're likely home and moving around." onClick={() => setWhen('armed')} />
        <Option selected={when === 'away'} label={WHEN_LABELS.away} description="Only while nobody is supposed to be home." onClick={() => setWhen('away')} />
        <Option selected={when === 'always'} label={WHEN_LABELS.always} description="Every matching event, whatever the alarm mode." onClick={() => setWhen('always')} />
      </>,
      valid: true
    },
    {
      title: 'How should alerts appear?',
      body: <>
        <Option selected={style === 'preview'} label="Popup with camera preview (recommended)" description="A small always-on-top window shows the event recording, or a snapshot or live view." onClick={() => setStyle('preview')} />
        <Option selected={style === 'popup'} label="Popup without video" description="The same popup with just the event, camera and alarm mode." onClick={() => setStyle('popup')} />
        <Option selected={style === 'windows'} label="Windows notification" description="A standard Windows notification in the corner of the screen." onClick={() => setStyle('windows')} />
        <Option multi selected={instant} label="Instant doorbell alerts" description="Doorbell rings arrive in about a second instead of on the next event check." onClick={() => setInstant(v => !v)} />
        <Option multi selected={useLocalAi} label="Fast local YOLOX-s AI alerts (recommended)" description="Detects people locally in ~1 s (including indoor cameras Vivint doesn’t alert on) and suppresses duplicate Vivint popups. Edit zones anytime under Local detection." onClick={() => setUseLocalAi(v => !v)} />
      </>,
      valid: true
    }
  ]
  const current = steps[step]
  return (
    <div className="page scroll">
      <Heading title="Notification setup" status={error} back={{ label: 'Cancel', onClick: back }} />
      <div className="wizard glass" onKeyDown={e => { if (e.key === 'Escape') back() }}>
        <div className="steps">STEP {step + 1} OF {steps.length}</div>
        <h2>{current.title}</h2>
        {current.body}
        {busy && <Progress />}
        <div className="toolbar" style={{ marginTop: 8 }}>
          <Button disabled={busy} onClick={() => (step === 0 ? back() : setStep(step - 1))}>{step === 0 ? 'Cancel' : '‹ Back'}</Button>
          {step + 1 < steps.length
            ? <Button primary disabled={!current.valid} onClick={() => setStep(step + 1)}>Next ›</Button>
            : <Button primary disabled={busy} onClick={() => void finish()}>Turn on notifications</Button>}
        </div>
        <Hint>You can change any of this later, or fine-tune quiet hours, popup position and more under Advanced.</Hint>
      </div>
    </div>
  )
}
