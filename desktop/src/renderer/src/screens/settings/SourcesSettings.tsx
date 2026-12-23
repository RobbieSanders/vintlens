// Camera sources: a calm list of what's connected, with a guided Add Camera flow one click away.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, ConfirmDialog, Dialog, Hint, Progress, Toggle } from '../../components/ui'
import { Icon, type IconName } from '../../components/Icon'
import { useApp } from '../../state'
import type { BridgeInspectResult, CameraView, CommunityPluginEntry, EditableBridgeInfo, EditableCameraInfo, InstalledPluginInfo, SourceSummary, StreamProbeResult } from '../../../../shared/types'
import { SourceBadge, canRenew } from '../Cameras'
import { AddCameraFlow, BrandMark, ErrorBanner, HTTP_RE, HUBS, ProbeBanner, isNewerSemver, plural, startForPlugin, type FlowStart } from './AddCameraFlow'
import { MoreOptions, SettingsCard } from './kit'

// Kept for existing importers (Renew screen).
export { fieldInvalid, isSecret } from './AddCameraFlow'

const BUILT_IN: Record<string, { name: string; icon: IconName }> = {
  rtsp: { name: 'Stream URL', icon: 'link' },
  onvif: { name: 'Network camera', icon: 'search' },
  bridge: { name: 'Home hub', icon: 'home' }
}

/** Installed plugins, kept live via the `plugins:updated` push event. */
function usePlugins(initial?: InstalledPluginInfo[]): [InstalledPluginInfo[], (list: InstalledPluginInfo[]) => void] {
  const [plugins, setPlugins] = useState<InstalledPluginInfo[]>(initial ?? [])
  useEffect(() => {
    let alive = true
    api.plugins().then(list => { if (alive) setPlugins(list) }, () => {})
    const off = api.on('plugins:updated', payload => { if (Array.isArray(payload)) setPlugins(payload as InstalledPluginInfo[]) })
    return () => { alive = false; off() }
  }, [])
  return [plugins, setPlugins]
}

/** Sign-in lifetime as a compact metadata chip: clearly labeled as sign-in renewal, loud when due soon. */
const expiryChip = (s: SourceSummary): { text: string; tone: 'danger' | 'warn' | 'calm'; title: string } | null => {
  const by = s.expiresAt ? new Date(s.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''
  if (s.status === 'expired') return { text: 'Sign-in expired', tone: 'danger', title: 'Renew to see these cameras again' }
  if (typeof s.daysRemaining === 'number') {
    const d = s.daysRemaining
    const due = s.status === 'expiring' || d <= 7
    const text = d <= 0 ? 'Sign-in expires today'
      : due ? `Sign-in expires in ${plural(d, 'day')}`
      : by ? `Sign-in valid until ${by}` : `Sign-in valid for ${plural(d, 'day')}`
    return { text, tone: due ? 'warn' : 'calm', title: `Sign-in renews${by ? ` by ${by}` : ''} (${plural(Math.max(0, d), 'day')} remaining)` }
  }
  if (by) return { text: `Sign-in valid until ${by}`, tone: s.status === 'expiring' ? 'warn' : 'calm', title: 'Time-limited sign-in' }
  return null
}

/** `focused` renders only the centered Add Camera wizard (first-run layout, no source list or plugin manager). */
export function SourcesSettings(props: { focused?: boolean } = {}): React.JSX.Element {
  const app = useApp()
  const request = app.sourcesStart
  const [plugins, setPlugins] = usePlugins(request?.plugins)
  const [removing, setRemoving] = useState<SourceSummary | null>(null)
  const [removingCam, setRemovingCam] = useState<{ source: SourceSummary; camera: CameraView } | null>(null)
  const [editingCam, setEditingCam] = useState<EditableCameraInfo | null>(null)
  const [editingBridge, setEditingBridge] = useState<EditableBridgeInfo | null>(null)
  const [busyId, setBusyId] = useState('')
  const [loadingId, setLoadingId] = useState('')
  // The flow stays mounted (same key) when it was auto-shown for a first camera and then succeeds.
  const [flow, setFlow] = useState<{ open: boolean; start: FlowStart; nonce: number }>(() => request
    ? { open: true, start: startForPlugin(request.plugin, request.banner), nonce: 1 }
    : { open: false, start: { kind: 'choose' }, nonce: 0 })
  useEffect(() => { void app.refreshSources() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // A plugin installed from a link/file confirmation jumps straight into its sign-in form.
  const handled = useRef(request?.nonce ?? 0)
  useEffect(() => {
    if (!request) return
    if (request.nonce !== handled.current) {
      handled.current = request.nonce
      setPlugins(request.plugins)
      setFlow(f => ({ open: true, start: startForPlugin(request.plugin, request.banner), nonce: f.nonce + 1 }))
    }
    app.consumeSourcesStart()
  }, [request]) // eslint-disable-line react-hooks/exhaustive-deps

  const count = app.sources.length
  const cameraCount = app.allCameras.length
  const showFlow = props.focused || flow.open || count === 0
  const openFlow = (start: FlowStart = { kind: 'choose' }): void => setFlow(f => ({ open: true, start, nonce: f.nonce + 1 }))
  const closeFlow = (): void => setFlow(f => ({ ...f, open: false }))
  const toDashboard = (): void => app.go({ name: 'grid' })

  const remove = (s: SourceSummary): void => {
    setRemoving(null); setBusyId(s.instanceId)
    api.removeSource(s.instanceId).then(r => {
      app.setSources(r.sources); app.setAllCameras(r.cameras)
      app.setStatus(`${s.label} removed.`)
    }, e => app.setStatus(message(e))).finally(() => setBusyId(''))
  }
  const removeCam = (source: SourceSummary, camera: CameraView): void => {
    setRemovingCam(null); setBusyId(camera.key)
    api.removeSourceCamera(source.instanceId, camera.key).then(r => {
      app.setSources(r.sources); app.setAllCameras(r.cameras)
      app.setStatus(`${camera.name} removed.`)
    }, e => app.setStatus(message(e))).finally(() => setBusyId(''))
  }
  const openEdit = (source: SourceSummary, camera: CameraView): void => {
    setBusyId(camera.key)
    api.getEditableCamera(source.instanceId, camera.key).then(info => {
      setEditingCam(info)
    }, e => app.setStatus(message(e))).finally(() => setBusyId(''))
  }
  const openBridgeEdit = (source: SourceSummary): void => {
    setBusyId(source.instanceId); setLoadingId(source.instanceId)
    api.getEditableBridge(source.instanceId).then(info => {
      setEditingBridge(info)
    }, e => app.setStatus(message(e))).finally(() => { setBusyId(''); setLoadingId('') })
  }
  const describe = (providerId: string): { name: string; icon?: IconName } => {
    if (BUILT_IN[providerId]) return BUILT_IN[providerId]
    return { name: plugins.find(p => p.id === providerId)?.name ?? providerId }
  }

  const manage = <ManagePlugins plugins={plugins} onPlugins={setPlugins}
    onConnect={p => openFlow(startForPlugin(p))} onBrowse={() => openFlow({ kind: 'install-plugin' })} />

  return <>
    {showFlow ? <>
      <AddCameraFlow key={flow.nonce} plugins={plugins} onPlugins={setPlugins} start={flow.start}
        onClose={props.focused ? toDashboard : count > 0 ? closeFlow : undefined}
        closeLabel={props.focused ? 'Dashboard' : undefined}
        focused={props.focused}
        onConnected={() => setFlow(f => ({ ...f, open: true }))} />
      {!props.focused && count === 0 && !flow.open && plugins.length > 0 && manage}
    </> : <>
      <SettingsCard icon="camera" title="Your cameras & accounts"
        description={`${plural(count, 'connection')} · ${plural(cameraCount, 'camera')} on this PC`}
        actions={<Button primary className="small add-camera-btn" onClick={() => openFlow()}>+  Add camera</Button>}>
        <div className="source-list">
          {app.sources.map(s => {
            const p = describe(s.providerId)
            const expiry = expiryChip(s)
            const sourceCams = app.allCameras.filter(c => c.sourceId === s.instanceId || c.sourceId === `${s.providerId}:${s.instanceId}`)
            const cams = s.cameraCount ?? sourceCams.length
            const busy = busyId === s.instanceId
            const canEditOrRemove = s.providerId === 'rtsp' || s.providerId === 'onvif'
            const canRemoveIndividual = canEditOrRemove && sourceCams.length > 1
            const singleEditableCam = canEditOrRemove && sourceCams.length === 1 ? sourceCams[0] : null
            return (
              <div key={s.instanceId} className={`source-row ${s.status}${s.enabled ? '' : ' disabled'}${canRemoveIndividual ? ' has-cameras' : ''}`}>
                <div className="source-row-main">
                  {p.icon ? <span className="source-icon" aria-hidden="true"><Icon name={p.icon} size={19} /></span> : <BrandMark name={p.name} className="row" />}
                  <div className="source-text">
                    <div className="source-title">
                      <span className="source-name">{s.label}</span>
                      <SourceBadge status={s.status} />
                      {!s.enabled && <span className="source-badge off">Paused</span>}
                    </div>
                    <div className="source-meta">
                      <span className="source-chip" title="Connection type"><Icon name={p.icon ?? 'plug'} size={12} />{p.name}</span>
                      <span className="source-chip" title={plural(cams, 'camera')}><Icon name="camera" size={12} />{plural(cams, 'camera')}</span>
                      {expiry && <span className={`source-chip ${expiry.tone}`} title={expiry.title}>
                        <Icon name={expiry.tone === 'calm' ? 'clock' : 'alert'} size={12} />{expiry.text}
                      </span>}
                    </div>
                    {s.detail && s.status !== 'connected' && <div className="source-detail">{s.detail}</div>}
                  </div>
                  <div className="source-actions">
                    {canRenew(s) && <Button className="small" primary={s.status === 'expired' || s.status === 'expiring'} disabled={busy}
                      onClick={() => app.go({ name: 'renew', instanceId: s.instanceId, label: s.label, step: 'login', message: '', returnTo: 'settings' })}>Renew</Button>}
                    {singleEditableCam && <Button className="small" disabled={busy || !!busyId} onClick={() => openEdit(s, singleEditableCam)}>Edit</Button>}
                    {s.providerId === 'bridge' && <Button className="small" disabled={busy || !!busyId} onClick={() => openBridgeEdit(s)}>
                      {loadingId === s.instanceId ? 'Opening…' : 'Edit'}
                    </Button>}
                    <Button className="small danger" disabled={busy || !!busyId} onClick={() => setRemoving(s)}>
                      {busy && loadingId !== s.instanceId ? 'Removing…' : canRemoveIndividual ? 'Remove all' : 'Remove'}
                    </Button>
                  </div>
                </div>
                {canRemoveIndividual && (
                  <div className="source-cameras" role="list" aria-label={`${s.label} cameras`}>
                    {sourceCams.map(cam => {
                      const camBusy = busyId === cam.key
                      return (
                        <div key={cam.key} role="listitem" className="source-cam-row">
                          <span className="source-cam-icon" aria-hidden="true"><Icon name="camera" size={14} /></span>
                          <span className="source-cam-name">{cam.name}</span>
                          {cam.qualities.length > 0 && <span className="source-cam-quals">{cam.qualities.join(' · ')}</span>}
                          <div className="source-cam-actions">
                            <Button className="small source-cam-btn" disabled={busy || !!busyId} onClick={() => openEdit(s, cam)}>Edit</Button>
                            <Button className="small danger source-cam-btn" disabled={busy || !!busyId} onClick={() => setRemovingCam({ source: s, camera: cam })}>
                              {camBusy ? 'Removing…' : 'Remove'}
                            </Button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </SettingsCard>
      {manage}
    </>}

    {removing && <ConfirmDialog title={`Remove ${removing.label}?`} confirm="Remove"
      message={`Its cameras will disappear from your dashboard and the saved sign-in on this PC is deleted. ${BUILT_IN[removing.providerId] ? 'The camera itself isn’t changed' : `Your ${describe(removing.providerId).name} account isn’t changed`} — you can add it again any time.`}
      onClose={() => setRemoving(null)} onConfirm={() => remove(removing)} />}
    {removingCam && <ConfirmDialog title={`Remove ${removingCam.camera.name}?`} confirm="Remove camera"
      message={`${removingCam.camera.name} will be removed from ${removingCam.source.label} and your dashboard. Your other cameras in ${removingCam.source.label} will stay connected, and the camera itself isn’t changed.`}
      onClose={() => setRemovingCam(null)} onConfirm={() => removeCam(removingCam.source, removingCam.camera)} />}
    {editingCam && <EditCameraDialog initial={editingCam} onClose={() => setEditingCam(null)} onSaved={(r, savedName) => {
      setEditingCam(null)
      app.setSources(r.sources)
      app.setAllCameras(r.cameras)
      app.setStatus(`${savedName} updated.`)
      app.toast(`✓ ${savedName} saved.`)
    }} />}
    {editingBridge && <EditBridgeDialog initial={editingBridge} onClose={() => setEditingBridge(null)} onSaved={(r, savedName) => {
      setEditingBridge(null)
      app.setSources(r.sources)
      app.setAllCameras(r.cameras)
      app.setStatus(`${savedName} updated.`)
      app.toast(`✓ ${savedName} saved.`)
    }} />}
  </>
}

/** Edit a connected home hub (go2rtc / Frigate / Home Assistant) in place — saved secrets stay on this PC. */
function EditBridgeDialog(props: {
  initial: EditableBridgeInfo
  onClose: () => void
  onSaved: (result: { sources: SourceSummary[]; cameras: CameraView[] }, name: string) => void
}): React.JSX.Element {
  const { initial } = props
  const meta = HUBS.find(h => h.id === initial.kind) ?? HUBS[0]
  const ha = initial.kind === 'homeassistant'
  const [label, setLabel] = useState(initial.label)
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl)
  const [username, setUsername] = useState(initial.username ?? '')
  const [password, setPassword] = useState('')
  const [clearPassword, setClearPassword] = useState(false)
  const [token, setToken] = useState('')
  const [rtspPort, setRtspPort] = useState(initial.rtspPort ? String(initial.rtspPort) : '')
  const [preferWebRtc, setPreferWebRtc] = useState(initial.preferWebRtc)
  const [found, setFound] = useState<BridgeInspectResult | null>(null)
  const [busy, setBusy] = useState<'' | 'inspect' | 'save'>('')
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const urlOk = HTTP_RE.test(baseUrl.trim())
  const portText = rtspPort.trim()
  const portOk = ha || !portText || (/^\d{1,5}$/.test(portText) && Number(portText) >= 1 && Number(portText) <= 65535)
  const tokenOk = !ha || initial.hasToken || !!token.trim()
  const ready = !busy && urlOk && portOk && tokenOk
  const edit = (fn: (v: string) => void) => (v: string): void => { fn(v); setFound(null); setError('') }
  const name = label.trim() || initial.label || meta.name
  const creds = ha
    ? { token: token.trim() || undefined }
    : { username: username.trim() || undefined, password: password || undefined, rtspPort: portText ? Number(portText) : undefined, preferWebRtc }

  const inspect = async (): Promise<void> => {
    if (!ready) return
    setBusy('inspect'); setError(''); setFound(null)
    try {
      const r = await api.inspectBridge(
        { kind: initial.kind, baseUrl: baseUrl.trim(), label: label.trim() || undefined, ...creds },
        { instanceId: initial.instanceId, clearPassword: clearPassword && !password }
      )
      if (alive.current) setFound(r)
    } catch (e) { if (alive.current) setError(message(e)) } finally { if (alive.current) setBusy('') }
  }
  const save = async (): Promise<void> => {
    if (!ready) return
    setBusy('save'); setError('')
    try {
      const res = await api.updateBridge({
        instanceId: initial.instanceId,
        baseUrl: baseUrl.trim(),
        label: label.trim() || undefined,
        ...creds,
        ...(ha ? {} : { clearPassword: clearPassword && !password })
      })
      if (!alive.current) return
      setPassword(''); setToken('')
      props.onSaved(res, name)
    } catch (e) { if (alive.current) { setError(message(e)); setBusy('') } }
  }

  return (
    <Dialog title={`Edit ${initial.label || meta.name}`} onClose={() => { if (!busy) props.onClose() }} actions={<>
      <Button disabled={!!busy} onClick={props.onClose}>Cancel</Button>
      <Button disabled={!ready} onClick={() => void inspect()}>{busy === 'inspect' ? 'Looking…' : 'Find cameras'}</Button>
      <Button primary disabled={!ready} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Save changes'}</Button>
    </>}>
      <div className="source-form edit-cam-form edit-bridge-form" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void save() }}>
        <div className="edit-bridge-kind">
          <span className="source-icon" aria-hidden="true"><Icon name="home" size={17} /></span>
          <span className="edit-bridge-kind-text"><b>{meta.label}</b><span>Home hub · cameras stay in sync</span></span>
        </div>
        <label className="source-field">
          <span>Source name</span>
          <input className="field" placeholder={meta.name} maxLength={40} spellCheck={false} value={label} disabled={!!busy} autoFocus
            onChange={e => edit(setLabel)(e.target.value)} />
        </label>
        <label className="source-field">
          <span>Server address</span>
          <input className={`field mono${baseUrl.trim() && !urlOk ? ' invalid' : ''}`} placeholder={meta.url} spellCheck={false} autoComplete="off"
            value={baseUrl} disabled={!!busy} onChange={e => edit(setBaseUrl)(e.target.value)} />
          {!urlOk && <span className="field-error">Enter the full address, like {meta.url}</span>}
        </label>
        {ha ? (
          <label className="source-field">
            <span>Access token</span>
            <input className={`field mono${tokenOk ? '' : ' invalid'}`} type="password" autoComplete="off" spellCheck={false} value={token} disabled={!!busy}
              placeholder={initial.hasToken ? 'Saved — leave blank to keep' : 'Paste your long-lived access token'}
              onChange={e => edit(setToken)(e.target.value)} />
            <span className="field-hint">In Home Assistant: your Profile → Security → Long-lived access tokens → Create token.</span>
          </label>
        ) : <>
          <div className="source-field-grid">
            <label className="source-field">
              <span>Username <em>(if needed)</em></span>
              <input className="field" placeholder="admin" autoComplete="off" spellCheck={false} value={username} disabled={!!busy}
                onChange={e => edit(setUsername)(e.target.value)} />
            </label>
            <label className="source-field">
              <span>Password <em>(if needed)</em></span>
              <input className="field" type="password"
                placeholder={initial.hasPassword && !clearPassword ? 'Saved — leave blank to keep' : 'Password'}
                autoComplete="off" value={password} disabled={!!busy}
                onChange={e => { setClearPassword(false); edit(setPassword)(e.target.value) }} />
              {initial.hasPassword && !password && (
                <button type="button" className="link-btn edit-cam-clear-pw" disabled={!!busy}
                  onClick={() => { setClearPassword(c => !c); setFound(null) }}>
                  {clearPassword ? 'Keep saved password' : 'Clear saved password'}
                </button>
              )}
            </label>
          </div>
          <MoreOptions label="Streaming options" defaultOpen={!!portText || initial.preferWebRtc}>
            <label className="source-field">
              <span>RTSP port <em>(optional)</em></span>
              <input className={`field mono narrow${portOk ? '' : ' invalid'}`} inputMode="numeric" placeholder="8554" maxLength={5} value={rtspPort} disabled={!!busy}
                onChange={e => edit(setRtspPort)(e.target.value.replace(/[^0-9]/g, ''))} />
              {!portOk && <span className="field-error">Use a port between 1 and 65535.</span>}
            </label>
            <Toggle label="Lowest-latency video (WebRTC)" checked={preferWebRtc} disabled={!!busy} onChange={v => { setPreferWebRtc(v); setFound(null) }}
              description="Streams live video over WebRTC while keeping smart detection and instant rewind working via RTSP." />
          </MoreOptions>
        </>}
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
        <Hint><Icon name="lock" size={13} className="hint-icon" /> {ha ? 'Your token is' : 'Passwords are'} encrypted on this PC and never leave it.</Hint>
      </div>
    </Dialog>
  )
}

const EDIT_URL_RE = /^(?:rtsp|rtsps|http|https|webrtc|webrtcs):\/\/\S+$/i

function EditCameraDialog(props: {
  initial: EditableCameraInfo
  onClose: () => void
  onSaved: (result: { sources: SourceSummary[]; cameras: CameraView[] }, name: string) => void
}): React.JSX.Element {
  const { initial } = props
  const [name, setName] = useState(initial.name)
  const [hdUrl, setHdUrl] = useState(initial.hdUrl)
  const [sdUrl, setSdUrl] = useState(initial.sdUrl ?? '')
  const [username, setUsername] = useState(initial.username ?? '')
  const [password, setPassword] = useState('')
  const [clearPassword, setClearPassword] = useState(false)
  const [audio, setAudio] = useState(initial.audio)
  const [audioTouched, setAudioTouched] = useState(false)
  const [probe, setProbe] = useState<StreamProbeResult | null>(null)
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('')
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const nameOk = !!name.trim()
  const hdOk = EDIT_URL_RE.test(hdUrl.trim())
  const sdOk = !sdUrl.trim() || EDIT_URL_RE.test(sdUrl.trim())
  const ready = !busy && nameOk && hdOk && sdOk
  const edit = (fn: (v: string) => void) => (v: string): void => { fn(v); setProbe(null); setError('') }

  const test = async (): Promise<void> => {
    if (!ready) return
    setBusy('test'); setError(''); setProbe(null)
    try {
      const r = await api.testRtspStream(
        {
          name: name.trim(),
          hdUrl: hdUrl.trim(),
          sdUrl: sdUrl.trim() || undefined,
          username: username.trim() || undefined,
          password: password || undefined,
          audio
        },
        { instanceId: initial.instanceId, cameraKey: initial.cameraKey, clearPassword }
      )
      if (!alive.current) return
      setProbe(r)
      if (r.ok && !audioTouched && typeof r.hasAudio === 'boolean') setAudio(r.hasAudio)
    } catch (e) { if (alive.current) setError(message(e)) } finally { if (alive.current) setBusy('') }
  }

  const save = async (): Promise<void> => {
    if (!ready) return
    setBusy('save'); setError('')
    try {
      const res = await api.updateSourceCamera({
        instanceId: initial.instanceId,
        cameraKey: initial.cameraKey,
        name: name.trim(),
        hdUrl: hdUrl.trim(),
        sdUrl: sdUrl.trim() || undefined,
        username: username.trim() || undefined,
        password: password || undefined,
        clearPassword: clearPassword && !password,
        audio
      })
      if (!alive.current) return
      setPassword('')
      props.onSaved(res, name.trim())
    } catch (e) { if (alive.current) { setError(message(e)); setBusy('') } }
  }

  return (
    <Dialog title={`Edit ${initial.name}`} onClose={() => { if (!busy) props.onClose() }} actions={<>
      <Button disabled={!!busy} onClick={props.onClose}>Cancel</Button>
      <Button disabled={!ready} onClick={() => void test()}>{busy === 'test' ? 'Testing…' : 'Test'}</Button>
      <Button primary disabled={!ready} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Save changes'}</Button>
    </>}>
      <div className="source-form edit-cam-form" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') void save() }}>
        <label className="source-field">
          <span>Camera name</span>
          <input className={`field${!nameOk ? ' invalid' : ''}`} placeholder="Front door" maxLength={80} spellCheck={false} value={name} disabled={!!busy} autoFocus
            onChange={e => edit(setName)(e.target.value)} />
          {!nameOk && <span className="field-error">Enter a camera name.</span>}
        </label>
        <label className="source-field">
          <span>Stream URL</span>
          <input className={`field mono${hdUrl.trim() && !hdOk ? ' invalid' : ''}`} placeholder="rtsp://192.168.1.50:554/stream1" spellCheck={false} autoComplete="off" value={hdUrl} disabled={!!busy}
            onChange={e => edit(setHdUrl)(e.target.value)} />
          {hdUrl.trim() && !hdOk && <span className="field-error">Stream links start with rtsp://, rtsps:// or http://.</span>}
        </label>
        <div className="source-field-grid">
          <label className="source-field">
            <span>Username <em>(if needed)</em></span>
            <input className="field" placeholder="admin" autoComplete="off" spellCheck={false} value={username} disabled={!!busy}
              onChange={e => edit(setUsername)(e.target.value)} />
          </label>
          <label className="source-field">
            <span>Password <em>(if needed)</em></span>
            <input className="field" type="password"
              placeholder={initial.hasPassword && !clearPassword ? 'Saved — leave blank to keep' : 'Password'}
              autoComplete="off" value={password} disabled={!!busy}
              onChange={e => { setClearPassword(false); edit(setPassword)(e.target.value) }} />
            {initial.hasPassword && !password && (
              <button type="button" className="link-btn edit-cam-clear-pw" disabled={!!busy}
                onClick={() => { setClearPassword(c => !c); setProbe(null) }}>
                {clearPassword ? 'Keep saved password' : 'Clear saved password'}
              </button>
            )}
          </label>
        </div>
        <MoreOptions label="Sub-stream & sound">
          <label className="source-field">
            <span>Low-bandwidth stream URL <em>(optional)</em></span>
            <input className={`field mono${!sdOk ? ' invalid' : ''}`} placeholder="rtsp://192.168.1.50:554/stream2" spellCheck={false} autoComplete="off" value={sdUrl} disabled={!!busy}
              onChange={e => edit(setSdUrl)(e.target.value)} />
            {!sdOk && <span className="field-error">Stream links start with rtsp://, rtsps:// or http://.</span>}
          </label>
          <Toggle label="Sound" checked={audio} disabled={!!busy} onChange={v => { setAudioTouched(true); setAudio(v) }}
            description={probe?.ok && probe.hasAudio === false ? 'This camera doesn’t send sound.' : 'Play the camera’s microphone when you unmute it.'} />
        </MoreOptions>
        {busy && <Progress />}
        {probe && <ProbeBanner result={probe} />}
        {error && <div className="probe-banner fail" role="alert">
          <span className="probe-icon" aria-hidden="true">!</span>
          <div className="probe-body"><div className="probe-detail">{error}</div></div>
        </div>}
        <Hint><Icon name="lock" size={13} className="hint-icon" /> Passwords are encrypted on this PC and never leave it.</Hint>
      </div>
    </Dialog>
  )
}

const PLUGIN_STATUS: Record<InstalledPluginInfo['status'], { text: string; tone: string }> = {
  running: { text: 'Ready', tone: 'ready' },
  stopped: { text: 'Stopped', tone: 'off' },
  crashed: { text: 'Error', tone: 'error' }
}

/** Quiet plugin management: sign in / add accounts, uninstall, or browse the community catalog. */
function ManagePlugins(props: {
  plugins: InstalledPluginInfo[]
  onPlugins: (list: InstalledPluginInfo[]) => void
  onConnect: (p: InstalledPluginInfo) => void
  /** Opens the Add Camera flow straight on the community plugin browser (which includes manual install). */
  onBrowse: () => void
}): React.JSX.Element {
  const app = useApp()
  const [removing, setRemoving] = useState<InstalledPluginInfo | null>(null)
  const [removingId, setRemovingId] = useState('')
  const [updatingId, setUpdatingId] = useState('')
  const [catalog, setCatalog] = useState<CommunityPluginEntry[]>([])
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const count = props.plugins.length
  const crashed = props.plugins.some(p => p.status === 'crashed')
  const catalogEnabled = Boolean(app.prefs.app.communityPluginsEnabled)

  // Check for community plugin updates quietly when the user has opted into the community catalog.
  useEffect(() => {
    if (!catalogEnabled || count === 0) { setCatalog([]); return }
    let cancelled = false
    api.communityCatalog().then(r => { if (!cancelled) setCatalog(r.plugins) }, () => {})
    return () => { cancelled = true }
  }, [catalogEnabled, count])

  const catalogById = new Map(catalog.map(entry => [entry.id, entry]))
  const updateCount = props.plugins.filter(p => {
    const entry = catalogById.get(p.id)
    return !!entry && isNewerSemver(entry.version, p.version)
  }).length

  const updatePlugin = async (p: InstalledPluginInfo, entry: CommunityPluginEntry): Promise<void> => {
    if (updatingId || removingId) return
    setUpdatingId(p.id); setError('')
    try {
      const r = await api.installPluginUrl(entry.downloadUrl, entry.sha256)
      if (!alive.current) return
      props.onPlugins(r.plugins)
      const next = r.installed
      app.setStatus(`${next.name} v${next.version} updated.`)
      if (next.status !== 'running') {
        setError(`${next.name} was updated but couldn’t start${next.error ? `: ${next.error}` : '.'}`)
        return
      }
      app.toast(`✓ ${next.name} updated to v${next.version}.`)
    } catch (e) {
      if (alive.current) setError(message(e))
    } finally {
      if (alive.current) setUpdatingId('')
    }
  }

  const uninstall = (p: InstalledPluginInfo): void => {
    setRemoving(null); setRemovingId(p.id); setError('')
    api.uninstallPlugin(p.id).then(r => {
      props.onPlugins(r.plugins); app.setSources(r.sources); app.setAllCameras(r.cameras)
      app.setStatus(`${p.name} uninstalled.`)
      app.toast(`${p.name} uninstalled.`)
    }, e => setError(message(e))).finally(() => setRemovingId(''))
  }

  return (
    <SettingsCard icon="plug" title={count ? 'Installed plugins' : 'Cloud & brand plugins'} className="sources-plugins"
      description={count
        ? `${plural(count, 'plugin')} installed${updateCount ? ` · ${plural(updateCount, 'update')} available` : ''}${crashed ? ' · one needs attention' : ''} · connect cloud camera accounts via community plugins`
        : 'Install a free community plugin to sign in to cloud camera accounts.'}
      actions={<div className="card-actions">
        {count > 0 && <span className="card-count" aria-hidden="true">{count}</span>}
        <Button className="small browse-plugins-btn" primary={count === 0} onClick={props.onBrowse} title="Browse free community plugins, or install one from a file or link">
          <Icon name="plug" size={14} /> Browse plugins
        </Button>
      </div>}>
        {count > 0 && <ul className="plugin-strip" aria-label="Installed plugins">
          {props.plugins.map(p => {
            const connectedCount = app.sources.filter(s => s.providerId === p.id).length
            const cams = app.allCameras.filter(c => c.providerId === p.id).length
            const signedIn = p.status === 'running' && connectedCount > 0
            const st = signedIn ? { text: plural(connectedCount, 'account'), tone: 'connected' } : PLUGIN_STATUS[p.status]
            const catalogEntry = catalogById.get(p.id)
            const hasUpdate = !!catalogEntry && isNewerSemver(catalogEntry.version, p.version)
            const removingThis = removingId === p.id
            const updatingThis = updatingId === p.id
            const busy = removingThis || updatingThis
            const anyBusy = !!removingId || !!updatingId
            const tip = signedIn
              ? `${p.name} v${p.version}${p.author ? ` by ${p.author}` : ''} · ${plural(connectedCount, 'account')}${cams ? ` · ${plural(cams, 'camera')}` : ''}`
              : `${p.name} v${p.version}${p.author ? ` by ${p.author}` : ''}`
            return (
              <li key={p.id} className={`plugin-pill ${st.tone}${busy ? ' busy' : ''}`} title={tip}>
                <BrandMark name={p.name} className="xs" />
                <span className="plugin-pill-text">
                  <span className="plugin-pill-name">
                    <span className="plugin-pill-title">{p.name}</span>
                    <span className="plugin-pill-ver">v{p.version}</span>
                    {hasUpdate && <span className="catalog-pill update">Update available</span>}
                  </span>
                  <span className="plugin-pill-status"><span className="plugin-pill-dot" aria-hidden="true" />{removingThis ? 'Removing…' : updatingThis ? `Updating to v${catalogEntry!.version}…` : st.text}</span>
                </span>
                <span className="plugin-pill-actions">
                  {hasUpdate && (
                    <Button primary className="small" disabled={anyBusy} onClick={() => void updatePlugin(p, catalogEntry!)} title={`Update ${p.name} from v${p.version} to v${catalogEntry!.version}`}>
                      <Icon name="download" size={13} /> {updatingThis ? 'Updating…' : `Update to v${catalogEntry!.version}`}
                    </Button>
                  )}
                  {signedIn
                    ? <Button className="small" disabled={anyBusy} onClick={() => props.onConnect(p)} title="Already signed in — add another account">+ Add account</Button>
                    : <Button className="small" primary={!hasUpdate} disabled={p.status !== 'running' || anyBusy} onClick={() => props.onConnect(p)}>Sign in</Button>}
                  <button type="button" className="plugin-pill-remove" disabled={anyBusy} onClick={() => setRemoving(p)}
                    aria-label={`Uninstall ${p.name}`} title={`Uninstall ${p.name}`}><Icon name="trash" size={14} /></button>
                </span>
              </li>
            )
          })}
        </ul>}
        {props.plugins.filter(p => p.status === 'crashed' || (p.status === 'stopped' && p.error)).map(p => (
          <div key={p.id} className={`plugin-strip-note${p.status === 'crashed' ? ' error' : ''}`}>
            <b>{p.name}:</b> {p.error || 'This plugin stopped unexpectedly. Try reinstalling it.'}
          </div>
        ))}
        {error && <div className="field-error" role="alert">{error}</div>}

      {removing && <ConfirmDialog title={`Uninstall ${removing.name}?`} confirm="Uninstall"
        message={`ArgusView will remove ${removing.name} and every account connected through it, along with their cameras on this PC. You can reinstall it any time.`}
        onClose={() => setRemoving(null)} onConfirm={() => uninstall(removing)} />}
    </SettingsCard>
  )
}
