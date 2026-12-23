import { useEffect, useRef, useState } from 'react'
import { api, message, type UpdateStatus } from '../../api'
import { Button, ConfirmDialog, Hint, Section } from '../../components/ui'
import { useApp } from '../../state'
import { MoreOptions, SettingsCard, type Kit } from './kit'

export function AccountSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<UpdateStatus | null>(app.update)
  const [confirm, setConfirm] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    api.version().then(v => { if (alive.current) setVersion(v) }, () => {})
    api.updateStatus().then(u => { if (alive.current) setUpdate(u) }, () => {})
    return () => { alive.current = false }
  }, [])
  useEffect(() => { if (app.update) setUpdate(app.update) }, [app.update])
  const due = app.sources.filter(s => s.status !== 'connected').length
  return <>
    <SettingsCard icon="signal" title="Camera sources" description="RTSP streams, ONVIF cameras, stream bridges and connector plugins are managed in one place.">
      <div className="summary">{app.sources.length
        ? `${app.sources.length} source${app.sources.length === 1 ? '' : 's'} connected${due ? ` · ${due} need${due === 1 ? 's' : ''} attention` : ''}.`
        : 'No camera sources connected yet.'}</div>
      <div className="action-row">
        <Button primary={due > 0 || app.sources.length === 0} onClick={() => { app.setStatus(''); app.setSettingsCategory('Sources') }}>Manage camera sources  ›</Button>
      </div>
    </SettingsCard>
    <SettingsCard icon="trash" title="Reset app & PIN" description="Start fresh on this PC.">
      <Hint>Clears your local PIN and removes every saved camera source from this PC. Your cameras and camera accounts themselves aren’t changed.</Hint>
      <div className="action-row">
        <Button className="danger" onClick={() => setConfirm(true)}>Reset app…</Button>
      </div>
    </SettingsCard>
    <SettingsCard icon="download" title="Updates">
      <div className="hint">{update?.detail ?? 'Checking for updates…'}</div>
      {update && update.state !== 'not-configured' && <div className="action-row">
        <Button disabled={update.state === 'checking' || update.state === 'downloading'} onClick={() => { void api.checkUpdates().then(u => { if (alive.current) setUpdate(u) }, () => {}) }}>
          {update.state === 'checking' ? 'Checking…' : update.state === 'downloading' ? `Downloading ${update.version}${typeof update.percent === 'number' ? ` (${update.percent}%)` : ''}…` : 'Check for updates'}
        </Button>
        {update.state === 'available' && <Button className="update-btn" onClick={() => { void api.downloadUpdate().then(u => { if (alive.current) setUpdate(u) }, () => {}) }}>Download ArgusView {update.version}</Button>}
        {update.state === 'ready' && <Button className="update-btn" onClick={() => void api.installUpdate().catch(() => {})}>Restart and update to {update.version}</Button>}
      </div>}
    </SettingsCard>
    <SettingsCard icon="info" title="About ArgusView">
      <About version={version} onLicenses={() => { void api.licenses().then(body => { if (alive.current) kit.showText('License notices', body) }, e => app.setStatus(message(e))) }} />
    </SettingsCard>
    {confirm && <ConfirmDialog title="Reset ArgusView on this PC?" confirm="Reset app"
      message="ArgusView will stop watching your cameras, clear your local PIN and remove every saved camera source from this PC. You’ll create a new PIN and can add sources again. Your cameras and camera accounts themselves aren’t changed."
      onClose={() => setConfirm(false)}
      onConfirm={() => {
        setConfirm(false)
        api.signOut().then(() => {
          if (!alive.current) return
          app.setAllCameras([]); app.setSources([])
          app.go({ name: 'setupPin', first: null, message: 'App reset. Create a new PIN.' })
        }, e => { if (alive.current) app.setStatus(message(e)) })
      }} />}
  </>
}

function About(props: { version: string; onLicenses: () => void }): React.JSX.Element {
  return <>
    <div style={{ fontSize: 18, fontWeight: 600, margin: '2px 4px' }}>ArgusView for Windows · Version {props.version}</div>
    <Section>Developer</Section>
    <div className="about">@1TickRob · Independent software developer<br />Universal, open-standard camera viewer for the home and small-business cameras you’re authorized to access.</div>
    <div className="about" style={{ color: 'var(--accent)' }}>X / Twitter: @1TickRob</div>
    <Section>Free & unofficial</Section>
    <div className="about">Provided free of charge. ArgusView is independent software and is not affiliated with, endorsed by, or supported by any camera manufacturer or service provider. Third-party names belong to their respective owners. Connector plugins are made and maintained by their own authors. Use only accounts and cameras you are authorized to access, and follow applicable laws, privacy obligations and service terms.</div>
    <MoreOptions label="Privacy, legal & open-source notices">
    <Section>Safety & disclaimer</Section>
    <div className="about">Experimental software provided AS IS and AS AVAILABLE, without warranties, including fitness for a particular purpose, reliability, availability or noninfringement. To the extent permitted by law, the authors and contributors disclaim liability for losses arising from use or inability to use this software. Nothing excludes liability that cannot lawfully be excluded. Do not rely on this app for emergency response, alarm monitoring, or critical security decisions. Use your camera or security provider’s official app and monitoring service. Alerts, playback availability and compatibility are not guaranteed.</div>
    <Section>Privacy</Section>
    <div className="about">Cameras are reached directly over RTSP, ONVIF or your own stream bridge, or through connector plugins you choose to install. Stream credentials and plugin session tokens are stored locally, encrypted with Windows data protection for your user account. Account passwords used to sign in through a connector are not persisted, and camera passwords are never placed on program command lines. Live video uses local network streams; this app has no developer-operated analytics or video upload service. Camera names and layout preferences remain on your computer. Anyone with access to your Windows account may view cameras according to your PIN settings. Remove a camera source, or reset the app, to delete its stored session.</div>
    <Section>Open-source acknowledgments</Section>
    <div className="about">Electron, MIT. FFmpeg (LGPL or GPL depending on build). hls.js, Apache 2.0. ONNX Runtime, MIT. D-FINE (USTC), Apache 2.0. YOLOX-s (Megvii), Apache 2.0. React, MIT. All third-party license rights remain intact.</div>
    <div className="action-row">
      <Button className="small" onClick={props.onLicenses}>Full license notices</Button>
    </div>
    </MoreOptions>
  </>
}
