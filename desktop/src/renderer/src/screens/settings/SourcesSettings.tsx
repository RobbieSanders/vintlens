// Camera sources hub: every connected account/stream, plus adding, renewing and removing sources.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, ConfirmDialog, Hint, Progress } from '../../components/ui'
import { useApp } from '../../state'
import type { SourceSummary } from '../../../../shared/types'
import { SourceBadge } from '../Cameras'
import { SettingsCard, Subhead } from './kit'

const PROVIDERS: Record<string, { name: string; icon: string }> = {
  vivint: { name: 'Vivint', icon: '🏠' },
  rtsp: { name: 'RTSP stream', icon: '🔗' },
  onvif: { name: 'ONVIF', icon: '🛰️' }
}
const provider = (id: string): { name: string; icon: string } => PROVIDERS[id] ?? { name: id, icon: '📡' }

const expiryText = (s: SourceSummary): string => {
  if (s.status === 'expired') return 'Sign-in expired — renew to resume cameras and alerts'
  if (typeof s.daysRemaining === 'number') return `${s.daysRemaining} day${s.daysRemaining === 1 ? '' : 's'} left on this sign-in`
  if (s.expiresAt) return `Renews by ${new Date(s.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
  return ''
}

export function SourcesSettings(): React.JSX.Element {
  const app = useApp()
  const [removing, setRemoving] = useState<SourceSummary | null>(null)
  const [busyId, setBusyId] = useState('')
  useEffect(() => { void app.refreshSources() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const remove = (s: SourceSummary): void => {
    setRemoving(null); setBusyId(s.instanceId)
    api.removeSource(s.instanceId).then(r => {
      app.setSources(r.sources); app.setAllCameras(r.cameras)
      app.setStatus(`${s.label} removed. Its cameras are no longer shown.`)
    }, e => app.setStatus(message(e))).finally(() => setBusyId(''))
  }
  const count = app.sources.length
  const cameraCount = app.allCameras.length

  return <>
    <SettingsCard icon="📡" title="Connected sources"
      description={count ? `${count} source${count === 1 ? '' : 's'} · ${cameraCount} camera${cameraCount === 1 ? '' : 's'} on this PC` : 'Cameras from every source you connect appear together on one dashboard.'}>
      {count === 0 && <div className="source-empty">
        <span aria-hidden="true">🔌</span>
        <div>
          <div className="setting-title">No camera sources yet</div>
          <div className="setting-sub">Add your first source below — your cameras show up on the dashboard as soon as it connects.</div>
        </div>
      </div>}
      {count > 0 && <div className="source-list">
        {app.sources.map(s => {
          const p = provider(s.providerId)
          const expiry = expiryText(s)
          return (
            <div key={s.instanceId} className={`source-row ${s.status}${s.enabled ? '' : ' disabled'}`}>
              <span className="source-icon" aria-hidden="true">{p.icon}</span>
              <div className="source-text">
                <div className="source-title">
                  <span className="source-name">{s.label}</span>
                  <SourceBadge status={s.status} />
                  {!s.enabled && <span className="source-badge off">Paused</span>}
                </div>
                <div className="source-sub">{[p.name, expiry].filter(Boolean).join('  ·  ')}</div>
                {s.detail && <div className="source-detail">{s.detail}</div>}
              </div>
              <div className="source-actions">
                {s.providerId === 'vivint' && <Button className="small" primary={s.status === 'expired' || s.status === 'expiring'} disabled={busyId === s.instanceId}
                  onClick={() => app.go({ name: 'renew', instanceId: s.instanceId, label: s.label, step: 'login', message: '', returnTo: 'settings' })}>Renew</Button>}
                <Button className="small danger" disabled={busyId === s.instanceId} onClick={() => setRemoving(s)}>{busyId === s.instanceId ? 'Removing…' : 'Remove'}</Button>
              </div>
            </div>
          )
        })}
      </div>}
    </SettingsCard>

    <AddSource />

    {removing && <ConfirmDialog title={`Remove ${removing.label}?`} confirm="Remove source"
      message={`ArgusView will forget this source’s saved sign-in on this PC, and its cameras will disappear from your dashboard. Your ${provider(removing.providerId).name} account itself isn’t changed — you can add it again any time.`}
      onClose={() => setRemoving(null)} onConfirm={() => remove(removing)} />}
  </>
}

function AddSource(): React.JSX.Element {
  const app = useApp()
  const [step, setStep] = useState<'pick' | 'login' | 'mfa'>('pick')
  const [label, setLabel] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  // Leaving Settings mid-sign-in must not keep a pending Vivint login alive.
  const stepRef = useRef(step)
  stepRef.current = step
  useEffect(() => () => { if (stepRef.current === 'mfa') void api.cancelSourceAuth() }, [])

  const reset = (): void => { setStep('pick'); setLabel(''); setEmail(''); setPassword(''); setCode(''); setStatus(''); setBusy(false) }
  const cancel = (): void => { if (step === 'mfa') void api.cancelSourceAuth(); reset() }
  const canSubmit = !busy && (step === 'login' ? !!email.trim() && !!password : /^[0-9]{4,10}$/.test(code.trim()))
  const submit = async (): Promise<void> => {
    if (!canSubmit) return
    setBusy(true); setStatus('Connecting to Vivint…')
    try {
      const result = step === 'login' ? await api.vivintLogin(email.trim(), password, label.trim() || undefined) : await api.vivintVerify(code.trim())
      setPassword(''); setCode('')
      if (result.status === 'mfa_required') { setBusy(false); setStep('mfa'); setStatus(result.prompt || 'Enter the code from your latest Vivint message.'); return }
      app.setAllCameras(result.cameras)
      void app.refreshSources()
      const added = result.cameras.length
      reset()
      app.setStatus(`${result.source.label} connected${added ? ` · ${added} camera${added === 1 ? '' : 's'} available` : ''}.`)
      app.toast(`✓ ${result.source.label} connected.`)
    } catch (e) {
      setPassword(''); setCode(''); setBusy(false)
      setStatus(message(e))
      if (step === 'mfa') setStep('login')
    }
  }

  if (step === 'pick') {
    return (
      <SettingsCard icon="➕" title="Add camera source" description="Bring more cameras into ArgusView. Each source keeps its own sign-in.">
        <div className="source-options">
          <button type="button" className="source-option" onClick={() => { setStep('login'); setStatus('') }}>
            <span className="source-icon" aria-hidden="true">🏠</span>
            <span className="setting-text">
              <span className="setting-title">Vivint</span>
              <span className="setting-sub">Sign in with your Vivint email and password. Add more than one account if you have several homes.</span>
            </span>
            <span className="setting-chev" aria-hidden="true">›</span>
          </button>
          <Subhead>Coming in the next update</Subhead>
          <div className="source-option soon" aria-disabled="true">
            <span className="source-icon" aria-hidden="true">🔗</span>
            <span className="setting-text">
              <span className="setting-title">Manual RTSP / stream URL</span>
              <span className="setting-sub">Add any IP camera or NVR by its stream address.</span>
            </span>
            <span className="source-badge soon">Coming soon</span>
          </div>
          <div className="source-option soon" aria-disabled="true">
            <span className="source-icon" aria-hidden="true">🛰️</span>
            <span className="setting-text">
              <span className="setting-title">ONVIF auto-discovery</span>
              <span className="setting-sub">Find compatible cameras on your local network automatically.</span>
            </span>
            <span className="source-badge soon">Coming soon</span>
          </div>
        </div>
      </SettingsCard>
    )
  }

  return (
    <SettingsCard icon="🏠" title={step === 'mfa' ? 'Verify your Vivint sign-in' : 'Connect Vivint'}
      description={step === 'mfa' ? 'Vivint sent a verification code to your phone or email.' : 'Your cameras appear on the dashboard as soon as you’re connected.'}>
      <div className="source-form" onKeyDown={e => { if (e.key === 'Enter') void submit(); if (e.key === 'Escape') { e.stopPropagation(); cancel() } }}>
        <div className="source-steps" aria-hidden="true">
          <span className={step === 'login' ? 'on' : 'done'}>1 · Sign in</span>
          <span className={step === 'mfa' ? 'on' : ''}>2 · Verify</span>
        </div>
        {status && <div className="status" role="status">{status}</div>}
        {busy && <Progress />}
        {step === 'login' ? <>
          <label className="source-field">
            <span>Name <em>(optional)</em></span>
            <input className="field" placeholder="Home Vivint" maxLength={40} spellCheck={false} value={label} disabled={busy} autoFocus onChange={e => setLabel(e.target.value)} />
          </label>
          <label className="source-field">
            <span>Vivint email</span>
            <input className="field" type="email" placeholder="you@example.com" autoComplete="off" spellCheck={false} value={email} disabled={busy} onChange={e => setEmail(e.target.value)} />
          </label>
          <label className="source-field">
            <span>Vivint password</span>
            <input className="field" type="password" placeholder="Password" autoComplete="off" value={password} disabled={busy} onChange={e => setPassword(e.target.value)} />
          </label>
        </> : (
          <label className="source-field">
            <span>Verification code</span>
            <input className="field code" inputMode="numeric" placeholder="123456" maxLength={10} value={code} disabled={busy} autoFocus autoComplete="one-time-code"
              onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} />
          </label>
        )}
        <div className="action-row">
          <Button primary disabled={!canSubmit} onClick={() => void submit()}>{busy ? 'Connecting…' : step === 'mfa' ? 'Verify & connect' : 'Connect Vivint  ›'}</Button>
          <Button disabled={busy && step === 'login'} onClick={cancel}>Cancel</Button>
        </div>
        <Hint>Your Vivint password is used once to sign in and is never saved. The sign-in lasts 30 days and can be renewed here.</Hint>
      </div>
    </SettingsCard>
  )
}
