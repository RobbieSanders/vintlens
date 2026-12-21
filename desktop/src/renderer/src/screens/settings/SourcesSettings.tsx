// Camera sources hub: every connected account/stream, plus adding, renewing and removing sources.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, ConfirmDialog, Hint, Progress, Toggle } from '../../components/ui'
import { useApp } from '../../state'
import type { BridgeAddInput, BridgeInspectResult, BridgeKind, InstalledPluginInfo, OnvifDiscoveredDevice, OnvifInspectResult, OnvifProfileSummary, PluginCapability, PluginSetupField, RtspCameraInput, SourceAuthResult, SourceSummary, StreamProbeResult } from '../../../../shared/types'
import { SourceBadge } from '../Cameras'
import { SettingsCard, Subhead } from './kit'

const PROVIDERS: Record<string, { name: string; icon: string }> = {
  vivint: { name: 'Vivint', icon: '🏠' },
  rtsp: { name: 'RTSP / Stream URL', icon: '🔗' },
  onvif: { name: 'ONVIF', icon: '🛰️' },
  bridge: { name: 'Stream Bridge', icon: '🔀' }
}
const PLUGIN_ICON = '🧩'
const provider = (id: string, plugins: InstalledPluginInfo[] = []): { name: string; icon: string } => {
  if (PROVIDERS[id]) return PROVIDERS[id]
  const plugin = plugins.find(p => p.id === id)
  return plugin ? { name: plugin.name, icon: PLUGIN_ICON } : { name: id, icon: '📡' }
}

/** Installed connector plugins, kept live via the `plugins:updated` push event. */
function usePlugins(): [InstalledPluginInfo[], (list: InstalledPluginInfo[]) => void, boolean] {
  const [plugins, setPlugins] = useState<InstalledPluginInfo[]>([])
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let alive = true
    api.plugins().then(list => { if (alive) setPlugins(list) }, () => {}).finally(() => { if (alive) setLoaded(true) })
    const off = api.on('plugins:updated', payload => { if (Array.isArray(payload)) setPlugins(payload as InstalledPluginInfo[]) })
    return () => { alive = false; off() }
  }, [])
  return [plugins, setPlugins, loaded]
}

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
  const [plugins, setPlugins, pluginsLoaded] = usePlugins()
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
          const p = provider(s.providerId, plugins)
          const expiry = expiryText(s)
          const cams = s.cameraCount ?? app.allCameras.filter(c => c.sourceId === s.instanceId || c.sourceId === `${s.providerId}:${s.instanceId}`).length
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

    <AddSource plugins={plugins} />

    <PluginsCard plugins={plugins} loaded={pluginsLoaded} onPlugins={setPlugins} />

    {removing && <ConfirmDialog title={`Remove ${removing.label}?`} confirm="Remove source"
      message={`ArgusView will forget this source’s saved sign-in and stream details on this PC, and its cameras will disappear from your dashboard. ${removing.providerId === 'rtsp' || removing.providerId === 'onvif' || removing.providerId === 'bridge' ? 'The camera itself isn’t changed' : `Your ${provider(removing.providerId, plugins).name} account itself isn’t changed`} — you can add it again any time.`}
      onClose={() => setRemoving(null)} onConfirm={() => remove(removing)} />}
  </>
}

type BuiltInKind = 'rtsp' | 'onvif' | 'bridge' | 'vivint'
const PICKER: { id: BuiltInKind; icon: string; title: string; sub: string }[] = [
  { id: 'rtsp', icon: '🔗', title: 'RTSP / Stream URL', sub: 'Any IP camera, NVR or bridge by its stream address.' },
  { id: 'onvif', icon: '🛰️', title: 'ONVIF Auto-Discovery', sub: 'Find compatible cameras on your local network.' },
  { id: 'bridge', icon: '🔀', title: 'Stream Bridge', sub: 'Import every camera from go2rtc, Frigate or Home Assistant.' },
  { id: 'vivint', icon: '🏠', title: 'Vivint', sub: 'Sign in with your Vivint email and password.' }
]
const pluginKind = (id: string): string => `plugin:${id}`
const BUILT_IN_IDS = new Set<string>(PICKER.map(p => p.id))

function AddSource(props: { plugins: InstalledPluginInfo[] }): React.JSX.Element {
  const [kind, setKind] = useState<string | null>(null)
  // Built-in ids already have a card; a plugin sharing one (e.g. `vivint`) just badges it instead of duplicating.
  const external = props.plugins.filter(p => p.status === 'running' && !BUILT_IN_IDS.has(p.id))
  const pluginBacked = new Set(props.plugins.filter(p => BUILT_IN_IDS.has(p.id)).map(p => p.id))
  const cards = [
    ...PICKER.map(p => ({ key: p.id as string, icon: p.icon, title: p.title, sub: p.sub, badge: pluginBacked.has(p.id) })),
    ...external.map(p => ({ key: pluginKind(p.id), icon: PLUGIN_ICON, title: p.name, sub: p.description || `Connector plugin · v${p.version}`, badge: true }))
  ]
  const active = cards.find(c => c.key === kind)
  const activePlugin = external.find(p => pluginKind(p.id) === kind)
  const done = (): void => setKind(null)
  return (
    <SettingsCard icon="➕" title="Add camera source"
      description={active ? `Adding ${active.title}. Pick another type any time.` : 'Bring more cameras into ArgusView. Each source keeps its own sign-in.'}>
      <div className="provider-picker" role="radiogroup" aria-label="Camera source type">
        {cards.map(c => (
          <button key={c.key} type="button" role="radio" aria-checked={kind === c.key} className={`provider-card${kind === c.key ? ' on' : ''}`}
            onClick={() => setKind(k => (k === c.key ? null : c.key))}>
            <span className="source-icon" aria-hidden="true">{c.icon}</span>
            <span className="provider-text">
              <span className="provider-title">{c.title}{c.badge && <span className="provider-badge">Plugin</span>}</span>
              <span className="provider-sub">{c.sub}</span>
            </span>
          </button>
        ))}
      </div>
      {kind === 'rtsp' && <RtspForm key="rtsp" onDone={done} />}
      {kind === 'onvif' && <OnvifForm key="onvif" onDone={done} />}
      {kind === 'bridge' && <BridgeForm key="bridge" onDone={done} />}
      {kind === 'vivint' && <VivintForm key="vivint" onDone={done} />}
      {activePlugin && <PluginForm key={activePlugin.id} plugin={activePlugin} onDone={done} />}
    </SettingsCard>
  )
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const fieldInvalid = (f: PluginSetupField, raw: string): string => {
  const v = raw.trim()
  if (!v) return f.required ? 'required' : ''
  if (f.type === 'email' && !EMAIL_RE.test(v)) return 'Enter a valid email address.'
  if (f.type === 'url' && !URL_RE.test(v)) return 'Enter a full address, like https://… or rtsp://…'
  if (f.type === 'number' && !Number.isFinite(Number(v))) return 'Enter a number.'
  return ''
}
const isSecret = (f: PluginSetupField): boolean => f.type === 'password' || !!f.secret

/** Native sign-in form generated from a connector plugin's declarative `setupSchema`, with the shared 2-step verify flow. */
function PluginForm(props: { plugin: InstalledPluginInfo; onDone: () => void }): React.JSX.Element {
  const app = useApp()
  const { plugin } = props
  const fields = plugin.setupSchema
  const hasLabelField = fields.some(f => f.name === 'label')
  const [values, setValues] = useState<Record<string, string>>({})
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [label, setLabel] = useState('')
  const [step, setStep] = useState<'login' | 'mfa'>('login')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [failed, setFailed] = useState(false)
  const stepRef = useRef(step)
  stepRef.current = step
  useEffect(() => () => { if (stepRef.current === 'mfa') void api.cancelSourceAuth() }, [])

  const val = (name: string): string => values[name] ?? ''
  const problems = fields.map(f => fieldInvalid(f, val(f.name)))
  const canSubmit = !busy && (step === 'login' ? problems.every(p => !p) : /^[0-9]{4,10}$/.test(code.trim()))
  const clearSecrets = (): void => setValues(v => Object.fromEntries(Object.entries(v).filter(([k]) => !fields.some(f => f.name === k && isSecret(f)))))

  const submit = async (): Promise<void> => {
    if (!canSubmit) { if (step === 'login') setTouched(Object.fromEntries(fields.map(f => [f.name, true]))); return }
    setBusy(true); setFailed(false); setStatus(`Connecting to ${plugin.name}…`)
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
      if (result.status === 'mfa_required') { setBusy(false); setStep('mfa'); setStatus(result.prompt || `Enter the verification code ${plugin.name} just sent you.`); return }
      app.setAllCameras(result.cameras)
      void app.refreshSources()
      const added = result.cameras.filter(c => c.sourceId === result.source.instanceId || c.sourceId === `${result.source.providerId}:${result.source.instanceId}`).length
      app.setStatus(`${result.source.label} connected${added ? ` · ${plural(added, 'camera')} available` : ''}.`)
      app.toast(`✓ ${result.source.label} connected.`)
      stepRef.current = 'login'
      props.onDone()
    } catch (e) {
      clearSecrets(); setCode(''); setBusy(false); setFailed(true)
      setStatus(message(e))
      if (step === 'mfa') setStep('login')
    }
  }

  return (
    <div className="source-form" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void submit(); if (e.key === 'Escape') { e.stopPropagation(); props.onDone() } }}>
      <div className="source-steps" aria-hidden="true">
        <span className={step === 'login' ? 'on' : 'done'}>1 · Sign in</span>
        <span className={step === 'mfa' ? 'on' : ''}>2 · Verify</span>
      </div>
      <div className={`status${failed ? ' error' : ''}`} role={failed ? 'alert' : 'status'}>
        {status || (step === 'mfa' ? `${plugin.name} sent a verification code to your phone or email.` : `Connect your ${plugin.name} account. You can add more than one.`)}
      </div>
      {busy && <Progress />}
      {step === 'login' ? <>
        {!hasLabelField && <label className="source-field">
          <span>Source name <em>(optional)</em></span>
          <input className="field" placeholder={plugin.name} maxLength={40} spellCheck={false} value={label} disabled={busy} autoFocus onChange={e => setLabel(e.target.value)} />
        </label>}
        {fields.map((f, i) => {
          const problem = problems[i]
          const show = !!touched[f.name] && !!problem
          return (
            <label key={f.name} className="source-field">
              <span>{f.label}{!f.required && <em> (optional)</em>}</span>
              <input className={`field${f.type === 'url' ? ' mono' : ''}${show ? ' invalid' : ''}`}
                type={isSecret(f) ? 'password' : f.type === 'number' ? 'text' : f.type}
                inputMode={f.type === 'number' ? 'decimal' : f.type === 'email' ? 'email' : f.type === 'url' ? 'url' : undefined}
                placeholder={f.placeholder} required={f.required} aria-invalid={show || undefined}
                autoComplete="off" spellCheck={false} value={val(f.name)} disabled={busy} autoFocus={hasLabelField && i === 0}
                onChange={e => { const v = e.target.value; setValues(prev => ({ ...prev, [f.name]: v })) }}
                onBlur={() => setTouched(t => ({ ...t, [f.name]: true }))} />
              {show && <span className="field-error">{problem === 'required' ? `${f.label} is required.` : problem}</span>}
            </label>
          )
        })}
      </> : (
        <label className="source-field">
          <span>Verification code</span>
          <input className="field code" inputMode="numeric" placeholder="123456" maxLength={10} value={code} disabled={busy} autoFocus autoComplete="one-time-code"
            onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))} />
        </label>
      )}
      <div className="action-row">
        <Button primary disabled={busy || (step === 'mfa' && !canSubmit)} onClick={() => void submit()}>{busy ? 'Connecting…' : step === 'mfa' ? 'Verify & connect' : `Connect ${plugin.name}  ›`}</Button>
        <Button disabled={busy && step === 'login'} onClick={props.onDone}>Cancel</Button>
      </div>
      <Hint>{plugin.name} runs as an isolated connector plugin{plugin.author ? ` by ${plugin.author}` : ''}. Sign-in details are handed to it once and encrypted on this PC with Windows DPAPI.</Hint>
    </div>
  )
}

const CAPABILITY_LABEL: Record<PluginCapability, string> = {
  rtsp: 'RTSP', hls: 'HLS', webrtc: 'WebRTC', mjpeg: 'MJPEG', history: 'Cloud history', pushEvents: 'Push alerts'
}
const PLUGIN_STATUS: Record<InstalledPluginInfo['status'], { text: string; badge: string }> = {
  running: { text: 'Running', badge: 'connected' },
  stopped: { text: 'Stopped', badge: 'off' },
  crashed: { text: 'Crashed', badge: 'error' }
}
const HTTPS_RE = /^https:\/\/[^\s/]+\/\S*$/i

function PluginsCard(props: { plugins: InstalledPluginInfo[]; loaded: boolean; onPlugins: (list: InstalledPluginInfo[]) => void }): React.JSX.Element {
  const app = useApp()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<'' | 'zip' | 'folder' | 'url'>('')
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<InstalledPluginInfo | null>(null)
  const [removingId, setRemovingId] = useState('')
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
      app.setStatus(`${p.name} v${p.version} installed${p.status === 'running' ? ' — it’s now available under Add camera source' : ''}.`)
      app.toast(`✓ ${p.name} installed.`)
    } catch (e) { setError(message(e)) } finally { setBusy('') }
  }
  const uninstall = (p: InstalledPluginInfo): void => {
    setRemoving(null); setRemovingId(p.id); setError('')
    api.uninstallPlugin(p.id).then(r => {
      props.onPlugins(r.plugins); app.setSources(r.sources); app.setAllCameras(r.cameras)
      app.setStatus(`${p.name} uninstalled.`)
      app.toast(`${p.name} uninstalled.`)
    }, e => setError(message(e))).finally(() => setRemovingId(''))
  }

  const count = props.plugins.length
  return (
    <SettingsCard icon={PLUGIN_ICON} title="Connector plugins"
      description={count ? `${plural(count, 'plugin')} installed · ${props.plugins.filter(p => p.status === 'running').length} running` : 'Add support for more camera brands with community connectors.'}>
      {props.loaded && count === 0 && <div className="onvif-empty">
        No external plugins installed. Built-in RTSP, ONVIF, Stream Bridge, and Vivint are ready above — install additional brand connectors via .zip, folder, or HTTPS release URL.
      </div>}
      {count > 0 && <div className="source-list">
        {props.plugins.map(p => {
          const st = PLUGIN_STATUS[p.status]
          const removingThis = removingId === p.id
          return (
            <div key={p.id} className={`source-row plugin-row ${p.status}`}>
              <span className="source-icon" aria-hidden="true">{PLUGIN_ICON}</span>
              <div className="source-text">
                <div className="source-title">
                  <span className="source-name">{p.name}</span>
                  <span className="plugin-version">v{p.version}</span>
                  <span className={`source-badge ${st.badge}`}><span className="source-dot" aria-hidden="true" />{st.text}</span>
                </div>
                <div className="source-sub">{[p.author ? `by ${p.author}` : '', p.id].filter(Boolean).join('  ·  ')}</div>
                {p.description && <div className="plugin-desc">{p.description}</div>}
                {p.capabilities.length > 0 && <div className="plugin-caps" aria-label="Capabilities">
                  {p.capabilities.map(c => <span key={c} className="plugin-cap">{CAPABILITY_LABEL[c] ?? c}</span>)}
                </div>}
                {p.status === 'crashed' && <div className="source-detail">{p.error || 'The plugin process stopped unexpectedly.'}</div>}
                {p.status === 'stopped' && p.error && <div className="source-detail muted">{p.error}</div>}
              </div>
              <div className="source-actions">
                <Button className="small danger" disabled={removingThis || !!busy} onClick={() => setRemoving(p)}>{removingThis ? 'Removing…' : 'Uninstall'}</Button>
              </div>
            </div>
          )
        })}
      </div>}

      <div className="plugin-install">
        <Subhead>Install a plugin</Subhead>
        <div className="plugin-install-bar">
          <input className={`field mono${url.trim() && !urlOk ? ' invalid' : ''}`} placeholder="https://github.com/.../releases/download/.../plugin.zip"
            aria-label="Plugin release URL" spellCheck={false} autoComplete="off" value={url} disabled={!!busy}
            onChange={e => { setUrl(e.target.value); setError('') }} onKeyDown={e => { if (e.key === 'Enter') void install('url') }} />
          <Button primary disabled={!urlOk || !!busy} onClick={() => void install('url')}>{busy === 'url' ? 'Installing…' : 'Install'}</Button>
        </div>
        {url.trim() && !urlOk && <div className="field-error">Use a secure https:// link to a plugin .zip release.</div>}
        <div className="action-row">
          <Button className="small" disabled={!!busy} onClick={() => void install('zip')}>{busy === 'zip' ? 'Importing…' : '📦  Import .zip'}</Button>
          <Button className="small" disabled={!!busy} onClick={() => void install('folder')}>{busy === 'folder' ? 'Importing…' : '📁  Import folder'}</Button>
        </div>
        {busy && <Progress />}
        {error && <div className="probe-banner fail" role="alert"><span className="probe-icon" aria-hidden="true">!</span><div className="probe-body"><div className="probe-title">Plugin action failed</div><div className="probe-detail">{error}</div></div></div>}
        <Hint>🔒 Plugins run in isolated background processes, render no UI of their own, and never store passwords on disk — ArgusView encrypts all source credentials with Windows DPAPI.</Hint>
      </div>

      {removing && <ConfirmDialog title={`Uninstall ${removing.name}?`} confirm="Uninstall plugin"
        message={`ArgusView will stop ${removing.name}, delete its files and remove every source it connected — along with their saved sign-ins and cameras on this PC. You can reinstall it any time.`}
        onClose={() => setRemoving(null)} onConfirm={() => uninstall(removing)} />}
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

const BRIDGE_KINDS: { id: BridgeKind; label: string; url: string; name: string }[] = [
  { id: 'go2rtc', label: 'go2rtc', url: 'http://192.168.1.20:1984', name: 'Home go2rtc' },
  { id: 'frigate', label: 'Frigate NVR', url: 'http://192.168.1.20:5000', name: 'Frigate NVR' },
  { id: 'homeassistant', label: 'Home Assistant', url: 'http://homeassistant.local:8123', name: 'Home Assistant' }
]
const HTTP_RE = /^https?:\/\/[^\s/]+\S*$/i

function BridgeForm(props: { onDone: () => void }): React.JSX.Element {
  const app = useApp()
  const [kind, setKind] = useState<BridgeKind>('go2rtc')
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
  const meta = BRIDGE_KINDS.find(k => k.id === kind)!
  const ha = kind === 'homeassistant'
  const urlOk = HTTP_RE.test(baseUrl.trim())
  const portText = rtspPort.trim()
  const portOk = !portText || (/^\d{1,5}$/.test(portText) && Number(portText) >= 1 && Number(portText) <= 65535)
  const ready = !busy && urlOk && portOk && (!ha || !!token.trim())
  // Any change to the connection details invalidates the last discovery result.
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
      const added = res.cameras.filter(c => c.sourceId === res.source.instanceId || c.sourceId === `${res.source.providerId}:${res.source.instanceId}`).length
      app.setStatus(`${res.source.label} connected${added ? ` · ${plural(added, 'camera')} available` : ''}.`)
      app.toast(`✓ ${res.source.label} connected.`)
      props.onDone()
    } catch (e) { setPassword(''); setToken(''); setError(message(e)); setBusy('') }
  }

  return (
    <div className="source-form wide" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void (found ? add() : inspect()); if (e.key === 'Escape') { e.stopPropagation(); props.onDone() } }}>
      <div className="bridge-kinds" role="radiogroup" aria-label="Bridge type">
        {BRIDGE_KINDS.map(k => (
          <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} disabled={!!busy}
            className={`bridge-kind${kind === k.id ? ' on' : ''}`} onClick={() => { setKind(k.id); setFound(null); setError('') }}>{k.label}</button>
        ))}
      </div>
      <div className="source-field-grid">
        <label className="source-field">
          <span>Server URL</span>
          <input className={`field mono${baseUrl.trim() && !urlOk ? ' invalid' : ''}`} placeholder={meta.url} spellCheck={false} autoComplete="off" autoFocus
            value={baseUrl} disabled={!!busy} onChange={e => edit(setBaseUrl)(e.target.value)} />
        </label>
        <label className="source-field">
          <span>Source name <em>(optional)</em></span>
          <input className="field" placeholder={meta.name} maxLength={40} spellCheck={false} value={label} disabled={!!busy} onChange={e => setLabel(e.target.value)} />
        </label>
      </div>
      {baseUrl.trim() && !urlOk && <div className="field-error">Enter the full server address, like {meta.url}.</div>}
      {ha ? (
        <label className="source-field">
          <span>Long-Lived Access Token</span>
          <input className="field mono" type="password" placeholder="eyJhbGciOi…" autoComplete="off" spellCheck={false} value={token} disabled={!!busy}
            onChange={e => edit(setToken)(e.target.value)} />
          <span className="field-hint">Create one in Home Assistant under your Profile → Security → Long-lived access tokens.</span>
        </label>
      ) : <>
        <div className="source-field-grid three">
          <label className="source-field">
            <span>Username <em>(optional)</em></span>
            <input className="field" placeholder="admin" autoComplete="off" spellCheck={false} value={username} disabled={!!busy} onChange={e => edit(setUsername)(e.target.value)} />
          </label>
          <label className="source-field">
            <span>Password <em>(optional)</em></span>
            <input className="field" type="password" placeholder="Password" autoComplete="off" value={password} disabled={!!busy} onChange={e => edit(setPassword)(e.target.value)} />
          </label>
          <label className="source-field">
            <span>RTSP port <em>(optional)</em></span>
            <input className={`field mono${portOk ? '' : ' invalid'}`} inputMode="numeric" placeholder="8554" maxLength={5} value={rtspPort} disabled={!!busy}
              onChange={e => edit(setRtspPort)(e.target.value.replace(/[^0-9]/g, ''))} />
          </label>
        </div>
        <Toggle label="Prefer WebRTC (ultra-low latency)" checked={preferWebRtc} disabled={!!busy} onChange={v => { setPreferWebRtc(v); setFound(null) }}
          description="Leave off to use RTSP, which keeps 24/7 Local AI detection and instant rewind working." />
      </>}
      {busy && <Progress />}
      {found && <div className="probe-banner ok" role="status">
        <span className="probe-icon" aria-hidden="true">✓</span>
        <div className="probe-body">
          <div className="probe-title">{found.serverName || meta.label} · {plural(found.cameras.length, 'camera')} found</div>
          {found.cameras.length > 0 && <div className="probe-chips">
            {found.cameras.slice(0, 24).map(c => <span key={c.id} className="probe-chip">{c.name}</span>)}
            {found.cameras.length > 24 && <span className="probe-chip dim">+{found.cameras.length - 24} more</span>}
          </div>}
          {found.cameras.length === 0 && <div className="probe-detail">The server answered but reported no cameras yet.</div>}
        </div>
      </div>}
      {error && <div className="probe-banner fail" role="alert"><span className="probe-icon" aria-hidden="true">!</span><div className="probe-body"><div className="probe-title">Couldn’t reach this bridge</div><div className="probe-detail">{error}</div></div></div>}
      <div className="action-row">
        <Button primary disabled={!ready} onClick={() => void add()}>{busy === 'add' ? 'Connecting…' : 'Connect bridge'}</Button>
        <Button disabled={!ready} onClick={() => void inspect()}>{busy === 'inspect' ? 'Discovering…' : 'Discover cameras'}</Button>
        <Button disabled={!!busy} onClick={props.onDone}>Cancel</Button>
      </div>
      <Hint>Every camera on the bridge is added in one step and stays in sync. {ha ? 'The access token' : 'Passwords'} are encrypted on this PC with Windows DPAPI and never leave it.</Hint>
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
