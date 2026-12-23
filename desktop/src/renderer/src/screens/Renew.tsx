// Renew one source's time-limited sign-in while unlocked; the PIN, other sources and settings are kept.
// Fully declarative: the form is generated from the source's connector plugin `setupSchema`.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../api'
import { Button, Heading, Hint, Progress } from '../components/ui'
import { Icon } from '../components/Icon'
import { useApp } from '../state'
import type { InstalledPluginInfo, PluginSetupField } from '../../../shared/types'
import { fieldInvalid, isSecret } from './settings/SourcesSettings'

/** Used until the plugin's schema loads (or if the plugin can't be found). */
const FALLBACK_FIELDS: PluginSetupField[] = [
  { name: 'email', type: 'email', label: 'Email', placeholder: 'you@example.com', required: true },
  { name: 'password', type: 'password', label: 'Password', placeholder: 'Password', required: true, secret: true }
]

export function Renew(props: { instanceId: string; label: string; step: 'login' | 'mfa'; message: string; returnTo: 'grid' | 'settings' }): React.JSX.Element {
  const app = useApp()
  const source = app.sources.find(s => s.instanceId === props.instanceId)
  const [plugin, setPlugin] = useState<InstalledPluginInfo | null>(null)
  useEffect(() => {
    if (!source) return
    let alive = true
    api.plugins().then(list => { if (alive) setPlugin(list.find(p => p.id === source.providerId) ?? null) }, () => {})
    return () => { alive = false }
  }, [source?.providerId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Renewal keeps the existing source name, so a schema `label` field is never asked again.
  const schema = plugin?.setupSchema.filter(f => f.name !== 'label')
  const fields = schema && schema.length ? schema : FALLBACK_FIELDS
  const providerName = plugin?.name || 'your camera source'
  const [values, setValues] = useState<Record<string, string>>({})
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [status, setStatus] = useState(props.message || (props.step === 'mfa' ? 'Enter the verification code you were just sent.' : `Sign in again to renew ${props.label}.`))
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const val = (name: string): string => values[name] ?? ''
  const problems = fields.map(f => fieldInvalid(f, val(f.name)))
  const canSubmit = !busy && (props.step === 'login' ? problems.every(p => !p) : /^[0-9]{4,10}$/.test(code.trim()))
  // Clearing a secret also forgets it was touched, so "required" doesn't flash red before the user types again.
  const clearSecrets = (): void => {
    const secret = (k: string): boolean => fields.some(f => f.name === k && isSecret(f))
    setValues(v => Object.fromEntries(Object.entries(v).filter(([k]) => !secret(k))))
    setTouched(t => Object.fromEntries(Object.entries(t).filter(([k]) => !secret(k))))
  }

  const leave = (nextStatus = ''): void => {
    if (props.returnTo === 'settings') { app.setSettingsCategory('Sources'); app.go({ name: 'settings' }, nextStatus) } else app.go({ name: 'grid' }, nextStatus)
  }
  const back = (): void => { void api.cancelSourceAuth().catch(() => {}); leave() }
  const submit = async (): Promise<void> => {
    if (!canSubmit) { if (props.step === 'login') setTouched(Object.fromEntries(fields.map(f => [f.name, true]))); return }
    setBusy(true); setFailed(false); setStatus(`Connecting to ${providerName}…`)
    try {
      const result = props.step === 'login'
        ? await api.renewPluginSource(props.instanceId, Object.fromEntries(fields.map(f => [f.name, isSecret(f) ? val(f.name) : val(f.name).trim()]).filter(([, v]) => v !== '')))
        : await api.renewVerifyPluginSource(props.instanceId, code.trim())
      if (!alive.current) return
      clearSecrets(); setCode('')
      if (result.status === 'mfa_required') {
        app.go({ name: 'renew', instanceId: props.instanceId, label: props.label, step: 'mfa', message: result.prompt, returnTo: props.returnTo })
        return
      }
      app.setAllCameras(result.cameras)
      void app.refreshSources()
      const label = result.source.label || props.label
      leave(`${label} renewed.`)
      app.toast(`✓ ${label} renewed.`)
    } catch (e) {
      if (!alive.current) return
      clearSecrets(); setCode(''); setBusy(false); setFailed(true); setStatus(message(e))
    }
  }

  const backSafe = (): void => { if (!busy) back() }
  return (
    <div className="page scroll" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void submit(); if (e.key === 'Escape') backSafe() }}>
      <Heading title={`Renew ${props.label}`} status="Your PIN, other camera sources and settings stay the same." back={{ label: 'Cancel', onClick: backSafe }} />
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        <div className="auth-card glass">
          <div className="step">{props.step === 'mfa' ? 'Two-step verification' : plugin ? `${plugin.name} sign-in` : 'Sign in again'}</div>
          <div className="source-chip"><Icon name="plug" size={13} />{props.label}</div>
          <div className={`status${failed ? ' error' : ''}`} role={failed ? 'alert' : 'status'}>{status}</div>
          {busy && <Progress />}
          {props.step === 'login' ? fields.map((f, i) => {
            const problem = problems[i]
            const show = !!touched[f.name] && !!problem
            return (
              <label key={f.name} className="source-field">
                <span>{f.label}{!f.required && <em> (optional)</em>}</span>
                <input className={`field${f.type === 'url' ? ' mono' : ''}${show ? ' invalid' : ''}`}
                  type={isSecret(f) ? 'password' : f.type === 'number' ? 'text' : f.type}
                  inputMode={f.type === 'number' ? 'decimal' : f.type === 'email' ? 'email' : f.type === 'url' ? 'url' : undefined}
                  placeholder={f.placeholder} required={f.required} aria-invalid={show || undefined}
                  autoComplete="off" spellCheck={false} value={val(f.name)} disabled={busy} autoFocus={i === 0}
                  onChange={e => { const v = e.target.value; setValues(prev => ({ ...prev, [f.name]: v })) }}
                  onBlur={() => setTouched(t => ({ ...t, [f.name]: true }))} />
                {show && <span className="field-error">{problem === 'required' ? `${f.label} is required.` : problem}</span>}
              </label>
            )
          }) : (
            <label className="source-field">
              <span>Verification code</span>
              <input className="field code" inputMode="numeric" placeholder="123456" maxLength={10} value={code} disabled={busy} autoFocus autoComplete="one-time-code"
                onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} />
            </label>
          )}
          <Button primary disabled={busy || (props.step === 'mfa' && !canSubmit)} onClick={() => void submit()}>
            {busy ? 'Connecting…' : props.step === 'login' ? 'Renew sign-in  ›' : 'Verify'}</Button>
          <Button disabled={busy} onClick={back}>Cancel</Button>
          <Hint>Your password is used once to sign in and is never saved.</Hint>
        </div>
      </div>
    </div>
  )
}
