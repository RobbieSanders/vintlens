// Guided "Add a camera" flow: pick a method → one focused form → instant payoff on the live dashboard.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, Hint, Progress, Toggle } from '../../components/ui'
import { Icon, type IconName } from '../../components/Icon'
import { useApp } from '../../state'
import type { BridgeAddInput, BridgeInspectResult, BridgeKind, CameraView, InstalledPluginInfo, OnvifDiscoveredDevice, OnvifInspectResult, OnvifProfileSummary, PluginSetupField, RtspCameraInput, SourceAuthResult, SourceSummary, StreamProbeResult } from '../../../../shared/types'
import { MoreOptions } from './kit'

export type FlowStart = { kind: 'choose' } | { kind: 'rtsp' } | { kind: 'onvif' } | { kind: 'hub' } | { kind: 'plugin'; id: string; banner?: string }
type Step = FlowStart | { kind: 'done'; label: string; count: number }
type Connected = (label: string, count: number) => void

/** Built-in methods; a plugin that shares one of these ids just powers that method instead of adding a card. */
export const BUILT_IN_IDS = new Set(['rtsp', 'onvif', 'bridge'])
export const startForPlugin = (p: InstalledPluginInfo, banner?: string): FlowStart =>
  p.id === 'rtsp' ? { kind: 'rtsp' } : p.id === 'onvif' ? { kind: 'onvif' } : p.id === 'bridge' ? { kind: 'hub' } : { kind: 'plugin', id: p.id, banner }
export const installedBanner = (p: InstalledPluginInfo): string => `✓ ${p.name} installed — sign in below to load your cameras.`

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i
const HTTP_RE = /^https?:\/\/[^\s/]+\S*$/i
const HTTPS_RE = /^https:\/\/[^\s/]+\/\S*$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const fieldInvalid = (f: PluginSetupField, raw: string): string => {
  const v = raw.trim()
  if (!v) return f.required ? 'required' : ''
  if (f.type === 'email' && !EMAIL_RE.test(v)) return 'Enter a valid email address.'
  if (f.type === 'url' && !URL_RE.test(v)) return 'Enter a full address, like https://… or rtsp://…'
  if (f.type === 'number' && !Number.isFinite(Number(v))) return 'Enter a number.'
  return ''
}
export const isSecret = (f: PluginSetupField): boolean => f.type === 'password' || !!f.secret

const camerasFor = (res: { source: SourceSummary; cameras: CameraView[] }): number =>
  res.cameras.filter(c => c.sourceId === res.source.instanceId || c.sourceId === `${res.source.providerId}:${res.source.instanceId}`).length

/** Friendly monogram tile for a brand/plugin — stable hue per name. */
export function BrandMark(props: { name: string; className?: string }): React.JSX.Element {
  let h = 0
  for (const ch of props.name) h = (h * 31 + ch.charCodeAt(0)) % 360
  return <span className={`brand-mono${props.className ? ' ' + props.className : ''}`} aria-hidden="true" style={{ '--hue': String(h) } as React.CSSProperties}>{(props.name.trim()[0] || '?').toUpperCase()}</span>
}

function ErrorBanner(props: { title?: string; text: string }): React.JSX.Element {
  return (
    <div className="probe-banner fail" role="alert">
      <span className="probe-icon" aria-hidden="true">!</span>
      <div className="probe-body">{props.title && <div className="probe-title">{props.title}</div>}<div className="probe-detail">{props.text}</div></div>
    </div>
  )
}

const METHODS: { kind: 'onvif' | 'rtsp' | 'hub'; icon: IconName; title: string; sub: string }[] = [
  { kind: 'onvif', icon: 'search', title: 'Scan my network', sub: 'Find IP cameras automatically (Reolink, Tapo, Hikvision, Amcrest…)' },
  { kind: 'rtsp', icon: 'link', title: 'Enter camera URL', sub: 'Add any camera using its RTSP or stream link' },
  { kind: 'hub', icon: 'home', title: 'Connect a home hub', sub: 'Import cameras from Home Assistant, Frigate, or go2rtc' }
]
const STEP_NAMES = ['Choose', 'Connect', 'Watch']

export function AddCameraFlow(props: {
  plugins: InstalledPluginInfo[]
  onPlugins: (list: InstalledPluginInfo[]) => void
  start?: FlowStart
  /** Present when there's somewhere to go back to (i.e. at least one source is connected). */
  onClose?: () => void
  /** Fires the moment something connects, before the success card shows. */
  onConnected?: () => void
}): React.JSX.Element {
  const app = useApp()
  const [step, setStep] = useState<Step>(props.start ?? { kind: 'choose' })
  const [installing, setInstalling] = useState(false)
  const external = props.plugins.filter(p => p.status === 'running' && !BUILT_IN_IDS.has(p.id))
  const plugin = step.kind === 'plugin' ? props.plugins.find(p => p.id === step.id) : undefined

  const choose = (): void => {
    if (step.kind === 'plugin') api.cancelSourceAuth().catch(() => {})
    setStep({ kind: 'choose' })
  }
  const connected: Connected = (label, count) => { props.onConnected?.(); setStep({ kind: 'done', label, count }) }
  const ready = (p: InstalledPluginInfo): void => { setInstalling(false); setStep(startForPlugin(p, installedBanner(p))) }

  const inForm = step.kind !== 'choose' && step.kind !== 'done'
  const back = inForm ? { label: 'Choose another method', run: choose } : props.onClose ? { label: 'My cameras', run: props.onClose } : null
  const stepNo = step.kind === 'choose' ? 0 : step.kind === 'done' ? 2 : 1
  const head = step.kind === 'choose' ? { title: 'How would you like to add a camera?', sub: 'Pick one — you can always add more later.' }
    : step.kind === 'onvif' ? { title: 'Scan my network', sub: 'Looking for cameras on the same network as this PC.' }
      : step.kind === 'rtsp' ? { title: 'Enter camera URL', sub: 'Paste the stream link from your camera’s app or manual.' }
        : step.kind === 'hub' ? { title: 'Connect a home hub', sub: 'Bring in every camera from your hub in one step.' }
          : step.kind === 'plugin' ? { title: `Sign in to ${plugin?.name ?? 'your account'}`, sub: `Use the same account you use in the ${plugin?.name ?? 'brand’s'} app.` }
            : null

  return (
    <div className="settings-card add-flow" onKeyDown={e => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (inForm) { e.preventDefault(); e.stopPropagation(); choose() } else if (props.onClose) { e.preventDefault(); e.stopPropagation(); props.onClose() }
    }}>
      <div className="add-flow-top">
        {back ? <button type="button" className="flow-back" onClick={back.run}><Icon name="chevronLeft" size={15} /> {back.label}</button> : <span />}
        <ol className="flow-steps" aria-label={`Step ${stepNo + 1} of 3`}>
          {STEP_NAMES.map((n, i) => <li key={n} className={i === stepNo ? 'on' : i < stepNo ? 'done' : ''}><span className="flow-dot" aria-hidden="true">{i < stepNo ? <Icon name="check" size={12} strokeWidth={2.4} /> : i + 1}</span>{n}</li>)}
        </ol>
      </div>

      {head && <div className="flow-head">
        {step.kind === 'plugin' && plugin && <BrandMark name={plugin.name} className="lg" />}
        <div>
          <h3 className="flow-title">{head.title}</h3>
          <p className="flow-sub">{head.sub}</p>
        </div>
      </div>}

      <div className="flow-body" key={step.kind === 'plugin' ? `plugin:${step.id}` : step.kind}>
        {step.kind === 'choose' && <>
          <div className="method-grid" role="list">
            {METHODS.map(m => (
              <button key={m.kind} type="button" role="listitem" className="method-card" onClick={() => setStep({ kind: m.kind })}>
                <span className="method-icon" aria-hidden="true"><Icon name={m.icon} size={21} /></span>
                <span className="method-text"><span className="method-title">{m.title}</span><span className="method-sub">{m.sub}</span></span>
                <span className="method-chev" aria-hidden="true">›</span>
              </button>
            ))}
            {external.map(p => (
              <button key={p.id} type="button" role="listitem" className="method-card brand" onClick={() => setStep({ kind: 'plugin', id: p.id })}>
                <BrandMark name={p.name} />
                <span className="method-text"><span className="method-title">{p.name}</span><span className="method-sub">{p.setupSchema.length ? 'Sign in to connect your cameras' : 'Connect your cameras'}</span></span>
                <span className="method-chev" aria-hidden="true">›</span>
              </button>
            ))}
          </div>
          <div className="method-footer">
            {installing
              ? <PluginInstaller onPlugins={props.onPlugins} onReady={ready} onCancel={() => setInstalling(false)} />
              : <button type="button" className="link-btn" onClick={() => setInstalling(true)}>Have another brand? <b>Install a plugin ›</b></button>}
          </div>
        </>}
        {step.kind === 'onvif' && <OnvifForm onConnected={connected} />}
        {step.kind === 'rtsp' && <RtspForm onConnected={connected} />}
        {step.kind === 'hub' && <HubForm onConnected={connected} />}
        {step.kind === 'plugin' && (plugin && plugin.status === 'running'
          ? <PluginForm plugin={plugin} banner={step.banner} onConnected={connected} />
          : <div className="source-form flow-form">
            <ErrorBanner title={plugin ? `${plugin.name} isn’t running` : 'This plugin is no longer installed'} text={plugin?.error || 'Choose another method, or reinstall the plugin.'} />
            <div className="action-row"><Button primary onClick={choose}>Choose another method</Button></div>
          </div>)}
        {step.kind === 'done' && (
          <div className="add-success" role="status">
            <div className="success-check" aria-hidden="true"><Icon name="check" size={30} strokeWidth={2.2} /></div>
            <h3>Connected — {step.count ? `${plural(step.count, 'camera')} ready` : 'you’re all set'}</h3>
            <p>{step.count ? `${step.label} is live on your dashboard.` : `${step.label} is connected. Its cameras appear as soon as they report in.`}</p>
            <div className="action-row">
              <Button primary autoFocus onClick={() => app.go({ name: 'grid' })} onMouseEnter={app.prewarmDashboard}>View live cameras  ›</Button>
              <Button onClick={() => setStep({ kind: 'choose' })}>Add another camera</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** Import a plugin by .zip, folder or HTTPS link. `onReady` fires only once the plugin is installed and running. */
export function PluginInstaller(props: { onPlugins: (list: InstalledPluginInfo[]) => void; onReady: (p: InstalledPluginInfo) => void; onCancel?: () => void }): React.JSX.Element {
  const app = useApp()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<'' | 'zip' | 'folder' | 'url'>('')
  const [error, setError] = useState('')
  const urlOk = HTTPS_RE.test(url.trim())

  const install = async (how: 'zip' | 'folder' | 'url'): Promise<void> => {
    if (busy || (how === 'url' && !urlOk)) return
    setBusy(how); setError('')
    try {
      const r = how === 'zip' ? await api.installPluginZip() : how === 'folder' ? await api.installPluginFolder() : await api.installPluginUrl(url.trim())
      if (!r) return // picker cancelled
      props.onPlugins(r.plugins)
      if (how === 'url') setUrl('')
      const p = r.installed
      app.setStatus(`${p.name} v${p.version} installed.`)
      if (p.status === 'running') { app.toast(`✓ ${p.name} installed.`); props.onReady(p) }
      else setError(`${p.name} was installed but couldn’t start${p.error ? `: ${p.error}` : '.'}`)
    } catch (e) { setError(message(e)) } finally { setBusy('') }
  }

  return (
    <div className="plugin-installer">
      <div className="installer-head">
        <div>
          <div className="installer-title">Install a plugin</div>
          <div className="installer-sub">Plugins add support for more camera brands. Import the file you downloaded, or paste its link.</div>
        </div>
        {props.onCancel && <Button className="small ghost" disabled={!!busy} onClick={props.onCancel}>Cancel</Button>}
      </div>
      <div className="installer-actions">
        <Button disabled={!!busy} onClick={() => void install('zip')}>{busy === 'zip' ? 'Importing…' : <><Icon name="zip" size={15} /> Import .zip</>}</Button>
        <Button disabled={!!busy} onClick={() => void install('folder')}>{busy === 'folder' ? 'Importing…' : <><Icon name="folder" size={15} /> Import folder</>}</Button>
      </div>
      <div className="installer-or"><span>or paste a link</span></div>
      <div className="plugin-install-bar">
        <input className={`field mono${url.trim() && !urlOk ? ' invalid' : ''}`} placeholder="https://github.com/…/plugin.zip"
          aria-label="Plugin download link" spellCheck={false} autoComplete="off" value={url} disabled={!!busy}
          onChange={e => { setUrl(e.target.value); setError('') }} onKeyDown={e => { if (e.key === 'Enter') void install('url') }} />
        <Button primary disabled={!urlOk || !!busy} onClick={() => void install('url')}>{busy === 'url' ? 'Installing…' : 'Install'}</Button>
      </div>
      {url.trim() && !urlOk && <div className="field-error">Use a secure https:// link to the plugin’s .zip file.</div>}
      {busy && <Progress />}
      {error && <ErrorBanner title="Couldn’t install this plugin" text={error} />}
      <Hint><Icon name="lock" size={13} className="hint-icon" /> Plugins run in their own isolated process. Any sign-in you give them stays encrypted on this PC.</Hint>
    </div>
  )
}

/* ---------------- Plugin sign-in ---------------- */

function PluginForm(props: { plugin: InstalledPluginInfo; banner?: string; onConnected: Connected }): React.JSX.Element {
  const app = useApp()
  const { plugin } = props
  const fields = plugin.setupSchema
  const hasLabelField = fields.some(f => f.name === 'label')
  // An optional "label" field is tucked away and prefilled; everything else stays front and center.
  const labelField = fields.find(f => f.name === 'label' && !f.required)
  const main = fields.filter(f => f !== labelField)
  const [values, setValues] = useState<Record<string, string>>(() => (hasLabelField ? { label: plugin.name } : {} as Record<string, string>))
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [label, setLabel] = useState('')
  const [step, setStep] = useState<'login' | 'mfa'>('login')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [failed, setFailed] = useState(false)
  const stepRef = useRef(step)
  stepRef.current = step
  useEffect(() => () => { if (stepRef.current === 'mfa') api.cancelSourceAuth().catch(() => {}) }, [])

  const val = (name: string): string => values[name] ?? ''
  const problems = fields.map(f => fieldInvalid(f, val(f.name)))
  const canSubmit = !busy && (step === 'login' ? problems.every(p => !p) : /^[0-9]{4,10}$/.test(code.trim()))
  const clearSecrets = (): void => setValues(v => Object.fromEntries(Object.entries(v).filter(([k]) => !fields.some(f => f.name === k && isSecret(f)))))

  const submit = async (): Promise<void> => {
    if (!canSubmit) { if (step === 'login') setTouched(Object.fromEntries(fields.map(f => [f.name, true]))); return }
    setBusy(true); setFailed(false); setStatus(step === 'mfa' ? 'Verifying…' : `Signing in to ${plugin.name}…`)
    try {
      let result: SourceAuthResult
      if (step === 'login') {
        const config = Object.fromEntries(fields.map(f => [f.name, isSecret(f) ? val(f.name) : val(f.name).trim()]).filter(([, v]) => v !== ''))
        const name = (hasLabelField ? val('label') : label).trim() || plugin.name
        result = await api.connectPluginSource(plugin.id, config, name)
      } else {
        result = await api.verifyPluginSource(plugin.id, code.trim())
      }
      clearSecrets(); setCode('')
      if (result.status === 'mfa_required') { setBusy(false); setStep('mfa'); setStatus(result.prompt || `Enter the code ${plugin.name} just sent you.`); return }
      app.setAllCameras(result.cameras)
      void app.refreshSources()
      const added = camerasFor(result)
      app.setStatus(`${result.source.label} connected${added ? ` · ${plural(added, 'camera')} ready` : ''}.`)
      stepRef.current = 'login'
      props.onConnected(result.source.label, added)
    } catch (e) {
      clearSecrets(); setCode(''); setBusy(false); setFailed(true)
      setStatus(message(e))
      if (step === 'mfa') setStep('login')
    }
  }

  const fieldInput = (f: PluginSetupField, autoFocus: boolean): React.JSX.Element => {
    const i = fields.indexOf(f)
    const problem = problems[i]
    const show = !!touched[f.name] && !!problem
    return (
      <label key={f.name} className="source-field">
        <span>{f.label}{!f.required && <em> (optional)</em>}</span>
        <input className={`field${f.type === 'url' ? ' mono' : ''}${show ? ' invalid' : ''}`}
          type={isSecret(f) ? 'password' : f.type === 'number' ? 'text' : f.type}
          inputMode={f.type === 'number' ? 'decimal' : f.type === 'email' ? 'email' : f.type === 'url' ? 'url' : undefined}
          placeholder={f.placeholder} required={f.required} aria-invalid={show || undefined}
          autoComplete="off" spellCheck={false} value={val(f.name)} disabled={busy} autoFocus={autoFocus}
          onChange={e => { const v = e.target.value; setValues(prev => ({ ...prev, [f.name]: v })) }}
          onBlur={() => setTouched(t => ({ ...t, [f.name]: true }))} />
        {show && <span className="field-error">{problem === 'required' ? `${f.label} is required.` : problem}</span>}
      </label>
    )
  }

  return (
    <div className="source-form flow-form centered" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void submit() }}>
      {props.banner && step === 'login' && !failed && <div className="flow-banner" role="status">{props.banner}</div>}
      {step === 'mfa' && <div className="source-steps" aria-hidden="true">
        <span className="done"><Icon name="check" size={13} strokeWidth={2.2} /> Sign in</span>
        <span className="on">2 · Verify</span>
      </div>}
      {(status || step === 'mfa') && <div className={`status${failed ? ' error' : ''}`} role={failed ? 'alert' : 'status'}>
        {status || `${plugin.name} sent a verification code to your phone or email.`}
      </div>}
      {busy && <Progress />}
      {step === 'login' ? <>
        {main.map((f, i) => fieldInput(f, i === 0))}
        {main.length === 0 && <div className="field-hint">No sign-in needed — just connect.</div>}
        {(labelField || !hasLabelField) && <MoreOptions label="Account name">
          {labelField ? fieldInput(labelField, false) : <label className="source-field">
            <span>Account name <em>(optional — helps if you add more than one)</em></span>
            <input className="field" placeholder={plugin.name} maxLength={40} spellCheck={false} value={label} disabled={busy} onChange={e => setLabel(e.target.value)} />
          </label>}
        </MoreOptions>}
      </> : (
        <label className="source-field">
          <span>Verification code</span>
          <input className="field code" inputMode="numeric" placeholder="123456" maxLength={10} value={code} disabled={busy} autoFocus autoComplete="one-time-code"
            onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} />
        </label>
      )}
      <div className="action-row">
        <Button primary disabled={busy || (step === 'mfa' && !canSubmit)} onClick={() => void submit()}>
          {busy ? (step === 'mfa' ? 'Verifying…' : 'Signing in…') : step === 'mfa' ? 'Verify & connect' : 'Sign in  ›'}
        </Button>
      </div>
      <Hint><Icon name="lock" size={13} className="hint-icon" /> Your {plugin.name} sign-in is encrypted on this PC and only used to load your cameras.</Hint>
    </div>
  )
}

/* ---------------- Stream URL ---------------- */

function ProbeBanner(props: { result: StreamProbeResult }): React.JSX.Element {
  const r = props.result
  return (
    <div className={`probe-banner ${r.ok ? 'ok' : 'fail'}`} role="status">
      <span className="probe-icon" aria-hidden="true"><Icon name={r.ok ? 'check' : 'alert'} size={16} strokeWidth={2} /></span>
      <div className="probe-body">
        <div className="probe-title">{r.ok ? 'Looks good — the camera answered' : 'Couldn’t open this stream'}</div>
        {r.ok && <div className="probe-chips">
          {r.codec && <span className="probe-chip">{r.codec.toUpperCase()}</span>}
          {r.resolution && <span className="probe-chip">{r.resolution}</span>}
          {typeof r.hasAudio === 'boolean' && <span className={`probe-chip${r.hasAudio ? '' : ' dim'}`}><Icon name={r.hasAudio ? 'volume' : 'volumeOff'} size={13} />{r.hasAudio ? 'Audio' : 'No audio'}</span>}
          {typeof r.latencyMs === 'number' && <span className="probe-chip">{Math.round(r.latencyMs)} ms</span>}
        </div>}
        {r.detail && <div className="probe-detail">{r.detail}</div>}
      </div>
    </div>
  )
}

function RtspForm(props: { onConnected: Connected }): React.JSX.Element {
  const app = useApp()
  const [name, setName] = useState('')
  const [group, setGroup] = useState('')
  const [hdUrl, setHdUrl] = useState('')
  const [sdUrl, setSdUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [audio, setAudio] = useState(true)
  const [probe, setProbe] = useState<StreamProbeResult | null>(null)
  const [busy, setBusy] = useState<'' | 'test' | 'add'>('')
  const [error, setError] = useState('')

  const hdOk = URL_RE.test(hdUrl.trim())
  const sdOk = !sdUrl.trim() || URL_RE.test(sdUrl.trim())
  const ready = !busy && hdOk && sdOk
  const edit = (fn: (v: string) => void) => (v: string): void => { fn(v); setProbe(null); setError('') }
  const fallbackName = (): string => { try { return new URL(hdUrl.trim()).hostname || 'Camera' } catch { return 'Camera' } }
  const input = (): RtspCameraInput => ({
    name: name.trim() || fallbackName(), hdUrl: hdUrl.trim(), sdUrl: sdUrl.trim() || undefined,
    username: username.trim() || undefined, password: password || undefined, groupLabel: group.trim() || undefined, audio
  })

  const test = async (): Promise<void> => {
    if (!ready) return
    setBusy('test'); setError(''); setProbe(null)
    try {
      const r = await api.testRtspStream(input())
      setProbe(r)
      if (r.ok && r.hasAudio === false) setAudio(false)
    } catch (e) { setError(message(e)) } finally { setBusy('') }
  }
  const add = async (): Promise<void> => {
    if (!ready) return
    setBusy('add'); setError('')
    try {
      const res = await api.addRtspCamera(input())
      setPassword('')
      app.setAllCameras(res.cameras)
      void app.refreshSources()
      app.setStatus(`${res.source.label} added to your dashboard.`)
      props.onConnected(res.source.label, camerasFor(res) || 1)
    } catch (e) { setError(message(e)); setBusy('') }
  }

  return (
    <div className="source-form wide flow-form" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void add() }}>
      <label className="source-field">
        <span>Camera name <em>(optional)</em></span>
        <input className="field" placeholder="Front door" maxLength={60} spellCheck={false} value={name} disabled={!!busy} autoFocus onChange={e => setName(e.target.value)} />
      </label>
      <label className="source-field">
        <span>Stream URL</span>
        <input className={`field mono${hdUrl.trim() && !hdOk ? ' invalid' : ''}`} placeholder="rtsp://192.168.1.50:554/stream1" spellCheck={false} autoComplete="off" value={hdUrl} disabled={!!busy}
          onChange={e => edit(setHdUrl)(e.target.value)} />
        {hdUrl.trim() && !hdOk
          ? <span className="field-error">Stream links start with rtsp://, rtsps:// or http://.</span>
          : <span className="field-hint">Usually found in your camera’s app or manual, and starts with rtsp://</span>}
      </label>
      <div className="source-field-grid">
        <label className="source-field">
          <span>Username <em>(if needed)</em></span>
          <input className="field" placeholder="admin" autoComplete="off" spellCheck={false} value={username} disabled={!!busy} onChange={e => edit(setUsername)(e.target.value)} />
        </label>
        <label className="source-field">
          <span>Password <em>(if needed)</em></span>
          <input className="field" type="password" placeholder="Password" autoComplete="off" value={password} disabled={!!busy} onChange={e => edit(setPassword)(e.target.value)} />
        </label>
      </div>
      <MoreOptions>
        <label className="source-field">
          <span>Low-bandwidth stream URL <em>(optional — makes grids smoother)</em></span>
          <input className={`field mono${!sdOk ? ' invalid' : ''}`} placeholder="rtsp://192.168.1.50:554/stream2" spellCheck={false} autoComplete="off" value={sdUrl} disabled={!!busy}
            onChange={e => edit(setSdUrl)(e.target.value)} />
          {!sdOk && <span className="field-error">Stream links start with rtsp://, rtsps:// or http://.</span>}
        </label>
        <label className="source-field">
          <span>Group <em>(optional — e.g. Home, Shop)</em></span>
          <input className="field" placeholder="Home" maxLength={40} spellCheck={false} value={group} disabled={!!busy} onChange={e => setGroup(e.target.value)} />
        </label>
        <Toggle label="Sound" checked={audio} disabled={!!busy} onChange={setAudio}
          description={probe?.ok && probe.hasAudio === false ? 'This camera doesn’t send sound.' : 'Play the camera’s microphone when you unmute it.'} />
      </MoreOptions>
      {busy && <Progress />}
      {probe && <ProbeBanner result={probe} />}
      {error && <ErrorBanner text={error} />}
      <div className="action-row">
        <Button primary disabled={!ready} onClick={() => void add()}>{busy === 'add' ? 'Adding…' : 'Add camera'}</Button>
        <Button disabled={!ready} onClick={() => void test()}>{busy === 'test' ? 'Testing…' : 'Test'}</Button>
      </div>
      <Hint><Icon name="lock" size={13} className="hint-icon" /> Passwords are encrypted on this PC and never leave it.</Hint>
    </div>
  )
}

/* ---------------- Network scan (ONVIF) ---------------- */

const profileLabel = (p: OnvifProfileSummary): string => `${p.width}×${p.height} · ${p.encoding.toUpperCase()}`

function OnvifForm(props: { onConnected: Connected }): React.JSX.Element {
  const app = useApp()
  const [devices, setDevices] = useState<OnvifDiscoveredDevice[] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [picked, setPicked] = useState('')
  const [manual, setManual] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [info, setInfo] = useState<OnvifInspectResult | null>(null)
  const [busy, setBusy] = useState<'' | 'check' | 'add'>('')
  const [error, setError] = useState('')
  const target = (picked || manual).trim()
  const pickedDevice = devices?.find(d => d.xaddr === picked)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; void scan(); return () => { alive.current = false } }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (d: OnvifDiscoveredDevice): void => { setPicked(d.xaddr); setManual(''); setInfo(null); setError(''); setName(n => n.trim() ? n : d.name) }
  const scan = async (): Promise<void> => {
    setScanning(true); setError('')
    try {
      const found = await api.discoverOnvif()
      if (!alive.current) return
      setDevices(found)
      if (found.length === 1 && !manual.trim()) choose(found[0])
    } catch (e) { if (alive.current) { setError(message(e)); setDevices([]) } } finally { if (alive.current) setScanning(false) }
  }
  const typeManual = (v: string): void => { setManual(v); setPicked(''); setInfo(null); setError('') }
  const editCred = (fn: (v: string) => void) => (v: string): void => { fn(v); setInfo(null) }

  const preview = async (): Promise<void> => {
    if (!target || busy) return
    setBusy('check'); setError(''); setInfo(null)
    try {
      const r = await api.inspectOnvif(target, username.trim(), password)
      setInfo(r)
      if (!name.trim() || name === pickedDevice?.name) setName(r.name)
    } catch (e) { setError(message(e)) } finally { setBusy('') }
  }
  const add = async (): Promise<void> => {
    if (!target || busy) return
    setBusy('add'); setError('')
    try {
      const res = await api.addOnvifCamera({ xaddr: info?.xaddr ?? target, name: name.trim() || undefined, username: username.trim() || undefined, password: password || undefined })
      setUsername(''); setPassword('')
      app.setAllCameras(res.cameras)
      void app.refreshSources()
      app.setStatus(`${res.source.label} added to your dashboard.`)
      props.onConnected(res.source.label, camerasFor(res) || 1)
    } catch (e) { setError(message(e)); setBusy('') }
  }

  const hd = info?.profiles.reduce<OnvifProfileSummary | null>((b, p) => (!b || p.width * p.height > b.width * b.height ? p : b), null)
  const sd = info && info.profiles.length > 1 ? info.profiles.reduce<OnvifProfileSummary | null>((b, p) => (!b || p.width * p.height < b.width * b.height ? p : b), null) : null
  const scanTitle = scanning ? 'Looking for cameras…' : !devices ? '' : devices.length ? `Found ${plural(devices.length, 'camera')}` : 'No cameras found automatically'

  return (
    <div className="source-form wide flow-form">
      <div className="onvif-scan-head">
        <div className="scan-status">
          <span className={`scan-pulse${scanning ? ' on' : devices?.length ? ' ok' : ''}`} aria-hidden="true" />
          <span>{scanTitle}</span>
        </div>
        {!scanning && devices && <Button className="small" disabled={!!busy} onClick={() => void scan()}>Scan again</Button>}
      </div>
      {scanning && <Progress />}
      {devices && devices.length > 0 && <div className="onvif-list" role="radiogroup" aria-label="Cameras found">
        {devices.map(d => (
          <button key={d.xaddr} type="button" role="radio" aria-checked={picked === d.xaddr} disabled={!!busy}
            className={`onvif-device${picked === d.xaddr ? ' on' : ''}`} onClick={() => choose(d)}>
            <span className="onvif-radio" aria-hidden="true" />
            <span className="onvif-text">
              <span className="onvif-name">{d.name}</span>
              <span className="onvif-meta"><span className="mono">{d.host}</span>{d.hardware && <> · {d.hardware}</>}</span>
            </span>
          </button>
        ))}
      </div>}
      {devices && devices.length === 0 && !scanning && <div className="onvif-empty">Some cameras need “ONVIF” switched on in their own app first, and some routers hide cameras from scans. You can also type the camera’s IP address below.</div>}
      <label className="onvif-manual">
        <span>{devices?.length ? 'Not listed?' : 'Know its IP?'}</span>
        <input className="field mono" placeholder="Type the camera’s IP, e.g. 192.168.1.50" spellCheck={false} autoComplete="off" value={manual} disabled={!!busy}
          onChange={e => typeManual(e.target.value)} />
      </label>

      {target && <div className="onvif-details" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void add() }}>
        <div className="details-title">Sign in to <b>{pickedDevice?.name || manual.trim()}</b></div>
        <div className="source-field-grid">
          <label className="source-field">
            <span>Username</span>
            <input className="field" placeholder="admin" autoComplete="off" spellCheck={false} value={username} disabled={!!busy} autoFocus onChange={e => editCred(setUsername)(e.target.value)} />
          </label>
          <label className="source-field">
            <span>Password</span>
            <input className="field" type="password" placeholder="Camera password" autoComplete="off" value={password} disabled={!!busy} onChange={e => editCred(setPassword)(e.target.value)} />
          </label>
        </div>
        <label className="source-field">
          <span>Camera name <em>(optional)</em></span>
          <input className="field" placeholder={pickedDevice?.name || 'Front gate'} maxLength={60} spellCheck={false} value={name} disabled={!!busy} onChange={e => setName(e.target.value)} />
        </label>
        {busy && <Progress />}
        {info && <div className="probe-banner ok" role="status">
          <span className="probe-icon" aria-hidden="true"><Icon name="check" size={16} strokeWidth={2} /></span>
          <div className="probe-body">
            <div className="probe-title">{[info.manufacturer, info.model].filter(Boolean).join(' ') || info.name}</div>
            <div className="probe-chips">
              {hd && <span className="probe-chip"><b>HD</b> {profileLabel(hd)}</span>}
              {sd && sd !== hd && <span className="probe-chip"><b>SD</b> {profileLabel(sd)}</span>}
              <span className={`probe-chip${info.hasAudio ? '' : ' dim'}`}><Icon name={info.hasAudio ? 'volume' : 'volumeOff'} size={13} />{info.hasAudio ? 'Audio' : 'No audio'}</span>
            </div>
          </div>
        </div>}
        {error && <ErrorBanner text={error} />}
        <div className="action-row">
          <Button primary disabled={!!busy} onClick={() => void add()}>{busy === 'add' ? 'Connecting…' : 'Connect camera'}</Button>
          <button type="button" className="link-btn" disabled={!!busy} onClick={() => void preview()}>{busy === 'check' ? 'Checking…' : 'Preview profiles'}</button>
        </div>
      </div>}
      {!target && error && <ErrorBanner text={error} />}
      <Hint><Icon name="lock" size={13} className="hint-icon" /> Passwords are encrypted on this PC and never leave it.</Hint>
    </div>
  )
}

/* ---------------- Home hubs (go2rtc / Frigate / Home Assistant) ---------------- */

const HUBS: { id: BridgeKind; label: string; url: string; name: string }[] = [
  { id: 'homeassistant', label: 'Home Assistant', url: 'http://homeassistant.local:8123', name: 'Home Assistant' },
  { id: 'frigate', label: 'Frigate', url: 'http://192.168.1.20:5000', name: 'Frigate' },
  { id: 'go2rtc', label: 'go2rtc', url: 'http://192.168.1.20:1984', name: 'go2rtc' }
]

function HubForm(props: { onConnected: Connected }): React.JSX.Element {
  const app = useApp()
  const [kind, setKind] = useState<BridgeKind>('homeassistant')
  const [baseUrl, setBaseUrl] = useState('')
  const [label, setLabel] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [rtspPort, setRtspPort] = useState('')
  const [preferWebRtc, setPreferWebRtc] = useState(false)
  const [found, setFound] = useState<BridgeInspectResult | null>(null)
  const [busy, setBusy] = useState<'' | 'inspect' | 'add'>('')
  const [error, setError] = useState('')
  const meta = HUBS.find(k => k.id === kind)!
  const ha = kind === 'homeassistant'
  const urlOk = HTTP_RE.test(baseUrl.trim())
  const portText = rtspPort.trim()
  const portOk = !portText || (/^\d{1,5}$/.test(portText) && Number(portText) >= 1 && Number(portText) <= 65535)
  const ready = !busy && urlOk && portOk && (!ha || !!token.trim())
  const edit = (fn: (v: string) => void) => (v: string): void => { fn(v); setFound(null); setError('') }
  const input = (): BridgeAddInput => ({
    kind, baseUrl: baseUrl.trim(), label: label.trim() || undefined,
    ...(ha ? { token: token.trim() } : {
      username: username.trim() || undefined, password: password || undefined,
      rtspPort: portText ? Number(portText) : undefined, preferWebRtc
    })
  })

  const inspect = async (): Promise<void> => {
    if (!ready) return
    setBusy('inspect'); setError(''); setFound(null)
    try { setFound(await api.inspectBridge(input())) } catch (e) { setError(message(e)) } finally { setBusy('') }
  }
  const add = async (): Promise<void> => {
    if (!ready) return
    setBusy('add'); setError('')
    try {
      const res = await api.addBridge(input())
      setPassword(''); setToken('')
      app.setAllCameras(res.cameras)
      void app.refreshSources()
      const added = camerasFor(res)
      app.setStatus(`${res.source.label} connected${added ? ` · ${plural(added, 'camera')} ready` : ''}.`)
      props.onConnected(res.source.label, added)
    } catch (e) { setPassword(''); setToken(''); setError(message(e)); setBusy('') }
  }

  return (
    <div className="source-form wide flow-form" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void (found ? add() : inspect()) }}>
      <div className="bridge-kinds" role="radiogroup" aria-label="Hub type">
        {HUBS.map(k => (
          <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} disabled={!!busy}
            className={`bridge-kind${kind === k.id ? ' on' : ''}`} onClick={() => { setKind(k.id); setFound(null); setError('') }}>{k.label}</button>
        ))}
      </div>
      <label className="source-field">
        <span>Server address</span>
        <input className={`field mono${baseUrl.trim() && !urlOk ? ' invalid' : ''}`} placeholder={meta.url} spellCheck={false} autoComplete="off" autoFocus
          value={baseUrl} disabled={!!busy} onChange={e => edit(setBaseUrl)(e.target.value)} />
        {baseUrl.trim() && !urlOk && <span className="field-error">Enter the full address, like {meta.url}</span>}
      </label>
      {ha && <label className="source-field">
        <span>Access token</span>
        <input className="field mono" type="password" placeholder="Paste your long-lived access token" autoComplete="off" spellCheck={false} value={token} disabled={!!busy}
          onChange={e => edit(setToken)(e.target.value)} />
        <span className="field-hint">In Home Assistant: your Profile → Security → Long-lived access tokens → Create token.</span>
      </label>}
      <MoreOptions label={ha ? 'More options' : 'Sign-in & more options'}>
        {!ha && <>
          <div className="source-field-grid">
            <label className="source-field">
              <span>Username <em>(if needed)</em></span>
              <input className="field" placeholder="admin" autoComplete="off" spellCheck={false} value={username} disabled={!!busy} onChange={e => edit(setUsername)(e.target.value)} />
            </label>
            <label className="source-field">
              <span>Password <em>(if needed)</em></span>
              <input className="field" type="password" placeholder="Password" autoComplete="off" value={password} disabled={!!busy} onChange={e => edit(setPassword)(e.target.value)} />
            </label>
          </div>
          <label className="source-field">
            <span>RTSP port <em>(optional)</em></span>
            <input className={`field mono narrow${portOk ? '' : ' invalid'}`} inputMode="numeric" placeholder="8554" maxLength={5} value={rtspPort} disabled={!!busy}
              onChange={e => edit(setRtspPort)(e.target.value.replace(/[^0-9]/g, ''))} />
          </label>
          <Toggle label="Lowest-latency video (WebRTC)" checked={preferWebRtc} disabled={!!busy} onChange={v => { setPreferWebRtc(v); setFound(null) }}
            description="Leave off to keep smart detection and instant rewind working." />
        </>}
        <label className="source-field">
          <span>Hub name <em>(optional)</em></span>
          <input className="field" placeholder={meta.name} maxLength={40} spellCheck={false} value={label} disabled={!!busy} onChange={e => setLabel(e.target.value)} />
        </label>
      </MoreOptions>
      {busy && <Progress />}
      {found && <div className="probe-banner ok" role="status">
        <span className="probe-icon" aria-hidden="true"><Icon name="check" size={16} strokeWidth={2} /></span>
        <div className="probe-body">
          <div className="probe-title">{found.serverName || meta.label} · {plural(found.cameras.length, 'camera')} found</div>
          {found.cameras.length > 0 && <div className="probe-chips">
            {found.cameras.slice(0, 24).map(c => <span key={c.id} className="probe-chip">{c.name}</span>)}
            {found.cameras.length > 24 && <span className="probe-chip dim">+{found.cameras.length - 24} more</span>}
          </div>}
          {found.cameras.length === 0 && <div className="probe-detail">The hub answered but doesn’t have any cameras yet.</div>}
        </div>
      </div>}
      {error && <ErrorBanner title="Couldn’t reach your hub" text={error} />}
      <div className="action-row">
        <Button primary disabled={!ready} onClick={() => void add()}>{busy === 'add' ? 'Connecting…' : 'Connect cameras'}</Button>
        <Button disabled={!ready} onClick={() => void inspect()}>{busy === 'inspect' ? 'Looking…' : 'Find cameras'}</Button>
      </div>
      <Hint><Icon name="lock" size={13} className="hint-icon" /> Every camera on the hub is added at once and stays in sync. {ha ? 'Your token is' : 'Passwords are'} encrypted on this PC.</Hint>
    </div>
  )
}
