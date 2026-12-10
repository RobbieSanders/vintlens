import { useState, type ReactNode } from 'react'
import { api, message } from '../api'
import { Button, ConfirmDialog, Heading, Keypad, Progress } from '../components/ui'
import { markIcon } from '../icons'
import { useApp } from '../state'

function AuthShell(props: { stage: string; title: string; status: string; busy: boolean; children: ReactNode }): React.JSX.Element {
  return (
    <div className="auth-shell">
      <div className="auth-brand">
        <img className="mark glass" src={markIcon} alt="" />
        <h2>VintLens</h2>
        <div className="tagline">YOUR HOME. ALWAYS IN VIEW.</div>
        <div className="hint" style={{ fontSize: 15 }}>Private live cameras.<br />Protected access.</div>
        <div className="tagline" style={{ marginTop: 16 }}>●  Encrypted session  ·  Read-only access</div>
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

export function Login(props: { message: string }): React.JSX.Element {
  const app = useApp()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(props.message || 'Sign in to your Vivint account.')
  const submit = async (): Promise<void> => {
    if (busy) return
    const u = email.trim()
    if (!u || !password) { setStatus('Enter your email and password.'); return }
    setBusy(true); setStatus('Connecting to Vivint…')
    try {
      const result = await api.login(u, password)
      setPassword('')
      app.go(result.next === 'mfa' ? { name: 'mfa', message: '' } : { name: 'enroll', first: null, message: '' })
    } catch (e) {
      setPassword(''); setBusy(false); setStatus(message(e))
    }
  }
  return (
    <AuthShell stage="Account access" title="Welcome home." status={status} busy={busy}>
      <input className="field" type="email" placeholder="Vivint email" autoComplete="off" spellCheck={false} value={email} disabled={busy} autoFocus
        onChange={e => setEmail(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void submit() }} />
      <input className="field" type="password" placeholder="Vivint password" autoComplete="off" value={password} disabled={busy}
        onChange={e => setPassword(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void submit() }} />
      <Button primary onClick={() => void submit()} disabled={busy}>{busy ? 'Connecting to Vivint…' : 'Secure sign in  ›'}</Button>
      <Button onClick={() => void api.hide()} disabled={busy}>Exit</Button>
    </AuthShell>
  )
}

export function Mfa(props: { message: string }): React.JSX.Element {
  const app = useApp()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(props.message || 'Enter the code from your latest Vivint message.')
  const submit = async (): Promise<void> => {
    if (busy) return
    const value = code.trim()
    if (!/^[0-9]{4,10}$/.test(value)) { setStatus('Enter the numeric verification code.'); return }
    setCode(''); setBusy(true); setStatus('Connecting to Vivint…')
    try {
      const result = await api.verify(value)
      app.go(result.next === 'mfa' ? { name: 'mfa', message: 'Enter the next verification code.' } : { name: 'enroll', first: null, message: '' })
    } catch (e) {
      app.go({ name: 'login', message: message(e) })
    }
  }
  return (
    <AuthShell stage="Two-step verification" title="Verify your identity." status={status} busy={busy}>
      <input className="field" inputMode="numeric" placeholder="Verification code" maxLength={10} value={code} disabled={busy} autoFocus autoComplete="one-time-code"
        onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} onKeyDown={e => { if (e.key === 'Enter') void submit() }} />
      <Button primary onClick={() => void submit()} disabled={busy}>Verify</Button>
      <Button onClick={() => { void api.cancelAuth(); app.lock('') }} disabled={busy}>Cancel</Button>
    </AuthShell>
  )
}

function PinStep(props: { stage?: string; title: string; detail: string; action: string; busy: boolean; onSubmit: (pin: string) => void; back: ReactNode; extra?: ReactNode }): React.JSX.Element {
  const [pin, setPin] = useState('')
  const valid = /^[0-9]{6}$/.test(pin) && !props.busy
  const submit = (): void => { if (!valid) return; const value = pin; setPin(''); props.onSubmit(value) }
  return (
    <div className="page" onKeyDown={e => { if (e.key === 'Enter') submit() }}>
      <Heading title={props.title} status={props.stage ?? 'Protected access'} />
      <div style={{ display: 'flex', justifyContent: 'center', overflowY: 'auto' }}>
        <div className="auth-card glass">
          <div className="status" role="status">{props.detail}</div>
          {props.busy && <Progress />}
          {!props.busy && <Keypad value={pin} max={6} onChange={setPin} label="Security PIN" />}
          <Button primary onClick={submit} disabled={!valid}>{props.busy ? props.detail : props.action}</Button>
          {props.back}
          {props.extra}
        </div>
      </div>
    </div>
  )
}

export function Enroll(props: { first: string | null; message: string }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  if (props.first === null) {
    return <PinStep title="Create your PIN" detail={props.message || 'Step 1 of 2 · Choose a six-digit security PIN.'} action="Continue" busy={false}
      onSubmit={first => app.go({ name: 'enroll', first, message: '' })}
      back={<Button onClick={() => { void api.cancelAuth(); app.lock('') }}>Back</Button>} />
  }
  return <PinStep title="Confirm your PIN" detail={busy ? 'Saving your PIN…' : props.message || 'Step 2 of 2 · Re-enter your six-digit PIN.'} action="Activate 30-day session" busy={busy}
    onSubmit={again => {
      if (again !== props.first) { app.go({ name: 'enroll', first: props.first, message: 'PINs do not match. Try again.' }); return }
      setBusy(true)
      api.enroll(props.first!).then(result => app.apply(result), e => app.entry(message(e)))
    }}
    back={<Button disabled={busy} onClick={() => app.go({ name: 'enroll', first: null, message: '' })}>Back</Button>} />
}

export function PinScreen(props: { message: string }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState(props.message || 'Enter your six-digit PIN to unlock live cameras.')
  const [confirm, setConfirm] = useState(false)
  return (
    <>
      <PinStep stage="Protected access" title="Welcome back." detail={detail} action="Unlock cameras  ›" busy={busy}
        onSubmit={pin => {
          setBusy(true); setDetail('Checking PIN…')
          api.unlock(pin).then(result => {
            if (result.state === 'pin') { setBusy(false); setDetail(result.message) } else app.apply(result)
          }, e => { setBusy(false); setDetail(message(e)) })
        }}
        back={<Button disabled={busy} onClick={() => setConfirm(true)}>Sign out / Forgot PIN</Button>}
        extra={<Button disabled={busy} onClick={() => void api.hide()}>Exit</Button>} />
      {confirm && <ConfirmDialog title="Forget this computer's session?" confirm="Sign out"
        message="This stops monitoring and requires your Vivint password and verification again. It does not change your Vivint account."
        onClose={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); void api.signOut().then(() => { app.setAllCameras([]); app.go({ name: 'login', message: 'Signed out.' }) }) }} />}
    </>
  )
}

export function SettingsPin(props: { then: 'settings' | 'manage' | 'changePin' }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState('Enter your PIN to change security, account or camera preferences.')
  return <PinStep stage="Settings access" title="Protected settings" detail={detail} action="Continue" busy={busy}
    onSubmit={pin => {
      setBusy(true); setDetail('Checking PIN…')
      api.verifySettings(pin).then(() => {
        app.go(props.then === 'changePin' ? { name: 'changePin', old: null, next: null, message: '' } : { name: props.then })
      }, e => { setBusy(false); setDetail(message(e)) })
    }}
    back={<Button disabled={busy} onClick={() => app.go({ name: 'grid' })}>Cancel</Button>} />
}

export function ChangePin(props: { old: string | null; next: string | null; message: string }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  if (props.old === null) {
    return <PinStep stage="Change PIN" title="Current PIN" detail={props.message || 'Step 1 of 3 · Enter your current PIN.'} action="Continue" busy={false}
      onSubmit={old => app.go({ name: 'changePin', old, next: null, message: '' })} back={<Button onClick={() => app.go({ name: 'settings' })}>Back</Button>} />
  }
  if (props.next === null) {
    return <PinStep stage="Change PIN" title="New PIN" detail="Step 2 of 3 · Choose a new six-digit PIN." action="Continue" busy={false}
      onSubmit={next => app.go({ name: 'changePin', old: props.old, next, message: '' })} back={<Button onClick={() => app.go({ name: 'changePin', old: null, next: null, message: '' })}>Back</Button>} />
  }
  return <PinStep stage="Change PIN" title="Confirm new PIN" detail={busy ? 'Updating PIN…' : props.message || 'Step 3 of 3 · Re-enter your new PIN.'} action="Save new PIN" busy={busy}
    onSubmit={again => {
      if (again !== props.next) { app.go({ name: 'changePin', old: props.old, next: props.next, message: 'PINs do not match. Try again.' }); return }
      setBusy(true)
      api.changePin(props.old!, props.next!).then(() => {
        app.setSettingsCategory('Security')
        app.go({ name: 'settings' })
        window.setTimeout(() => app.setStatus('PIN changed successfully. Your session expiration is unchanged.'), 0)
      }, e => {
        const text = message(e)
        if (text.includes('Locked for five minutes') || text.includes('PIN locked')) app.entry(text)
        else app.go({ name: 'changePin', old: null, next: null, message: text })
      })
    }}
    back={<Button disabled={busy} onClick={() => app.go({ name: 'changePin', old: props.old, next: null, message: '' })}>Back</Button>} />
}
