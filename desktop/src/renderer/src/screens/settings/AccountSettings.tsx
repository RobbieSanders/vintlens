import { useEffect, useState } from 'react'
import { api, message, type UpdateStatus } from '../../api'
import { Button, ConfirmDialog, Hint, Section } from '../../components/ui'
import { useApp } from '../../state'
import { MoreOptions, SettingsCard, type Kit } from './kit'

export function AccountSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const [sessionUntil, setSessionUntil] = useState(0)
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<UpdateStatus | null>(app.update)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    api.accessState().then(s => setSessionUntil(s.sessionUntil), () => {})
    api.version().then(setVersion, () => {})
    api.updateStatus().then(setUpdate, () => {})
  }, [])
  useEffect(() => { if (app.update) setUpdate(app.update) }, [app.update])
  const days = Math.max(1, Math.ceil((sessionUntil - Date.now()) / 86400000))
  return <>
    <SettingsCard icon="👤" title="Vivint sign-in" description="VintLens stays signed in to your Vivint account for 30 days at a time.">
      <div className="summary">{days <= 3 ? '⚠️ ' : ''}You’ll need to sign in again in {days} day{days === 1 ? '' : 's'}.</div>
      <Hint>Signing in again now resets the 30 days. Your PIN, cameras and settings are kept.</Hint>
      <div className="action-row">
        <Button primary={days <= 3} onClick={() => app.go({ name: 'renew', step: 'login', message: '', returnTo: 'settings' })}>Sign in again now</Button>
        <Button className="danger" onClick={() => setConfirm(true)}>Sign out</Button>
      </div>
    </SettingsCard>
    <SettingsCard icon="⬆️" title="Updates">
      <div className="hint">{update?.detail ?? 'Checking for updates…'}</div>
      {update && update.state !== 'not-configured' && <div className="action-row">
        <Button disabled={update.state === 'checking' || update.state === 'downloading'} onClick={() => { void api.checkUpdates().then(setUpdate) }}>
          {update.state === 'checking' ? 'Checking…' : update.state === 'downloading' ? `Downloading ${update.version}${typeof update.percent === 'number' ? ` (${update.percent}%)` : ''}…` : 'Check for updates'}
        </Button>
        {update.state === 'available' && <Button className="update-btn" onClick={() => { void api.downloadUpdate().then(setUpdate) }}>Download VintLens {update.version}</Button>}
        {update.state === 'ready' && <Button className="update-btn" onClick={() => void api.installUpdate()}>Restart and update to {update.version}</Button>}
      </div>}
    </SettingsCard>
    <SettingsCard icon="ℹ️" title="About VintLens">
      <About version={version} onLicenses={() => { void api.licenses().then(body => kit.showText('License notices', body)) }} />
    </SettingsCard>
    {confirm && <ConfirmDialog title="Sign out of VintLens?" confirm="Sign out"
      message="VintLens will stop watching your cameras, and you’ll need your Vivint password and a verification code to sign back in. Your Vivint account itself isn’t changed."
      onClose={() => setConfirm(false)}
      onConfirm={() => { setConfirm(false); api.signOut().then(() => { app.setAllCameras([]); app.go({ name: 'login', message: 'Signed out.' }) }, e => app.setStatus(message(e))) }} />}
  </>
}

function About(props: { version: string; onLicenses: () => void }): React.JSX.Element {
  return <>
    <div style={{ fontSize: 18, fontWeight: 600, margin: '2px 4px' }}>VintLens for Windows · Version {props.version}</div>
    <Section>Developer</Section>
    <div className="about">@1TickRob · Independent software developer<br />A community project built for convenient viewing of authorized home cameras.</div>
    <div className="about" style={{ color: 'var(--accent)' }}>X / Twitter: @1TickRob</div>
    <Section>Free & unofficial</Section>
    <div className="about">Provided free of charge. This independent project is not affiliated with, endorsed by, or supported by Vivint or its affiliates. Vivint and other third-party names belong to their respective owners. Use only accounts and cameras you are authorized to access, and follow applicable laws, privacy obligations and service terms.</div>
    <MoreOptions label="Privacy, legal & open-source notices">
    <Section>Safety & disclaimer</Section>
    <div className="about">Experimental software provided AS IS and AS AVAILABLE, without warranties, including fitness for a particular purpose, reliability, availability or noninfringement. To the extent permitted by law, the authors and contributors disclaim liability for losses arising from use or inability to use this software. Nothing excludes liability that cannot lawfully be excluded. Do not rely on this app for emergency response, alarm monitoring, or critical security decisions. Use the official Vivint app and monitoring service. Alerts, playback availability and compatibility are not guaranteed.</div>
    <Section>Privacy</Section>
    <div className="about">Your account and compatible camera inventory are retrieved from Vivint. Account session tokens are stored locally, encrypted with Windows data protection for your user account. Your Vivint password is not persisted, and camera passwords are never placed on program command lines. Live video uses local network streams; this app has no developer-operated analytics or video upload service. Camera names and layout preferences remain on your computer. Anyone with access to your Windows account may view cameras according to your PIN settings. Sign out to remove the stored session.</div>
    <Section>Open-source acknowledgments</Section>
    <div className="about">vivintpy (Nathan Spencer), MIT. Electron, MIT. FFmpeg (LGPL or GPL depending on build). hls.js, Apache 2.0. ONNX Runtime, MIT. D-FINE (USTC), Apache 2.0. YOLOX-s (Megvii), Apache 2.0. gRPC for Node.js, Apache 2.0. React, MIT. All third-party license rights remain intact.</div>
    <div className="action-row">
      <Button className="small" onClick={props.onLicenses}>Full license notices</Button>
    </div>
    </MoreOptions>
  </>
}
