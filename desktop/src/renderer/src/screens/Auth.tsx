import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, message } from '../api'
import { Button, ConfirmDialog, Heading, Keypad, Progress } from '../components/ui'
import { useCursorGlow } from '../components/useCursorGlow'
import { markIcon } from '../icons'
import { useApp } from '../state'

function AuthShell(props: { stage: string; title: string; status: string; busy: boolean; children: ReactNode }): React.JSX.Element {
  const glow = useCursorGlow()
  return (
    <div className="auth-shell glow-host">
      <div ref={glow} className="cursor-glow" aria-hidden="true" />
      <div className="auth-brand">
        <img className="mark glass" src={markIcon} alt="" />
        <h2>ArgusView</h2>
        <div className="tagline">EVERY CAMERA. ONE CLEAR VIEW.</div>
        <div className="hint" style={{ fontSize: 15 }}>Private live cameras.<br />Protected on this PC.</div>
        <div className="tagline" style={{ marginTop: 16 }}>●  Local PIN lock  ·  Read-only camera access</div>
      </div>
      <form className="auth-card glass" onSubmit={e => e.preventDefault()}>
        <div className="step">{props.stage}</div>
        <h3>{props.title}</h3>
        <div className="status" role="status">{props.status}</div>
        {props.busy && <Progress />}
        {props.children}
      </form>
    </div>
  )
}

function PinStep(props: { stage?: string; title: string; detail: string; action: string; busy: boolean; keypadDisabled?: boolean; onSubmit: (pin: string) => void; back: ReactNode; extra?: ReactNode }): React.JSX.Element {
  const [pin, setPin] = useState('')
  const valid = /^[0-9]{6}$/.test(pin) && !props.busy && !props.keypadDisabled
  const submit = (): void => { if (!valid) return; const value = pin; setPin(''); props.onSubmit(value) }
  const glow = useCursorGlow()
  return (
    <div className="page glow-host">
      <div ref={glow} className="cursor-glow" aria-hidden="true" />
      <Heading title={props.title} status={props.stage ?? 'Protected access'} />
      <div style={{ display: 'flex', justifyContent: 'center', overflowY: 'auto' }}>
        <div className="auth-card glass">
          <div className="status" role="status">{props.detail}</div>
          {props.busy && <Progress />}
          {!props.busy && <Keypad value={pin} max={6} onChange={setPin} onSubmit={submit} disabled={props.keypadDisabled} label="Security PIN" />}
          <Button primary onClick={submit} disabled={!valid}>{props.busy ? props.detail : props.action}</Button>
          {props.back}
          {props.extra}
        </div>
      </div>
    </div>
  )
}

/** First launch: create the local PIN that guards camera access on this PC. No camera account is needed yet. */
export function SetupPin(props: { first: string | null; message: string }): React.JSX.Element {
  const app = useApp()
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const confirming = props.first !== null
  const valid = /^[0-9]{6}$/.test(pin) && !busy
  const submit = (): void => {
    if (!valid) return
    const value = pin
    setPin('')
    if (!confirming) { app.go({ name: 'setupPin', first: value, message: '' }); return }
    if (value !== props.first) { app.go({ name: 'setupPin', first: null, message: 'Those PINs didn’t match. Choose your PIN again.' }); return }
    setBusy(true)
    api.setupPin(value).then(result => { if (alive.current) app.apply(result) }, e => { if (alive.current) { setBusy(false); app.go({ name: 'setupPin', first: null, message: message(e) }) } })
  }
  const status = busy ? 'Saving your PIN…'
    : props.message || (confirming ? 'Step 2 of 2 · Enter the same six digits again to confirm.' : 'Step 1 of 2 · Choose a six-digit PIN.')
  return (
    <AuthShell stage={confirming ? 'Confirm your PIN' : 'Welcome to ArgusView'} title={confirming ? 'Confirm your PIN.' : 'Create your PIN.'} status={status} busy={busy}>
      {!busy && <Keypad value={pin} max={6} onChange={setPin} onSubmit={submit} label={confirming ? 'Confirm PIN' : 'New PIN'} />}
      <Button primary onClick={submit} disabled={!valid}>{confirming ? 'Save PIN & continue  ›' : 'Continue  ›'}</Button>
      {confirming
        ? <Button disabled={busy} onClick={() => app.go({ name: 'setupPin', first: null, message: '' })}>Back</Button>
        : <Button disabled={busy} onClick={() => void api.hide()}>Exit</Button>}
      <div className="hint setup-note">
        This PIN protects camera access on this PC only — it isn’t tied to any camera account. Next, you can add camera sources — RTSP, ONVIF, stream bridges or connector plugins — from Settings.
      </div>
    </AuthShell>
  )
}

export function PinScreen(props: { message: string }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState(props.message || 'Enter your six-digit PIN to unlock live cameras.')
  const [confirm, setConfirm] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  return (
    <>
      <PinStep stage="Protected access" title="Welcome back." detail={detail} action="Unlock cameras  ›" busy={busy} keypadDisabled={confirm}
        onSubmit={pin => {
          setBusy(true); setDetail('Checking PIN…')
          api.unlock(pin).then(result => {
            if (!alive.current) return
            if (result.state === 'pin') { setBusy(false); setDetail(result.message) } else app.apply(result)
          }, e => { if (alive.current) { setBusy(false); setDetail(message(e)) } })
        }}
        back={<Button disabled={busy} onClick={() => setConfirm(true)}>Reset app / Forgot PIN</Button>}
        extra={<Button disabled={busy} onClick={() => void api.hide()}>Exit</Button>} />
      {confirm && <ConfirmDialog title="Reset ArgusView on this PC?" confirm="Reset app"
        message="This clears your local PIN and removes every saved camera source from this PC. You’ll create a new PIN and can add your camera sources again. Your cameras and camera accounts themselves aren’t changed."
        onClose={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false)
          api.signOut().then(() => {
            if (!alive.current) return
            app.setAllCameras([]); app.setSources([])
            app.go({ name: 'setupPin', first: null, message: 'App reset. Create a new PIN.' })
          }, e => { if (alive.current) setDetail(message(e)) })
        }} />}
    </>
  )
}

export function SettingsPin(props: { then: 'settings' | 'manage' | 'changePin' }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState('Enter your PIN to change security, camera source or camera preferences.')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  return <PinStep stage="Settings access" title="Protected settings" detail={detail} action="Continue" busy={busy}
    onSubmit={pin => {
      setBusy(true); setDetail('Checking PIN…')
      api.verifySettings(pin).then(() => {
        if (alive.current) app.go(props.then === 'changePin' ? { name: 'changePin', old: null, next: null, message: '' } : { name: props.then })
      }, e => { if (alive.current) { setBusy(false); setDetail(message(e)) } })
    }}
    back={<Button disabled={busy} onClick={() => app.go({ name: 'grid' })}>Cancel</Button>} />
}

export function ChangePin(props: { old: string | null; next: string | null; message: string }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  if (props.old === null) {
    return <PinStep key="old" stage="Change PIN" title="Current PIN" detail={props.message || 'Step 1 of 3 · Enter your current PIN.'} action="Continue" busy={false}
      onSubmit={old => app.go({ name: 'changePin', old, next: null, message: '' })} back={<Button onClick={() => app.go({ name: 'settings' })}>Back</Button>} />
  }
  if (props.next === null) {
    return <PinStep key="next" stage="Change PIN" title="New PIN" detail="Step 2 of 3 · Choose a new six-digit PIN." action="Continue" busy={false}
      onSubmit={next => app.go({ name: 'changePin', old: props.old, next, message: '' })} back={<Button onClick={() => app.go({ name: 'changePin', old: null, next: null, message: '' })}>Back</Button>} />
  }
  return <PinStep key="confirm" stage="Change PIN" title="Confirm new PIN" detail={busy ? 'Updating PIN…' : props.message || 'Step 3 of 3 · Re-enter your new PIN.'} action="Save new PIN" busy={busy}
    onSubmit={again => {
      if (again !== props.next) { app.go({ name: 'changePin', old: props.old, next: props.next, message: 'PINs do not match. Try again.' }); return }
      setBusy(true)
      api.changePin(props.old!, props.next!).then(() => {
        if (!alive.current) return
        setBusy(false)
        app.setSettingsCategory('Security')
        app.go({ name: 'settings' }, 'PIN changed. Use your new PIN next time you unlock ArgusView. Camera sources are unaffected.')
      }, e => {
        if (!alive.current) return
        setBusy(false)
        const text = message(e)
        if (text.includes('Locked for five minutes') || text.includes('PIN locked')) app.entry(text)
        else app.go({ name: 'changePin', old: null, next: null, message: text })
      })
    }}
    back={<Button disabled={busy} onClick={() => app.go({ name: 'changePin', old: props.old, next: null, message: '' })}>Back</Button>} />
}
