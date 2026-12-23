// Guided "Add a camera" flow: pick a method → one focused form → instant payoff on the live dashboard.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, Hint, Progress, Toggle } from '../../components/ui'
import { Icon, type IconName } from '../../components/Icon'
import { bool, useApp } from '../../state'
import type { BridgeAddInput, BridgeInspectResult, BridgeKind, CameraView, CommunityCatalogResult, CommunityPluginEntry, InstalledPluginInfo, OnvifDiscoveredDevice, OnvifInspectResult, OnvifProfileSummary, PluginSetupField, RtspCameraInput, SourceAuthResult, SourceSummary, StreamProbeResult } from '../../../../shared/types'
import { MoreOptions } from './kit'

export type FlowStart = { kind: 'choose' } | { kind: 'rtsp' } | { kind: 'onvif' } | { kind: 'hub' } | { kind: 'install-plugin' } | { kind: 'plugin'; id: string; banner?: string }
type Step = FlowStart | { kind: 'done'; label: string; count: number }
type Connected = (label: string, count: number) => void

/** Built-in methods; a plugin that shares one of these ids just powers that method instead of adding a card. */
export const BUILT_IN_IDS = new Set(['rtsp', 'onvif', 'bridge'])
export const startForPlugin = (p: InstalledPluginInfo, banner?: string): FlowStart =>
  p.id === 'rtsp' ? { kind: 'rtsp' } : p.id === 'onvif' ? { kind: 'onvif' } : p.id === 'bridge' ? { kind: 'hub' } : { kind: 'plugin', id: p.id, banner }
export const installedBanner = (p: InstalledPluginInfo): string => `✓ ${p.name} installed — sign in below to load your cameras.`

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i
export const HTTP_RE = /^https?:\/\/[^\s/]+\S*$/i
const HTTPS_RE = /^https:\/\/[^\s/]+\/\S*$/i
const PLUGIN_FILE_RE = /\.(avplugin|zip)$/i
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

export function ErrorBanner(props: { title?: string; text: string }): React.JSX.Element {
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
  /** Present when there's somewhere to go back to (i.e. at least one source is connected, or the first-run wizard). */
  onClose?: () => void
  /** Label for the `onClose` back link on the first step (defaults to "My cameras"). */
  closeLabel?: string
  /** Centered first-run layout (no Settings sidebar around it). */
  focused?: boolean
  /** Fires the moment something connects, before the success card shows. */
  onConnected?: () => void
}): React.JSX.Element {
  const app = useApp()
  const [step, setStep] = useState<Step>(props.start ?? { kind: 'choose' })
  const external = props.plugins.filter(p => p.status === 'running' && !BUILT_IN_IDS.has(p.id))
  const plugin = step.kind === 'plugin' ? props.plugins.find(p => p.id === step.id) : undefined
  const accountsFor = (id: string): number => app.sources.filter(s => s.providerId === id).length
  const anyConnected = external.some(p => accountsFor(p.id) > 0)

  const choose = (): void => {
    if (step.kind === 'plugin') api.cancelSourceAuth().catch(() => {})
    setStep({ kind: 'choose' })
  }
  const connected: Connected = (label, count) => { props.onConnected?.(); setStep({ kind: 'done', label, count }) }
  const ready = (p: InstalledPluginInfo): void => { setStep(startForPlugin(p, installedBanner(p))) }

  const inForm = step.kind !== 'choose' && step.kind !== 'done'
  const back = inForm ? { label: 'Choose another method', run: choose } : props.onClose ? { label: props.closeLabel ?? 'My cameras', run: props.onClose } : null
  const stepNo = step.kind === 'choose' ? 0 : step.kind === 'done' ? 2 : 1
  const head = step.kind === 'choose' ? { title: 'How would you like to add a camera?', sub: 'Pick one — you can always add more later.' }
    : step.kind === 'onvif' ? { title: 'Scan my network', sub: 'Looking for cameras on the same network as this PC.' }
      : step.kind === 'rtsp' ? { title: 'Enter camera URL', sub: 'Paste the stream link from your camera’s app or manual.' }
        : step.kind === 'hub' ? { title: 'Connect a home hub', sub: 'Bring in every camera from your hub in one step.' }
          : step.kind === 'install-plugin' ? { title: 'Cloud & brand plugins', sub: 'Install a free community plugin to sign in to cloud camera accounts and load their cameras.' }
            : step.kind === 'plugin' ? { title: `Sign in to ${plugin?.name ?? 'your account'}`, sub: `Use the same account you use in the ${plugin?.name ?? 'brand’s'} app.` }
              : null

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.backdrop')) return
      if (inForm) { e.preventDefault(); e.stopPropagation(); choose() }
      else if (props.onClose) { e.preventDefault(); e.stopPropagation(); props.onClose() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [inForm, choose, props.onClose])

  return (
    <div className={`settings-card add-flow${props.focused ? ' focused' : ''}`}>
      <div className="add-flow-top">
        {back ? <button type="button" className="flow-back" onClick={back.run}><Icon name="chevronLeft" size={15} /> {back.label}</button> : <span />}
        <ol className="flow-steps" aria-label={`Step ${stepNo + 1} of 3`}>
          {STEP_NAMES.map((n, i) => <li key={n} className={i === stepNo ? 'on' : i < stepNo ? 'done' : ''}><span className="flow-dot" aria-hidden="true">{i < stepNo ? <Icon name="check" size={12} strokeWidth={2.4} /> : i + 1}</span>{n}</li>)}
        </ol>
      </div>

      {head && <div className="flow-head">
        {step.kind === 'plugin' && plugin && <BrandMark name={plugin.name} className="lg" />}
        {step.kind === 'install-plugin' && <span className="method-icon plugin lg" aria-hidden="true"><Icon name="plug" size={24} /></span>}
        <div>
          <h3 className="flow-title">{head.title}</h3>
          <p className="flow-sub">{head.sub}</p>
        </div>
      </div>}

      <div className="flow-body" key={step.kind === 'plugin' ? `plugin:${step.id}` : step.kind}>
        {step.kind === 'choose' && <>
          <div className="plugin-group">
          <div className="method-eyebrow" id="plugin-eyebrow"><Icon name="sparkles" size={11} /> Recommended <span className="method-eyebrow-sep" aria-hidden="true">·</span> Camera brands &amp; systems</div>
          <section className={`plugin-feature${external.length ? ' has-ready' : ''}`} aria-labelledby="plugin-eyebrow plugin-hero-title">
            <button type="button" className="plugin-hero" onClick={() => setStep({ kind: 'install-plugin' })} aria-describedby="plugin-hero-sub">
              <span className="method-icon plugin xl" aria-hidden="true"><Icon name="plug" size={26} /></span>
              <span className="plugin-hero-text">
                <span className="plugin-hero-meta">
                  <span className="method-badge"><Icon name="sparkles" size={11} /> Community plugins</span>
                </span>
                <span id="plugin-hero-title" className="plugin-hero-title">Connect a camera brand or security system</span>
                <span id="plugin-hero-sub" className="plugin-hero-sub">Use a home security system, smart doorbell, or NVR brand? Browse free community plugins and sign in with one click.</span>
                <span className="plugin-hero-tags" aria-hidden="true">
                  <span className="plugin-tag">Security systems</span>
                  <span className="plugin-tag">Smart doorbells</span>
                  <span className="plugin-tag">NVR consoles</span>
                  <span className="plugin-tag free"><Icon name="check" size={11} strokeWidth={2.6} /> Free · 1-click install</span>
                </span>
              </span>
              <span className="plugin-hero-cta" aria-hidden="true">Browse plugins <span className="plugin-hero-chev">›</span></span>
            </button>
            {external.length > 0 && <div className="plugin-ready">
              <div className={`plugin-ready-label${anyConnected ? ' installed' : ''}`}>
                <Icon name={anyConnected ? 'plug' : 'check'} size={12} strokeWidth={2.4} /> {anyConnected ? 'Installed plugins' : 'Ready to sign in'}
              </div>
              <div className="plugin-ready-grid" role="list" aria-label="Installed plugins">
                {external.map(p => {
                  const accounts = accountsFor(p.id)
                  const cams = app.allCameras.filter(c => c.providerId === p.id).length
                  const sub = accounts > 0
                    ? `${plural(accounts, 'account')} connected · Add another`
                    : p.setupSchema.length ? 'Sign in to connect your cameras' : 'Connect your cameras'
                  const tip = accounts > 0
                    ? `${p.name}: ${plural(accounts, 'account')}${cams ? ` · ${plural(cams, 'camera')}` : ''} connected — click to add another account`
                    : `Sign in to ${p.name}`
                  return (
                    <button key={p.id} type="button" role="listitem" className={`method-card brand${accounts > 0 ? ' connected' : ''}`} title={tip} onClick={() => setStep({ kind: 'plugin', id: p.id })}>
                      <BrandMark name={p.name} className="row" />
                      <span className="method-text">
                        <span className="method-title-row">
                          <span className="method-title">{p.name}</span>
                          {accounts > 0 && <span className="source-badge connected compact"><span className="source-dot" aria-hidden="true" />Connected</span>}
                        </span>
                        <span className="method-sub">{sub}</span>
                      </span>
                      <span className="method-chev" aria-hidden="true">{accounts > 0 ? '+' : '›'}</span>
                    </button>
                  )
                })}
              </div>
            </div>}
          </section>
          </div>

          <div className="method-divider" role="separator" aria-label="Or connect directly on your network"><span>Or connect directly on your network</span></div>

          <div className="method-direct">
            <div className="method-grid" role="list" aria-label="Direct connection methods">
              {METHODS.map(m => (
                <button key={m.kind} type="button" role="listitem" className="method-card" onClick={() => setStep({ kind: m.kind })}>
                  <span className="method-icon" aria-hidden="true"><Icon name={m.icon} size={21} /></span>
                  <span className="method-text"><span className="method-title">{m.title}</span><span className="method-sub">{m.sub}</span></span>
                  <span className="method-chev" aria-hidden="true">›</span>
                </button>
              ))}
            </div>
          </div>
        </>}
        {step.kind === 'install-plugin' && <PluginInstaller installed={props.plugins} onPlugins={props.onPlugins} onReady={ready} autoFocus />}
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

type InstallHow = 'zip' | 'folder' | 'url' | 'drop'

/**
 * Import a plugin by drag & drop, file picker, folder or HTTPS link. `onReady` fires only once the plugin
 * is installed and running. Shared by the Add Camera flow and Settings › Camera sources.
 */
export function PluginInstaller(props: {
  onPlugins: (list: InstalledPluginInfo[]) => void
  onReady: (p: InstalledPluginInfo) => void
  onCancel?: () => void
  autoFocus?: boolean
  /** Currently installed plugins — lets catalog cards show Sign in / Update instead of Install. */
  installed?: InstalledPluginInfo[]
}): React.JSX.Element {
  const app = useApp()
  const enabled = bool(app.prefs.app, 'communityPluginsEnabled', false)
  const [enabling, setEnabling] = useState(false)
  const [catalog, setCatalog] = useState<{ status: 'idle' | 'loading' | 'ok' | 'error'; data: CommunityCatalogResult | null; error: string }>({ status: 'idle', data: null, error: '' })
  const [query, setQuery] = useState('')
  const [installing, setInstalling] = useState<{ id: string; mode: 'install' | 'update' } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const focusedOnce = useRef(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<'' | InstallHow>('')
  const [error, setError] = useState<{ title: string; text: string } | null>(null)
  const [drag, setDrag] = useState(false)
  /** A file is being dragged anywhere over the window — open the manual section and point at the drop zone. */
  const [winDrag, setWinDrag] = useState(false)
  const [manual, setManual] = useState(false)
  const depth = useRef(0)
  const alive = useRef(true)
  const dropRef = useRef<HTMLDivElement>(null)
  const urlOk = HTTPS_RE.test(url.trim())

  // Files dropped next to (not on) the dropzone must never make the window navigate to them.
  // Dragging a file anywhere over the window also reveals the manual section so drag & drop "just works".
  useEffect(() => {
    alive.current = true
    let winDepth = 0
    const isFiles = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files')
    const block = (e: DragEvent): void => { if (isFiles(e)) e.preventDefault() }
    const enter = (e: DragEvent): void => {
      if (!isFiles(e)) return
      winDepth++
      if (winDepth === 1) { setManual(true); setWinDrag(true) }
    }
    const leave = (e: DragEvent): void => {
      if (!isFiles(e)) return
      winDepth = Math.max(0, winDepth - 1)
      if (!winDepth) setWinDrag(false)
    }
    const end = (e: DragEvent): void => { block(e); winDepth = 0; setWinDrag(false) }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', block)
    window.addEventListener('drop', end)
    window.addEventListener('dragend', end)
    return () => {
      alive.current = false
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', end)
      window.removeEventListener('dragend', end)
    }
  }, [])

  // When a drag reveals the drop zone, make sure it's actually on screen.
  useEffect(() => {
    if (winDrag) dropRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [winDrag])

  const install = async (how: InstallHow, path?: string): Promise<void> => {
    if (busy || installing || (how === 'url' && !urlOk)) return
    setBusy(how); setError(null)
    try {
      const r = how === 'zip' ? await api.installPluginZip()
        : how === 'drop' ? await api.installPluginZip(path)
          : how === 'folder' ? await api.installPluginFolder()
            : await api.installPluginUrl(url.trim())
      if (!alive.current || !r) return // picker cancelled
      props.onPlugins(r.plugins)
      if (how === 'url') setUrl('')
      const p = r.installed
      app.setStatus(`${p.name} v${p.version} installed.`)
      if (p.status === 'running') { app.toast(`✓ ${p.name} installed.`); props.onReady(p) }
      else setError({ title: 'Couldn’t start this plugin', text: `${p.name} was installed but couldn’t start${p.error ? `: ${p.error}` : '.'}` })
    } catch (e) {
      if (alive.current) setError({ title: 'Couldn’t install this plugin', text: message(e) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const hasFiles = (e: React.DragEvent): boolean => e.dataTransfer.types.includes('Files')
  const onDragEnter = (e: React.DragEvent): void => { if (!hasFiles(e)) return; e.preventDefault(); depth.current++; if (!busy) setDrag(true) }
  const onDragOver = (e: React.DragEvent): void => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = busy ? 'none' : 'copy' }
  const onDragLeave = (e: React.DragEvent): void => { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDrag(false) }
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault(); depth.current = 0; setDrag(false)
    if (busy || installing) return
    const file = e.dataTransfer.files[0]
    if (!file) return
    if (!PLUGIN_FILE_RE.test(file.name)) {
      setError({ title: 'That isn’t a plugin file', text: `“${file.name}” can’t be installed. Drop a .avplugin or .zip plugin file instead.` })
      return
    }
    const path = api.getFilePath(file)
    if (!path) { setError({ title: 'Couldn’t read that file', text: 'ArgusView couldn’t find where this file is saved. Use Choose file instead.' }); return }
    void install('drop', path)
  }

  const browse = (): void => { api.browseCommunityPlugins().catch(e => setError({ title: 'Couldn’t open your browser', text: message(e) })) }

  /* ---- In-app community catalog ---- */
  const catalogReq = useRef(0)
  const loadCatalog = async (): Promise<void> => {
    const req = ++catalogReq.current
    setCatalog(c => ({ ...c, status: 'loading', error: '' }))
    try {
      const r = await api.communityCatalog()
      if (alive.current && req === catalogReq.current) setCatalog({ status: 'ok', data: r, error: '' })
    } catch (e) {
      if (alive.current && req === catalogReq.current) setCatalog(c => ({ ...c, status: 'error', error: message(e) }))
    }
  }
  useEffect(() => { if (enabled && catalog.status === 'idle') void loadCatalog() }, [enabled]) // eslint-disable-line react-hooks/exhaustive-deps
  // Once the catalog arrives in a focused flow, land the keyboard on search so typing just filters.
  useEffect(() => {
    if (props.autoFocus && catalog.status === 'ok' && !focusedOnce.current) { focusedOnce.current = true; searchRef.current?.focus() }
  }, [catalog.status, props.autoFocus])

  const enable = async (): Promise<void> => {
    setEnabling(true); setError(null)
    try {
      const next = await api.setPref('app', 'communityPluginsEnabled', true)
      if (alive.current) app.setPrefs(next)
    } catch (e) {
      if (alive.current) setError({ title: 'Couldn’t turn on community plugins', text: message(e) })
    } finally {
      if (alive.current) setEnabling(false)
    }
  }
  const disable = (): void => {
    catalogReq.current++
    api.setPref('app', 'communityPluginsEnabled', false)
      .then(next => {
        if (!alive.current) return
        app.setPrefs(next)
        setCatalog({ status: 'idle', data: null, error: '' })
        setQuery('')
      })
      .catch(e => { if (alive.current) setError({ title: 'Couldn’t update this setting', text: message(e) }) })
  }

  const installEntry = async (entry: CommunityPluginEntry, mode: 'install' | 'update'): Promise<void> => {
    if (busy || installing) return
    setInstalling({ id: entry.id, mode }); setError(null)
    try {
      const r = await api.installPluginUrl(entry.downloadUrl, entry.sha256)
      if (!alive.current) return
      props.onPlugins(r.plugins)
      const p = r.installed
      app.setStatus(`${p.name} v${p.version} ${mode === 'update' ? 'updated' : 'installed'}.`)
      if (p.status !== 'running') { setError({ title: 'Couldn’t start this plugin', text: `${p.name} was installed but couldn’t start${p.error ? `: ${p.error}` : '.'}` }); return }
      if (mode === 'update') app.toast(`✓ ${p.name} updated to v${p.version}.`)
      else { app.toast(`✓ ${p.name} installed.`); props.onReady(p) }
    } catch (e) {
      if (alive.current) setError({ title: mode === 'update' ? `Couldn’t update ${entry.name}` : `Couldn’t install ${entry.name}`, text: message(e) })
    } finally {
      if (alive.current) setInstalling(null)
    }
  }

  const entries = catalog.data?.plugins ?? []
  const q = query.trim().toLowerCase()
  const shown = q ? entries.filter(p => [p.name, p.brand ?? '', p.summary, p.author, ...p.tags].some(s => s.toLowerCase().includes(q))) : entries
  const anyBusy = !!busy || !!installing

  return (
    <div className="plugin-installer">
      {props.onCancel && <div className="installer-head">
        <div>
          <div className="installer-title">Install a plugin</div>
          <div className="installer-sub">Plugins add support for more camera brands.</div>
        </div>
        <Button className="small ghost" disabled={anyBusy} onClick={props.onCancel}>Cancel</Button>
      </div>}

      {!enabled ? (
        <section className="installer-hero" aria-labelledby="installer-hero-title">
          <span className="installer-hero-icon" aria-hidden="true"><Icon name="sparkles" size={24} /></span>
          <div className="installer-hero-body">
            <h4 id="installer-hero-title" className="installer-hero-title">Community plugins</h4>
            <p className="installer-hero-text">
              Browse free, independent connectors built by the community and install them in one click. Community plugins are third-party add-ons — not made by ArgusView.
            </p>
            <div className="installer-hero-actions">
              <Button primary className="installer-hero-btn" disabled={anyBusy || enabling} autoFocus={props.autoFocus} onClick={() => void enable()}>
                {enabling ? 'Turning on…' : 'Enable & browse plugins'}
              </Button>
            </div>
            <p className="installer-hero-note"><Icon name="shieldCheck" size={13} /> Every download is checked before it’s installed, and runs in its own isolated process.</p>
          </div>
        </section>
      ) : (
        <section className="catalog" aria-labelledby="catalog-title">
          <div className="catalog-head">
            <div className="catalog-heading">
              <h4 id="catalog-title" className="catalog-title"><Icon name="sparkles" size={16} /> Community plugins</h4>
              {catalog.status === 'ok' && <span className="catalog-count">{entries.length}</span>}
            </div>
            <div className="catalog-tools">
              <button type="button" className="catalog-tool" disabled={catalog.status === 'loading' || anyBusy} onClick={() => void loadCatalog()} title="Refresh the catalog" aria-label="Refresh the catalog">
                <Icon name="refresh" size={14} className={catalog.status === 'loading' ? 'spin' : undefined} />
                <span>Refresh</span>
              </button>
              <button type="button" className="link-btn catalog-web" onClick={browse} title="Open the community plugin directory in your browser">
                Web directory <Icon name="external" size={12} />
              </button>
            </div>
          </div>

          {entries.length > 0 && <label className="catalog-search">
            <Icon name="search" size={15} className="catalog-search-icon" />
            <input ref={searchRef} className="field" type="search" placeholder="Search by brand, feature or author…" aria-label="Search community plugins"
              spellCheck={false} autoComplete="off" value={query} onChange={e => setQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') } }} />
            {query && <button type="button" className="catalog-search-clear" aria-label="Clear search" onClick={() => { setQuery(''); searchRef.current?.focus() }}><Icon name="x" size={13} /></button>}
          </label>}

          {catalog.status === 'loading' && !catalog.data && <div className="catalog-list" aria-busy="true" aria-label="Loading community plugins">
            {[0, 1, 2].map(i => <div key={i} className="catalog-card skeleton" aria-hidden="true"><span className="sk sk-mono" /><span className="sk-lines"><span className="sk sk-l1" /><span className="sk sk-l2" /><span className="sk sk-l3" /></span></div>)}
          </div>}

          {catalog.status === 'error' && <div className="catalog-empty error" role="alert">
            <span className="catalog-empty-icon" aria-hidden="true"><Icon name="signal" size={20} /></span>
            <div className="catalog-empty-title">Couldn’t load community plugins</div>
            <div className="catalog-empty-text">{catalog.error || 'Check your internet connection and try again.'}</div>
            <div className="catalog-empty-actions">
              <Button className="small" primary onClick={() => void loadCatalog()}><Icon name="refresh" size={14} /> Retry</Button>
            </div>
          </div>}

          {catalog.status === 'ok' && entries.length === 0 && <div className="catalog-empty">
            <span className="catalog-empty-icon" aria-hidden="true"><Icon name="plug" size={20} /></span>
            <div className="catalog-empty-title">No community plugins yet</div>
            <div className="catalog-empty-text">Check back soon, or install a plugin file manually below.</div>
          </div>}

          {entries.length > 0 && catalog.status !== 'error' && (shown.length ? (
            <div className="catalog-list" role="list" aria-label="Community plugins">
              {shown.map(entry => {
                const existing = props.installed?.find(p => p.id === entry.id)
                const mine = installing?.id === entry.id
                const connectedCount = app.sources.filter(s => s.providerId === entry.id).length
                return <CatalogCard key={entry.id} entry={entry} existing={existing} connectedCount={connectedCount} busy={mine ? installing!.mode : ''} disabled={anyBusy && !mine}
                  onInstall={() => void installEntry(entry, 'install')} onUpdate={() => void installEntry(entry, 'update')}
                  onOpen={() => existing && props.onReady(existing)} />
              })}
            </div>
          ) : (
            <div className="catalog-empty compact">
              <div className="catalog-empty-title">No matches for “{query.trim()}”</div>
              <div className="catalog-empty-text">Try a brand name or a feature like “doorbell”.</div>
            </div>
          ))}

          <div className="catalog-foot">
            <span><Icon name="info" size={12} /> Third-party add-ons — not made by ArgusView.</span>
            <button type="button" className="link-btn catalog-disable" disabled={anyBusy} onClick={disable}>Disable community catalog</button>
          </div>
        </section>
      )}

      <div className={`installer-manual${manual ? ' open' : ''}`}>
        <button type="button" className="installer-manual-toggle" aria-expanded={manual} aria-controls="installer-manual-body" onClick={() => setManual(v => !v)}>
          <Icon name="chevronRight" size={14} className="installer-manual-caret" />
          <span>Already have a plugin file or link? <b>Install manually</b></span>
        </button>
        {manual && <div id="installer-manual-body" className="installer-manual-body">
          <div ref={dropRef} className={`plugin-drop${drag ? ' over' : winDrag ? ' armed' : ''}${busy ? ' busy' : ''}`} role="group" aria-label="Drop a .avplugin or .zip plugin file here"
            onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
            <span className="plugin-drop-icon" aria-hidden="true"><Icon name={busy === 'drop' || busy === 'zip' ? 'zip' : 'upload'} size={24} /></span>
            <div className="plugin-drop-title">
              {busy === 'drop' || busy === 'zip' ? 'Installing plugin…' : drag ? 'Release to install' : winDrag ? 'Drop your plugin file here' : <>Drag &amp; drop a <b>.avplugin</b> or <b>.zip</b> file here</>}
            </div>
            <div className="plugin-drop-actions">
              <Button disabled={anyBusy} onClick={() => void install('zip')}><Icon name="zip" size={15} /> Choose file…</Button>
              <button type="button" className="link-btn" disabled={anyBusy} onClick={() => void install('folder')} title="For plugin developers: install an unpacked plugin folder">
                <Icon name="folder" size={13} /> Import folder
              </button>
            </div>
          </div>

          <div className="installer-or"><span>or paste a plugin link</span></div>
          <div className="plugin-install-bar">
            <input className={`field mono${url.trim() && !urlOk ? ' invalid' : ''}`} placeholder="https://…/plugin.avplugin"
              aria-label="Plugin download link" spellCheck={false} autoComplete="off" value={url} disabled={anyBusy}
              onChange={e => { setUrl(e.target.value); setError(null) }} onKeyDown={e => { if (e.key === 'Enter') { e.stopPropagation(); void install('url') } }} />
            <Button primary disabled={!urlOk || anyBusy} onClick={() => void install('url')}>{busy === 'url' ? 'Installing…' : 'Install'}</Button>
          </div>
          {url.trim() && !urlOk && <div className="field-error">Use a secure https:// link to the plugin’s .avplugin or .zip file.</div>}
        </div>}
      </div>

      {anyBusy && <Progress />}
      {error && <ErrorBanner title={error.title} text={error.text} />}
      <Hint><Icon name="lock" size={13} className="hint-icon" /> Plugins run in their own isolated process. Any sign-in you give them stays encrypted on this PC.</Hint>
    </div>
  )
}

/** One community catalog entry, with a smart action: Install & Sign In / Update / Sign in. */
function isNewerSemver(candidate: string, current: string): boolean {
  const parse = (v: string): [number, number, number] => {
    const parts = v.replace(/^v/i, '').split(/[-+]/)[0].split('.').map(n => Number.parseInt(n, 10) || 0)
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
  }
  const a = parse(candidate), b = parse(current)
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return false
}

function CatalogCard(props: {
  entry: CommunityPluginEntry
  existing?: InstalledPluginInfo
  /** Accounts already connected through this plugin. */
  connectedCount: number
  busy: '' | 'install' | 'update'
  disabled: boolean
  onInstall: () => void
  onUpdate: () => void
  onOpen: () => void
}): React.JSX.Element {
  const { entry: e, existing } = props
  const running = existing?.status === 'running'
  const outdated = !!existing && running && isNewerSemver(e.version, existing.version)
  const ready = !!existing && running && !outdated
  const titleId = `catalog-${e.id.replace(/[^a-z0-9_-]/gi, '-')}`
  const connected = ready && props.connectedCount > 0
  const action = props.busy === 'install' ? <Button primary className="small catalog-action" disabled>Installing…</Button>
    : props.busy === 'update' ? <Button primary className="small catalog-action" disabled>Updating…</Button>
      : outdated ? <Button primary className="small catalog-action" disabled={props.disabled} onClick={props.onUpdate} title={`Installed: v${existing!.version}`}><Icon name="download" size={14} /> Update to v{e.version}</Button>
        : connected ? <Button className="small catalog-action add-another" disabled={props.disabled} onClick={props.onOpen} title="Already signed in — click to add another account">+ Add account</Button>
        : ready ? <Button className="small catalog-action" disabled={props.disabled} onClick={props.onOpen}>{existing!.setupSchema.length ? 'Sign in' : 'Open'} <Icon name="chevronRight" size={13} /></Button>
          : <Button primary className="small catalog-action" disabled={props.disabled} onClick={props.onInstall}>{existing ? 'Reinstall' : 'Install & Sign In'}</Button>
  return (
    <article role="listitem" className={`catalog-card${props.busy ? ' busy' : ''}${ready ? ' installed' : ''}${connected ? ' connected' : ''}`} aria-labelledby={titleId} aria-busy={!!props.busy || undefined}>
      <BrandMark name={e.brand || e.name} />
      <div className="catalog-card-body">
        <div className="catalog-card-top">
          <h5 id={titleId} className="catalog-card-name">{e.name}</h5>
          <span className="catalog-pill version">v{e.version}</span>
          {e.unofficial && <span className="catalog-pill unofficial" title="Built independently — not affiliated with or endorsed by the camera maker.">Unofficial</span>}
          {connected
            ? <span className="catalog-pill connected" title={`${plural(props.connectedCount, 'account')} connected on this PC`}><span className="source-dot" aria-hidden="true" /> Connected · {plural(props.connectedCount, 'account')}</span>
            : ready && <span className="catalog-pill installed"><Icon name="check" size={11} strokeWidth={2.4} /> Installed</span>}
          {outdated && <span className="catalog-pill update">Update available</span>}
        </div>
        <div className="catalog-card-author">by {e.author}{e.repoUrl && <> · <span className="mono catalog-card-repo" title={e.repoUrl}>{e.repoUrl.replace(/^https?:\/\//i, '')}</span></>}</div>
        {e.summary && <p className="catalog-card-summary">{e.summary}</p>}
        {e.tags.length > 0 && <div className="catalog-tags">{e.tags.slice(0, 6).map(t => <span key={t} className="catalog-tag">{t}</span>)}</div>}
      </div>
      <div className="catalog-card-action">{action}</div>
    </article>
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
  const busyRef = useRef(busy)
  const alive = useRef(true)
  stepRef.current = step
  busyRef.current = busy
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (stepRef.current === 'mfa' || busyRef.current) api.cancelSourceAuth().catch(() => {})
    }
  }, [])

  const val = (name: string): string => values[name] ?? ''
  const problems = fields.map(f => fieldInvalid(f, val(f.name)))
  const canSubmit = !busy && (step === 'login' ? problems.every(p => !p) : /^[0-9]{4,10}$/.test(code.trim()))
  // Clearing a secret also forgets it was touched, so "required" doesn't flash red before the user types again.
  const clearSecrets = (): void => {
    const secret = (k: string): boolean => fields.some(f => f.name === k && isSecret(f))
    setValues(v => Object.fromEntries(Object.entries(v).filter(([k]) => !secret(k))))
    setTouched(t => Object.fromEntries(Object.entries(t).filter(([k]) => !secret(k))))
  }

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
      if (!alive.current) {
        if (result.status === 'mfa_required') api.cancelSourceAuth().catch(() => {})
        return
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
      if (!alive.current) return
      const errText = message(e)
      clearSecrets(); setCode(''); setBusy(false); setFailed(true)
      setStatus(errText)
      if (step === 'mfa' && /start .*again|expired|rate limit|session or challenge rejected/i.test(errText)) setStep('login')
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
        {step === 'mfa' && (
          <Button disabled={busy} onClick={() => { api.cancelSourceAuth().catch(() => {}); setCode(''); setFailed(false); setStatus(''); setStep('login') }}>Start over</Button>
        )}
      </div>
      <Hint><Icon name="lock" size={13} className="hint-icon" /> Your {plugin.name} sign-in is encrypted on this PC and only used to load your cameras.</Hint>
    </div>
  )
}

/* ---------------- Stream URL ---------------- */

export function ProbeBanner(props: { result: StreamProbeResult }): React.JSX.Element {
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
  const [audioTouched, setAudioTouched] = useState(false)
  const [probe, setProbe] = useState<StreamProbeResult | null>(null)
  const [busy, setBusy] = useState<'' | 'test' | 'add'>('')
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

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
      if (!alive.current) return
      setProbe(r)
      if (r.ok && !audioTouched && typeof r.hasAudio === 'boolean') setAudio(r.hasAudio)
    } catch (e) { if (alive.current) setError(message(e)) } finally { if (alive.current) setBusy('') }
  }
  const add = async (): Promise<void> => {
    if (!ready) return
    setBusy('add'); setError('')
    try {
      const res = await api.addRtspCamera(input())
      if (!alive.current) return
      setPassword('')
      app.setAllCameras(res.cameras)
      void app.refreshSources()
      app.setStatus(`${res.source.label} added to your dashboard.`)
      props.onConnected(res.source.label, camerasFor(res) || 1)
    } catch (e) { if (alive.current) { setError(message(e)); setBusy('') } }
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
        <Toggle label="Sound" checked={audio} disabled={!!busy} onChange={v => { setAudioTouched(true); setAudio(v) }}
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
  const [group, setGroup] = useState('')
  const [info, setInfo] = useState<OnvifInspectResult | null>(null)
  const [busy, setBusy] = useState<'' | 'check' | 'add'>('')
  const [error, setError] = useState('')
  const target = (picked || manual).trim()
  const pickedDevice = devices?.find(d => d.xaddr === picked)
  const alive = useRef(true)
  const manualRef = useRef(manual)
  const autoNameRef = useRef('')
  manualRef.current = manual
  useEffect(() => { alive.current = true; void scan(); return () => { alive.current = false } }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (d: OnvifDiscoveredDevice): void => {
    setPicked(d.xaddr); setManual(''); setInfo(null); setError('')
    setName(n => (!n.trim() || n === autoNameRef.current ? d.name : n))
    autoNameRef.current = d.name
  }
  const scan = async (): Promise<void> => {
    setScanning(true); setError('')
    try {
      const found = await api.discoverOnvif()
      if (!alive.current) return
      setDevices(found)
      setPicked(prev => (prev && found.some(d => d.xaddr === prev) ? prev : ''))
      if (found.length === 1 && !manualRef.current.trim()) choose(found[0])
    } catch (e) { if (alive.current) { setError(message(e)); setDevices([]) } } finally { if (alive.current) setScanning(false) }
  }
  const typeManual = (v: string): void => { setManual(v); setPicked(''); setInfo(null); setError('') }
  const editCred = (fn: (v: string) => void) => (v: string): void => { fn(v); setInfo(null) }

  const preview = async (): Promise<void> => {
    if (!target || busy) return
    setBusy('check'); setError(''); setInfo(null)
    try {
      const r = await api.inspectOnvif(target, username.trim(), password)
      if (!alive.current) return
      setInfo(r)
      if (!name.trim() || name === autoNameRef.current || name === pickedDevice?.name) {
        setName(r.name)
        autoNameRef.current = r.name
      }
    } catch (e) { if (alive.current) setError(message(e)) } finally { if (alive.current) setBusy('') }
  }
  const add = async (): Promise<void> => {
    if (!target || busy) return
    setBusy('add'); setError('')
    try {
      const res = await api.addOnvifCamera({ xaddr: info?.xaddr ?? target, name: name.trim() || undefined, username: username.trim() || undefined, password: password || undefined, groupLabel: group.trim() || undefined })
      if (!alive.current) return
      setUsername(''); setPassword('')
      app.setAllCameras(res.cameras)
      void app.refreshSources()
      app.setStatus(`${res.source.label} added to your dashboard.`)
      props.onConnected(res.source.label, camerasFor(res) || 1)
    } catch (e) { if (alive.current) { setError(message(e)); setBusy('') } }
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
        <MoreOptions label="Group">
          <label className="source-field">
            <span>Group <em>(optional — e.g. Home, Shop)</em></span>
            <input className="field" placeholder="Home" maxLength={40} spellCheck={false} value={group} disabled={!!busy} onChange={e => setGroup(e.target.value)} />
          </label>
        </MoreOptions>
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

export const HUBS: { id: BridgeKind; label: string; url: string; name: string }[] = [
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
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const meta = HUBS.find(k => k.id === kind)!
  const ha = kind === 'homeassistant'
  const urlOk = HTTP_RE.test(baseUrl.trim())
  const portText = rtspPort.trim()
  const portOk = ha || !portText || (/^\d{1,5}$/.test(portText) && Number(portText) >= 1 && Number(portText) <= 65535)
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
    try {
      const r = await api.inspectBridge(input())
      if (alive.current) setFound(r)
    } catch (e) { if (alive.current) setError(message(e)) } finally { if (alive.current) setBusy('') }
  }
  const add = async (): Promise<void> => {
    if (!ready) return
    setBusy('add'); setError('')
    try {
      const res = await api.addBridge(input())
      if (!alive.current) return
      setPassword(''); setToken('')
      app.setAllCameras(res.cameras)
      void app.refreshSources()
      const added = camerasFor(res)
      app.setStatus(`${res.source.label} connected${added ? ` · ${plural(added, 'camera')} ready` : ''}.`)
      props.onConnected(res.source.label, added)
    } catch (e) { if (alive.current) { setError(message(e)); setBusy('') } }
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
            description="Streams live video over WebRTC while keeping smart detection and instant rewind working." />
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
