// Renew one Vivint source's 30-day sign-in while unlocked; the PIN, other sources and settings are kept.
import { useState } from 'react'
import { api, message } from '../api'
import { Button, Heading, Hint, Progress } from '../components/ui'
import { useApp } from '../state'

export function Renew(props: { instanceId: string; label: string; step: 'login' | 'mfa'; message: string; returnTo: 'grid' | 'settings' }): React.JSX.Element {
  const app = useApp()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(props.message || (props.step === 'mfa' ? 'Enter the code from your latest Vivint message.' : `Sign in to Vivint to restart the 30-day period for ${props.label}.`))
  const leave = (): void => {
    if (props.returnTo === 'settings') { app.setSettingsCategory('Sources'); app.go({ name: 'settings' }) } else app.go({ name: 'grid' })
  }
  const back = (): void => { void api.cancelSourceAuth(); leave() }
  const submit = async (): Promise<void> => {
    if (busy) return
    if (props.step === 'login' ? !email.trim() || !password : !/^[0-9]{4,10}$/.test(code.trim())) return
    setBusy(true); setStatus('Connecting to Vivint…')
    try {
      const result = props.step === 'login'
        ? await api.vivintRenewLogin(props.instanceId, email.trim(), password)
        : await api.vivintRenewVerify(props.instanceId, code.trim())
      setPassword(''); setCode('')
      if (result.status === 'mfa_required') {
        app.go({ name: 'renew', instanceId: props.instanceId, label: props.label, step: 'mfa', message: result.prompt, returnTo: props.returnTo })
        return
      }
      app.setAllCameras(result.cameras)
      void app.refreshSources()
      leave()
      const label = result.source.label || props.label
      window.setTimeout(() => app.setStatus(`${label} renewed for another 30 days.`), 0)
    } catch (e) {
      setPassword(''); setCode(''); setBusy(false); setStatus(message(e))
    }
  }
  return (
    <div className="page" onKeyDown={e => { if (e.key === 'Enter') void submit(); if (e.key === 'Escape') back() }}>
      <Heading title={`Renew ${props.label}`} status="Your PIN, other camera sources and settings stay the same." back={{ label: 'Cancel', onClick: back }} />
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        <div className="auth-card glass">
          <div className="step">{props.step === 'mfa' ? 'Two-step verification' : 'Vivint sign-in'}</div>
          <div className="source-chip"><span aria-hidden="true">🏠</span>{props.label}</div>
          <div className="status" role="status">{status}</div>
          {busy && <Progress />}
          {props.step === 'login' ? <>
            <input className="field" type="email" placeholder="Vivint email" autoComplete="off" spellCheck={false} value={email} disabled={busy} autoFocus onChange={e => setEmail(e.target.value)} />
            <input className="field" type="password" placeholder="Vivint password" autoComplete="off" value={password} disabled={busy} onChange={e => setPassword(e.target.value)} />
          </> : <input className="field" inputMode="numeric" placeholder="Verification code" maxLength={10} value={code} disabled={busy} autoFocus autoComplete="one-time-code"
            onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} />}
          <Button primary disabled={busy || (props.step === 'login' ? !email.trim() || !password : !/^[0-9]{4,10}$/.test(code))} onClick={() => void submit()}>
            {props.step === 'login' ? 'Renew sign-in  ›' : 'Verify'}</Button>
          <Button disabled={busy} onClick={back}>Cancel</Button>
          <Hint>Your Vivint password is used once to sign in and is never saved.</Hint>
        </div>
      </div>
    </div>
  )
}
