// Camera sources: a calm list of what's connected, with a guided Add Camera flow one click away.
import { useEffect, useState } from 'react'
import { api, message } from '../../api'
import { Button, ConfirmDialog } from '../../components/ui'
import { Icon, type IconName } from '../../components/Icon'
import { useApp } from '../../state'
import type { InstalledPluginInfo, SourceSummary } from '../../../../shared/types'
import { SourceBadge, canRenew } from '../Cameras'
import { AddCameraFlow, BrandMark, PluginInstaller, installedBanner, plural, startForPlugin, type FlowStart } from './AddCameraFlow'
import { MoreOptions, SettingsCard } from './kit'

// Kept for existing importers (Renew screen).
export { fieldInvalid, isSecret } from './AddCameraFlow'

const BUILT_IN: Record<string, { name: string; icon: IconName }> = {
  rtsp: { name: 'Stream URL', icon: 'link' },
  onvif: { name: 'Network camera', icon: 'search' },
  bridge: { name: 'Home hub', icon: 'home' }
}

/** Installed plugins, kept live via the `plugins:updated` push event. */
function usePlugins(): [InstalledPluginInfo[], (list: InstalledPluginInfo[]) => void] {
  const [plugins, setPlugins] = useState<InstalledPluginInfo[]>([])
  useEffect(() => {
    let alive = true
    api.plugins().then(list => { if (alive) setPlugins(list) }, () => {})
    const off = api.on('plugins:updated', payload => { if (Array.isArray(payload)) setPlugins(payload as InstalledPluginInfo[]) })
    return () => { alive = false; off() }
  }, [])
  return [plugins, setPlugins]
}

const expiryText = (s: SourceSummary): string => {
  if (s.status === 'expired') return 'Sign-in expired — renew to see these cameras again'
  if (typeof s.daysRemaining === 'number') return `${s.daysRemaining} day${s.daysRemaining === 1 ? '' : 's'} left on this sign-in`
  if (s.expiresAt) return `Renew by ${new Date(s.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
  return ''
}

export function SourcesSettings(): React.JSX.Element {
  const app = useApp()
  const [plugins, setPlugins] = usePlugins()
  const [removing, setRemoving] = useState<SourceSummary | null>(null)
  const [busyId, setBusyId] = useState('')
  // The flow stays mounted (same key) when it was auto-shown for a first camera and then succeeds.
  const [flow, setFlow] = useState<{ open: boolean; start: FlowStart; nonce: number }>({ open: false, start: { kind: 'choose' }, nonce: 0 })
  useEffect(() => { void app.refreshSources() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const count = app.sources.length
  const cameraCount = app.allCameras.length
  const showFlow = flow.open || count === 0
  const openFlow = (start: FlowStart = { kind: 'choose' }): void => setFlow(f => ({ open: true, start, nonce: f.nonce + 1 }))
  const closeFlow = (): void => setFlow(f => ({ ...f, open: false }))

  const remove = (s: SourceSummary): void => {
    setRemoving(null); setBusyId(s.instanceId)
    api.removeSource(s.instanceId).then(r => {
      app.setSources(r.sources); app.setAllCameras(r.cameras)
      app.setStatus(`${s.label} removed.`)
    }, e => app.setStatus(message(e))).finally(() => setBusyId(''))
  }
  const describe = (providerId: string): { name: string; icon?: IconName } => {
    if (BUILT_IN[providerId]) return BUILT_IN[providerId]
    return { name: plugins.find(p => p.id === providerId)?.name ?? providerId }
  }

  const manage = <ManagePlugins plugins={plugins} onPlugins={setPlugins}
    onConnect={p => openFlow(startForPlugin(p))} onInstalled={p => openFlow(startForPlugin(p, installedBanner(p)))} />

  return <>
    {showFlow ? <>
      <AddCameraFlow key={flow.nonce} plugins={plugins} onPlugins={setPlugins} start={flow.start}
        onClose={count > 0 ? closeFlow : undefined}
        onConnected={() => setFlow(f => ({ ...f, open: true }))} />
      {count === 0 && !flow.open && plugins.length > 0 && manage}
    </> : <>
      <SettingsCard icon="camera" title="Your cameras & accounts"
        description={`${plural(count, 'connection')} · ${plural(cameraCount, 'camera')} on this PC`}
        actions={<Button primary className="small add-camera-btn" onClick={() => openFlow()}>+  Add camera</Button>}>
        <div className="source-list">
          {app.sources.map(s => {
            const p = describe(s.providerId)
            const expiry = expiryText(s)
            const cams = s.cameraCount ?? app.allCameras.filter(c => c.sourceId === s.instanceId || c.sourceId === `${s.providerId}:${s.instanceId}`).length
            const busy = busyId === s.instanceId
            return (
              <div key={s.instanceId} className={`source-row ${s.status}${s.enabled ? '' : ' disabled'}`}>
                {p.icon ? <span className="source-icon" aria-hidden="true"><Icon name={p.icon} size={19} /></span> : <BrandMark name={p.name} className="row" />}
                <div className="source-text">
                  <div className="source-title">
                    <span className="source-name">{s.label}</span>
                    <SourceBadge status={s.status} />
                    {!s.enabled && <span className="source-badge off">Paused</span>}
                  </div>
                  <div className="source-sub">{[p.name, plural(cams, 'camera'), expiry].filter(Boolean).join('  ·  ')}</div>
                  {s.detail && s.status !== 'connected' && <div className="source-detail">{s.detail}</div>}
                </div>
                <div className="source-actions">
                  {canRenew(s) && <Button className="small" primary={s.status === 'expired' || s.status === 'expiring'} disabled={busy}
                    onClick={() => app.go({ name: 'renew', instanceId: s.instanceId, label: s.label, step: 'login', message: '', returnTo: 'settings' })}>Renew</Button>}
                  <Button className="small danger" disabled={busy} onClick={() => setRemoving(s)}>{busy ? 'Removing…' : 'Remove'}</Button>
                </div>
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
  </>
}

const PLUGIN_STATUS: Record<InstalledPluginInfo['status'], { text: string; badge: string }> = {
  running: { text: 'Ready', badge: 'connected' },
  stopped: { text: 'Stopped', badge: 'off' },
  crashed: { text: 'Not working', badge: 'error' }
}

/** Quiet, collapsible plugin management: connect, uninstall, or install another. */
function ManagePlugins(props: {
  plugins: InstalledPluginInfo[]
  onPlugins: (list: InstalledPluginInfo[]) => void
  onConnect: (p: InstalledPluginInfo) => void
  onInstalled: (p: InstalledPluginInfo) => void
}): React.JSX.Element {
  const app = useApp()
  const [removing, setRemoving] = useState<InstalledPluginInfo | null>(null)
  const [removingId, setRemovingId] = useState('')
  const [error, setError] = useState('')
  const count = props.plugins.length
  const crashed = props.plugins.some(p => p.status === 'crashed')

  const uninstall = (p: InstalledPluginInfo): void => {
    setRemoving(null); setRemovingId(p.id); setError('')
    api.uninstallPlugin(p.id).then(r => {
      props.onPlugins(r.plugins); app.setSources(r.sources); app.setAllCameras(r.cameras)
      app.setStatus(`${p.name} uninstalled.`)
      app.toast(`${p.name} uninstalled.`)
    }, e => setError(message(e))).finally(() => setRemovingId(''))
  }

  return (
    <SettingsCard icon="plug" title={count ? 'Installed plugins' : 'Other camera brands'} className="sources-plugins"
      description={count
        ? `${plural(count, 'plugin')} installed${crashed ? ' · one needs attention' : ''} · plugins add support for more camera brands`
        : 'Install a plugin to connect a camera brand that isn’t built in.'}
      actions={count > 0 ? <span className="card-count" aria-hidden="true">{count}</span> : undefined}>
        {count > 0 && <div className="source-list">
          {props.plugins.map(p => {
            const st = PLUGIN_STATUS[p.status]
            const busy = removingId === p.id
            return (
              <div key={p.id} className={`source-row plugin-row ${p.status}`}>
                <BrandMark name={p.name} className="row" />
                <div className="source-text">
                  <div className="source-title">
                    <span className="source-name">{p.name}</span>
                    <span className={`source-badge ${st.badge}`}><span className="source-dot" aria-hidden="true" />{st.text}</span>
                  </div>
                  <div className="source-sub">{[`Version ${p.version}`, p.author ? `by ${p.author}` : ''].filter(Boolean).join('  ·  ')}</div>
                  {p.status === 'crashed' && <div className="source-detail">{p.error || 'This plugin stopped unexpectedly. Try reinstalling it.'}</div>}
                  {p.status === 'stopped' && p.error && <div className="source-detail muted">{p.error}</div>}
                </div>
                <div className="source-actions">
                  <Button className="small" primary disabled={p.status !== 'running' || busy} onClick={() => props.onConnect(p)}>Connect</Button>
                  <Button className="small danger" disabled={busy} onClick={() => setRemoving(p)}>{busy ? 'Removing…' : 'Uninstall'}</Button>
                </div>
              </div>
            )
          })}
        </div>}
        {error && <div className="field-error" role="alert">{error}</div>}
        <div className="sources-secondary">
          <MoreOptions label={count ? 'Install another plugin' : 'Install a plugin'}>
            <PluginInstaller onPlugins={props.onPlugins} onReady={props.onInstalled} />
          </MoreOptions>
        </div>

      {removing && <ConfirmDialog title={`Uninstall ${removing.name}?`} confirm="Uninstall"
        message={`ArgusView will remove ${removing.name} and every account connected through it, along with their cameras on this PC. You can reinstall it any time.`}
        onClose={() => setRemoving(null)} onConfirm={() => uninstall(removing)} />}
    </SettingsCard>
  )
}
