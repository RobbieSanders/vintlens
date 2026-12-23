// First-run notification setup: four clear steps; optionally draw detection areas right in Step 1.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, Heading, Hint, Progress, Section, TimeDialog, Toggle } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { useCursorGlow } from '../../components/useCursorGlow'
import { bool, minuteLabel, num, str, useApp } from '../../state'
import { zoneFriendly } from '../../../../shared/zones'
import { previewMode, RECORDING, SettingRow, TEXT } from './kit'
import { ZoneEditor } from './ZoneEditor'
import { eventChoice, EVENT_LABELS, styleChoice, whenChoice, WHEN_LABELS, type EventChoice, type StyleChoice, type WhenChoice } from './notificationSummary'

function Option(props: { selected: boolean; label: string; description: string; onClick: () => void; multi?: boolean; action?: React.ReactNode }): React.JSX.Element {
  return (
    <div className={`option${props.selected ? ' selected' : ''}`} role={props.multi ? 'checkbox' : 'radio'} aria-checked={props.selected} tabIndex={0}
      onClick={props.onClick} onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); props.onClick() } }}>
      <span className={`mark${props.multi ? ' multi' : ''}${props.selected ? ' on' : ''}`} aria-hidden="true">{props.multi && props.selected && <Icon name="check" size={12} strokeWidth={2.4} />}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="label">{props.label}</div>
        {props.description && <div className="desc">{props.description}</div>}
      </div>
      {props.action}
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
  const [zoneCamera, setZoneCamera] = useState<{ key: string; name: string } | null>(null)
  // Active alert hours: notifying from activeStart until activeEnd means quiet runs activeEnd → activeStart.
  const [limitHours, setLimitHours] = useState(bool(a, 'quietEnabled', false))
  const [activeStart, setActiveStart] = useState(num(a, 'quietEnd', 420))
  const [activeEnd, setActiveEnd] = useState(num(a, 'quietStart', 1320))
  const [timeEdit, setTimeEdit] = useState<'start' | 'end' | null>(null)
  const hoursValid = !limitHours || activeStart !== activeEnd
  const glow = useCursorGlow()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const back = (): void => app.go(props.returnTo === 'settings' ? { name: 'settings' } : { name: 'grid' })
  const zoneFor = (key: string): string => str(app.prefs.alerts, 'aiZone:' + key, '') || str(app.prefs.alerts, 'aiZone', 'Full frame')
  const aiCapableKeys = new Set(app.allCameras.filter(c => c.capabilities.localAiSupported).map(c => c.key))

  const loadCameras = (): void => {
    setLoadFailed(false); setError(''); setCameras(null)
    api.alertCameras()
      .then(list => { if (alive.current) setCameras(list.map(c => ({ ...c, enabled: c.enabled }))) })
      .catch(e => { if (alive.current) { setLoadFailed(true); setError(message(e)) } })
  }
  useEffect(() => { loadCameras() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const finish = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      await api.setAlertCameras(Object.fromEntries((cameras ?? []).map(c => [c.key, c.enabled])))
      await api.applyProfile(events === 'doorbell' ? 'Casual' : events === 'people' ? 'Balanced' : 'Security')
      // Preserve an existing Live/Snapshot preview mode when re-running quick setup with 'preview' selected.
      if (style === 'preview' && (!bool(a, 'overlay', false) || previewMode(a) === TEXT)) {
        await api.setPreviewMode(RECORDING)
      } else if (style === 'popup') {
        await api.setPreviewMode(TEXT)
      }
      if (useLocalAi) {
        const chosenKeys = (cameras ?? []).filter(c => c.enabled && aiCapableKeys.has(c.key)).map(c => c.key).slice(0, 6)
        await api.setLocalCameras(chosenKeys)
      }
      const latest = await api.setPrefs('alerts', {
        stay: when !== 'away',
        away: true,
        disarmed: when === 'always',
        overlay: style !== 'windows',
        passivePopup: false,
        realtime: instant,
        localDetectionEnabled: useLocalAi,
        quietEnabled: limitHours && activeStart !== activeEnd,
        ...(limitHours && activeStart !== activeEnd ? { quietStart: activeEnd, quietEnd: activeStart } : {}),
        notificationSetupDone: true,
        enabled: true
      })
      if (!alive.current) return
      app.setPrefs(latest)
      app.setSettingsCategory('Notifications')
      app.go({ name: 'settings' }, 'Notifications are on. Fine-tune detection anytime under Smart detection.')
    } catch (e) {
      if (alive.current) { setBusy(false); setError(message(e)) }
    }
  }

  const steps = [
    {
      title: 'Which cameras should alert you?',
      body: <>
        {cameras === null && !loadFailed && <Progress />}
        {loadFailed && <div className="action-row"><Button onClick={loadCameras}>Retry loading cameras</Button></div>}
        {cameras?.map((c, i) => {
          const supportsZone = aiCapableKeys.has(c.key)
          return (
            <Option key={c.key} multi selected={c.enabled} label={c.name}
              description={c.enabled ? (supportsZone ? `Detection area: ${zoneFriendly(zoneFor(c.key))}` : 'Alerts on for this camera') : 'Alerts off for this camera'}
              onClick={() => setCameras(list => list!.map((x, j) => (j === i ? { ...x, enabled: !x.enabled } : x)))}
              action={c.enabled && supportsZone ? (
                <span onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                  <Button className="small" onClick={() => setZoneCamera({ key: c.key, name: c.name })}>Detection area…</Button>
                </span>
              ) : undefined} />
          )
        })}
        {cameras?.length === 0 && <Hint>No cameras found. Refresh cameras from Settings first.</Hint>}
        <Hint>Optional: click Detection area to choose which parts of the picture to watch or ignore, like a busy street. You can change this later under Settings › Smart detection.</Hint>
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
      title: 'When should ArgusView alert you?',
      body: <>
        <Option selected={when === 'armed'} label={WHEN_LABELS.armed + ' (recommended)'} description="Quiet while disarmed, when you're likely home and moving around." onClick={() => setWhen('armed')} />
        <Option selected={when === 'away'} label={WHEN_LABELS.away} description="Only while nobody is supposed to be home." onClick={() => setWhen('away')} />
        <Option selected={when === 'always'} label={WHEN_LABELS.always} description="Every matching event, whatever the alarm mode." onClick={() => setWhen('always')} />
        <Section>Alert hours (optional)</Section>
        <Toggle label="Only notify during certain hours" checked={limitHours} onChange={setLimitHours}
          description={limitHours
            ? `Notify from ${minuteLabel(activeStart)} to ${minuteLabel(activeEnd)} — quiet outside those hours.`
            : 'Send alerts any time of day or night.'} />
        {limitHours && <>
          <div className="time-pair">
            <SettingRow title="Start notifying at" value={minuteLabel(activeStart)} onClick={() => setTimeEdit('start')} />
            <SettingRow title="Stop notifying at" value={minuteLabel(activeEnd)} onClick={() => setTimeEdit('end')} />
          </div>
          {activeStart === activeEnd && <Hint>Pick two different times, or turn off to allow alerts all day.</Hint>}
        </>}
      </>,
      valid: hoursValid
    },
    {
      title: 'How should alerts appear?',
      body: <>
        <Section>Alert style (choose one)</Section>
        <Option selected={style === 'preview'} label="Popup with camera preview (recommended)" description="A small always-on-top window shows the snapshot and live video or recording." onClick={() => setStyle('preview')} />
        <Option selected={style === 'popup'} label="Popup without video" description="The same popup with just the event, camera and alarm mode." onClick={() => setStyle('popup')} />
        <Option selected={style === 'windows'} label="Windows notification" description="A standard Windows notification in the corner of the screen." onClick={() => setStyle('windows')} />
        <Section>Extras (optional)</Section>
        <Toggle label="Smart detection (recommended)" checked={useLocalAi} onChange={setUseLocalAi}
          description="Recognizes people, vehicles and animals right on this computer, so alerts arrive in about a second, even for cameras your source doesn’t alert on." />
        <Toggle label="Faster doorbell alerts" checked={instant} onChange={setInstant}
          description="Doorbell presses arrive in about a second." />
      </>,
      valid: true
    }
  ]
  const current = steps[step]
  return (
    <div className="page scroll glow-host">
      <div ref={glow} className="cursor-glow" aria-hidden="true" />
      <Heading title="Notification setup" status={error} back={{ label: 'Cancel', onClick: back }} />
      <div className="wizard glass" onKeyDown={e => { if (e.key === 'Escape' && !zoneCamera && !timeEdit) back() }}>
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
        <Hint>You can change any of this later under Notifications or Smart detection.</Hint>
      </div>
      {timeEdit && (
        <TimeDialog title={timeEdit === 'start' ? 'Start notifying at' : 'Stop notifying at'}
          minute={timeEdit === 'start' ? activeStart : activeEnd}
          disallowMinute={timeEdit === 'start' ? activeEnd : activeStart}
          onClose={() => setTimeEdit(null)}
          onSave={m => { (timeEdit === 'start' ? setActiveStart : setActiveEnd)(m); setTimeEdit(null) }} />
      )}
      {zoneCamera && (
        <ZoneEditor cameraKey={zoneCamera.key} cameraName={zoneCamera.name} initialRaw={zoneFor(zoneCamera.key)}
          onClose={() => setZoneCamera(null)}
          onSave={serialized => { void app.setPref('alerts', 'aiZone:' + zoneCamera.key, serialized) }} />
      )}
    </div>
  )
}
