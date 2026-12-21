// Camera sources hub: every connected account/stream, plus adding, renewing and removing sources.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, ConfirmDialog, Hint, Progress, Toggle } from '../../components/ui'
import { useApp } from '../../state'
import type { OnvifDiscoveredDevice, OnvifInspectResult, OnvifProfileSummary, RtspCameraInput, SourceSummary, StreamProbeResult } from '../../../../shared/types'
import { SourceBadge } from '../Cameras'
import { SettingsCard, Subhead } from './kit'

const PROVIDERS: Record<string, { name: string; icon: string }> = {
  vivint: { name: 'Vivint', icon: '🏠' },
  rtsp: { name: 'RTSP / Stream URL', icon: '🔗' },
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
          const cams = s.cameraCount ?? app.allCameras.filter(c => c.sourceId === `${s.providerId}:${s.instanceId}`).length
          return (
            <div key={s.instanceId} className={`source-row ${s.status}${s.enabled ? '' : ' disabled'}`}>
              <span className="source-icon" aria-hidden="true">{p.icon}</span>
              <div className="source-text">
                <div className="source-title">
                  <span className="source-name">{s.label}</span>
                  <SourceBadge status={s.status} />
                  {!s.enabled && <span className="source-badge off">Paused</span>}
                </div>
                <div className="source-sub">{[p.name, cams ? plural(cams, 'camera') : '', expiry].filter(Boolean).join('  ·  ')}</div>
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
      message={`ArgusView will forget this source’s saved sign-in and stream details on this PC, and its cameras will disappear from your dashboard. ${removing.providerId === 'vivint' ? 'Your Vivint account itself isn’t changed' : 'The camera itself isn’t changed'} — you can add it again any time.`}
      onClose={() => setRemoving(null)} onConfirm={() => remove(removing)} />}
  </>
}

type ProviderKind = 'rtsp' | 'onvif' | 'vivint'
const PICKER: { id: ProviderKind; icon: string; title: string; sub: string }[] = [
  { id: 'rtsp', icon: '🔗', title: 'RTSP / Stream URL', sub: 'Any IP camera, NVR or bridge by its stream address.' },
  { id: 'onvif', icon: '🛰️', title: 'ONVIF Auto-Discovery', sub: 'Find compatible cameras on your local network.' },
  { id: 'vivint', icon: '🏠', title: 'Vivint', sub: 'Sign in with your Vivint email and password.' }
]

function AddSource(): React.JSX.Element {
  const [kind, setKind] = useState<ProviderKind | null>(null)
  const active = PICKER.find(p => p.id === kind)
  return (
    <SettingsCard icon="➕" title="Add camera source"
      description={active ? `Adding ${active.title}. Pick another type any time.` : 'Bring more cameras into ArgusView. Each source keeps its own sign-in.'}>
      <div className="provider-picker" role="radiogroup" aria-label="Camera source type">
        {PICKER.map(p => (
          <button key={p.id} type="button" role="radio" aria-checked={kind === p.id} className={`provider-card${kind === p.id ? ' on' : ''}`}
            onClick={() => setKind(k => (k === p.id ? null : p.id))}>
            <span className="source-icon" aria-hidden="true">{p.icon}</span>
            <span className="provider-text">
              <span className="provider-title">{p.title}</span>
              <span className="provider-sub">{p.sub}</span>
            </span>
          </button>
        ))}
      </div>
      {kind === 'rtsp' && <RtspForm key="rtsp" onDone={() => setKind(null)} />}
      {kind === 'onvif' && <OnvifForm key="onvif" onDone={() => setKind(null)} />}
      {kind === 'vivint' && <VivintForm key="vivint" onDone={() => setKind(null)} />}
    </SettingsCard>
  )
}

const URL_RE = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

function ProbeBanner(props: { result: StreamProbeResult }): React.JSX.Element {
  const r = props.result
  return (
    <div className={`probe-banner ${r.ok ? 'ok' : 'fail'}`} role="status">
      <span className="probe-icon" aria-hidden="true">{r.ok ? '✓' : '!'}</span>
      <div className="probe-body">
        <div className="probe-title">{r.ok ? 'Stream reachable' : 'Couldn’t open this stream'}</div>
        {r.ok && <div className="probe-chips">
          {r.codec && <span className="probe-chip">{r.codec.toUpperCase()}</span>}
          {r.resolution && <span className="probe-chip">{r.resolution}</span>}
          {typeof r.hasAudio === 'boolean' && <span className={`probe-chip${r.hasAudio ? '' : ' dim'}`}>{r.hasAudio ? '🔊 Audio' : '🔇 No audio'}</span>}
          {typeof r.latencyMs === 'number' && <span className="probe-chip">{Math.round(r.latencyMs)} ms</span>}
        </div>}
        {r.detail && <div className="probe-detail">{r.detail}</div>}
      </div>
    </div>
  )
}

function RtspForm(props: { onDone: () => void }): React.JSX.Element {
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
  const canTest = !busy && hdOk && sdOk
  const canAdd = canTest && !!name.trim()
  // Any change to what's being probed invalidates the last result.
  const edit = (fn: (v: string) => void) => (v: string): void => { fn(v); setProbe(null); setError('') }
  const input = (): RtspCameraInput => ({
    name: name.trim(), hdUrl: hdUrl.trim(), sdUrl: sdUrl.trim() || undefined,
    username: username.trim() || undefined, password: password || undefined, groupLabel: group.trim() || undefined, audio
  })

  const test = async (): Promise<void> => {
    if (!canTest) return
    setBusy('test'); setError(''); setProbe(null)
    try {
      const r = await api.testRtspStream(input())
      setProbe(r)
      if (r.ok && r.hasAudio === false) setAudio(false)
    } catch (e) { setError(message(e)) } finally { setBusy('') }
  }
  const add = async (): Promise<void> => {
    if (!canAdd) return
    setBusy('add'); setError('')
    try {
      const res = await api.addRtspCamera(input())
      setPassword('')
      app.setAllCameras(res.cameras)
      void app.refreshSources()
      app.setStatus(`${res.source.label} added to your dashboard.`)
      app.toast(`✓ ${name.trim()} added.`)
      props.onDone()
    } catch (e) { setError(message(e)); setBusy('') }
  }

  return (
    <div className="source-form wide" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void add(); if (e.key === 'Escape') { e.stopPropagation(); props.onDone() } }}>
      <div className="source-field-grid">
        <label className="source-field">
          <span>Camera name</span>
          <input className="field" placeholder="Garage" maxLength={60} spellCheck={false} value={name} disabled={!!busy} autoFocus onChange={e => setName(e.target.value)} />
        </label>
        <label className="source-field">
          <span>Site / group <em>(optional)</em></span>
          <input className="field" placeholder="Home, Work, go2rtc…" maxLength={40} spellCheck={false} value={group} disabled={!!busy} onChange={e => setGroup(e.target.value)} />
        </label>
      </div>
      <label className="source-field">
        <span>HD stream URL</span>
        <input className={`field mono${hdUrl.trim() && !hdOk ? ' invalid' : ''}`} placeholder="rtsp://192.168.1.50:554/stream1" spellCheck={false} autoComplete="off" value={hdUrl} disabled={!!busy}
          onChange={e => edit(setHdUrl)(e.target.value)} />
      </label>
      <label className="source-field">
        <span>SD sub-stream URL <em>(optional — used for grids and lower bandwidth)</em></span>
        <input className={`field mono${!sdOk ? ' invalid' : ''}`} placeholder="rtsp://192.168.1.50:554/stream2" spellCheck={false} autoComplete="off" value={sdUrl} disabled={!!busy}
          onChange={e => edit(setSdUrl)(e.target.value)} />
      </label>
      {(!!hdUrl.trim() && !hdOk || !sdOk) && <div className="field-error">Stream URLs need a scheme, like rtsp://, rtsps:// or http://.</div>}
      <div className="source-field-grid">
        <label className="source-field">
          <span>Username <em>(optional)</em></span>
          <input className="field" placeholder="admin" autoComplete="off" spellCheck={false} value={username} disabled={!!busy} onChange={e => edit(setUsername)(e.target.value)} />
        </label>
        <label className="source-field">
          <span>Password <em>(optional)</em></span>
          <input className="field" type="password" placeholder="Password" autoComplete="off" value={password} disabled={!!busy} onChange={e => edit(setPassword)(e.target.value)} />
        </label>
      </div>
      <Toggle label="Audio" checked={audio} disabled={!!busy} onChange={setAudio}
        description={probe?.ok && probe.hasAudio === false ? 'No audio track detected on this stream.' : 'Play the camera’s microphone when unmuted.'} />
      {busy && <Progress />}
      {probe && <ProbeBanner result={probe} />}
      {error && <div className="probe-banner fail" role="alert"><span className="probe-icon" aria-hidden="true">!</span><div className="probe-body"><div className="probe-detail">{error}</div></div></div>}
      <div className="action-row">
        <Button primary disabled={!canAdd} onClick={() => void add()}>{busy === 'add' ? 'Adding…' : 'Add camera'}</Button>
        <Button disabled={!canTest} onClick={() => void test()}>{busy === 'test' ? 'Testing…' : 'Test connection'}</Button>
        <Button disabled={!!busy} onClick={props.onDone}>Cancel</Button>
      </div>
      <Hint>Works with Reolink, UniFi Protect, Amcrest, Hikvision, Tapo, Dahua, go2rtc, Home Assistant, MediaMTX and ring-mqtt stream URLs. Passwords are encrypted on this PC with Windows DPAPI.</Hint>
    </div>
  )
}

const profileLabel = (p: OnvifProfileSummary): string => `${p.width}×${p.height} · ${p.encoding.toUpperCase()}`

function OnvifForm(props: { onDone: () => void }): React.JSX.Element {
  const app = useApp()
  const [devices, setDevices] = useState<OnvifDiscoveredDevice[] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [picked, setPicked] = useState('')
  const [manual, setManual] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [group, setGroup] = useState('')
  const [info, setInfo] = useState<OnvifInspectResult | null>(null)
  const [busy, setBusy] = useState<'' | 'check' | 'add'>('')
  const [error, setError] = useState('')
  const target = (picked || manual).trim()
  const pickedDevice = devices?.find(d => d.xaddr === picked)

  const scan = async (): Promise<void> => {
    setScanning(true); setError('')
    try {
      const found = await api.discoverOnvif()
      setDevices(found)
      if (found.length === 1 && !manual.trim()) choose(found[0])
    } catch (e) { setError(message(e)); setDevices([]) } finally { setScanning(false) }
  }
  const choose = (d: OnvifDiscoveredDevice): void => { setPicked(d.xaddr); setManual(''); setInfo(null); setError(''); if (!name.trim()) setName(d.name) }
  const typeManual = (v: string): void => { setManual(v); setPicked(''); setInfo(null); setError('') }
  const editCred = (fn: (v: string) => void) => (v: string): void => { fn(v); setInfo(null) }

  const check = async (): Promise<void> => {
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
      const res = await api.addOnvifCamera({ xaddr: info?.xaddr ?? target, name: name.trim() || undefined, username: username.trim() || undefined, password: password || undefined, groupLabel: group.trim() || undefined })
      setUsername(''); setPassword('')
      app.setAllCameras(res.cameras)
      void app.refreshSources()
      app.setStatus(`${res.source.label} added to your dashboard.`)
      app.toast(`✓ ${name.trim() || info?.name || 'ONVIF camera'} added.`)
      props.onDone()
    } catch (e) { setError(message(e)); setBusy('') }
  }

  const hd = info?.profiles.reduce<OnvifProfileSummary | null>((b, p) => (!b || p.width * p.height > b.width * b.height ? p : b), null)
  const sd = info && info.profiles.length > 1 ? info.profiles.reduce<OnvifProfileSummary | null>((b, p) => (!b || p.width * p.height < b.width * b.height ? p : b), null) : null

  return (
    <div className="source-form wide" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); props.onDone() } }}>
      <div className="onvif-scan-head">
        <div className="onvif-scan-text">
          <Subhead>{scanning ? 'Scanning your network…' : devices === null ? 'Find cameras on this network' : devices.length ? `Found ${plural(devices.length, 'camera')}` : 'No cameras answered'}</Subhead>
          {devices === null && !scanning && <div className="setting-sub">Takes a few seconds. Your PC and cameras need to be on the same network.</div>}
        </div>
        <Button className="small" primary={devices === null} disabled={scanning || !!busy} onClick={() => void scan()}>{scanning ? 'Scanning…' : devices === null ? 'Scan local network' : 'Scan again'}</Button>
      </div>
      {scanning && <Progress />}
      {devices && devices.length > 0 && <div className="onvif-list" role="radiogroup" aria-label="Discovered cameras">
        {devices.map(d => (
          <button key={d.xaddr} type="button" role="radio" aria-checked={picked === d.xaddr} disabled={!!busy}
            className={`onvif-device${picked === d.xaddr ? ' on' : ''}`} onClick={() => choose(d)}>
            <span className="onvif-radio" aria-hidden="true" />
            <span className="onvif-text">
              <span className="onvif-name">{d.name}</span>
              <span className="onvif-meta"><span className="mono">{d.host}:{d.port}</span>{d.hardware && <> · {d.hardware}</>}</span>
            </span>
          </button>
        ))}
      </div>}
      {devices && devices.length === 0 && !scanning && <div className="onvif-empty">No ONVIF cameras replied. Some routers and Wi-Fi networks block discovery — enter the camera’s IP address below instead.</div>}
      <label className="source-field">
        <span>Or enter camera IP / ONVIF URL manually</span>
        <input className="field mono" placeholder="192.168.1.50 or http://192.168.1.50/onvif/device_service" spellCheck={false} autoComplete="off" value={manual} disabled={!!busy}
          onChange={e => typeManual(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void check() }} />
      </label>

      {target && <div className="onvif-details" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void (info ? add() : check()) }}>
        <div className="source-field-grid">
          <label className="source-field">
            <span>Username</span>
            <input className="field" placeholder="admin" autoComplete="off" spellCheck={false} value={username} disabled={!!busy} onChange={e => editCred(setUsername)(e.target.value)} />
          </label>
          <label className="source-field">
            <span>Password</span>
            <input className="field" type="password" placeholder="Password" autoComplete="off" value={password} disabled={!!busy} onChange={e => editCred(setPassword)(e.target.value)} />
          </label>
          <label className="source-field">
            <span>Camera name <em>(optional)</em></span>
            <input className="field" placeholder={pickedDevice?.name || 'Front Gate'} maxLength={60} spellCheck={false} value={name} disabled={!!busy} onChange={e => setName(e.target.value)} />
          </label>
          <label className="source-field">
            <span>Site / group <em>(optional)</em></span>
            <input className="field" placeholder="Local ONVIF" maxLength={40} spellCheck={false} value={group} disabled={!!busy} onChange={e => setGroup(e.target.value)} />
          </label>
        </div>
        {busy && <Progress />}
        {info && <div className="probe-banner ok" role="status">
          <span className="probe-icon" aria-hidden="true">✓</span>
          <div className="probe-body">
            <div className="probe-title">{[info.manufacturer, info.model].filter(Boolean).join(' ') || info.name}</div>
            <div className="probe-chips">
              {hd && <span className="probe-chip"><b>HD</b> {profileLabel(hd)}</span>}
              {sd && sd !== hd && <span className="probe-chip"><b>SD</b> {profileLabel(sd)}</span>}
              <span className={`probe-chip${info.hasAudio ? '' : ' dim'}`}>{info.hasAudio ? '🔊 Audio' : '🔇 No audio'}</span>
            </div>
            <div className="probe-detail">{plural(info.profiles.length, 'stream profile')} found{info.profiles.length ? `: ${info.profiles.map(p => p.name).join(', ')}` : ''}.</div>
          </div>
        </div>}
        {error && <div className="probe-banner fail" role="alert"><span className="probe-icon" aria-hidden="true">!</span><div className="probe-body"><div className="probe-detail">{error}</div></div></div>}
        <div className="action-row">
          <Button primary disabled={!!busy} onClick={() => void add()}>{busy === 'add' ? 'Adding…' : 'Add camera'}</Button>
          <Button disabled={!!busy} onClick={() => void check()}>{busy === 'check' ? 'Checking…' : 'Check camera'}</Button>
          <Button disabled={!!busy} onClick={props.onDone}>Cancel</Button>
        </div>
      </div>}
      {!target && error && <div className="probe-banner fail" role="alert"><span className="probe-icon" aria-hidden="true">!</span><div className="probe-body"><div className="probe-detail">{error}</div></div></div>}
      <Hint>ONVIF works with most Reolink, Amcrest, Hikvision, Dahua, Axis and Tapo cameras. Turn on ONVIF in the camera’s own app first. Passwords are encrypted on this PC with Windows DPAPI.</Hint>
    </div>
  )
}

function VivintForm(props: { onDone: () => void }): React.JSX.Element {
  const app = useApp()
  const [step, setStep] = useState<'login' | 'mfa'>('login')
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

  // Unmounting while on the MFA step cancels the pending login (see effect above).
  const cancel = (): void => props.onDone()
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
      app.setStatus(`${result.source.label} connected${added ? ` · ${added} camera${added === 1 ? '' : 's'} available` : ''}.`)
      app.toast(`✓ ${result.source.label} connected.`)
      stepRef.current = 'login' // signed in — nothing left to cancel on unmount
      props.onDone()
    } catch (e) {
      setPassword(''); setCode(''); setBusy(false)
      setStatus(message(e))
      if (step === 'mfa') setStep('login')
    }
  }

  return (
      <div className="source-form" onKeyDown={e => { if (e.key === 'Enter') void submit(); if (e.key === 'Escape') { e.stopPropagation(); cancel() } }}>
        <div className="source-steps" aria-hidden="true">
          <span className={step === 'login' ? 'on' : 'done'}>1 · Sign in</span>
          <span className={step === 'mfa' ? 'on' : ''}>2 · Verify</span>
        </div>
        <div className="status" role="status">{status || (step === 'mfa' ? 'Vivint sent a verification code to your phone or email.' : 'Add more than one Vivint account if you have several homes.')}</div>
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
  )
}
