import { api, message } from '../../api'
import { Hint, Section, Toggle } from '../../components/ui'
import { bool, num, useApp } from '../../state'
import { SettingRow, SettingsCard, type Kit } from './kit'

export function PlaybackSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const retention = num(kit.s, 'dvrRetentionMinutes', 5)
  const keepKey = typeof app.prefs.app.keepConnected === 'string' ? app.prefs.app.keepConnected : ''
  const keepName = app.allCameras.find(c => c.key === keepKey)?.name ?? 'Off'
  return <>
    <SettingsCard>
      <Section>Live viewing</Section>
      {kit.toggleSecurity('Keep screen awake on live cameras', 'keepAwake', true)}
      {kit.toggleSecurity('Float controls over video', 'floatingControls', false)}
      <Toggle label="Low-memory mode (single camera dashboard)" checked={bool(kit.a, 'lowMemory', false)} onChange={v => { kit.set('alerts', 'lowMemory', v); app.setGridPage(0) }} />
      <SettingRow title="Keep one camera connected" subtitle="Keeps a slow-starting camera (like a doorbell or driveway) warm while VintLens is open." value={keepName}
        onClick={() => kit.ask({ title: 'Keep a camera connected', options: ['Off', ...app.allCameras.map(c => c.name)], selected: keepName,
          apply: (_v, i) => kit.set('app', 'keepConnected', i === 0 ? '' : app.allCameras[i - 1].key) })} />
      {keepKey && (
        <Toggle label="Also keep warm in background for instant alert popups" checked={bool(app.prefs.app, 'keepConnectedBackground', false)}
          onChange={v => kit.set('app', 'keepConnectedBackground', v)} />
      )}
      <Toggle label="Reopen saved pop-out windows when VintLens opens" checked={bool(app.prefs.app, 'reopenPopouts', false)}
        onChange={v => kit.set('app', 'reopenPopouts', v)} />
      <SettingRow title="Camera Patrol (auto-cycle)" subtitle="Automatically rotates dashboard pages or Spotlight cameras."
        value={num(app.prefs.layout, 'patrolSeconds', 0) > 0 ? `Every ${num(app.prefs.layout, 'patrolSeconds', 0)}s` : 'Off'}
        onClick={() => kit.ask({ title: 'Camera Patrol interval', options: ['Off', 'Every 10 seconds', 'Every 20 seconds', 'Every 30 seconds', 'Every 60 seconds'],
          selected: num(app.prefs.layout, 'patrolSeconds', 0) > 0 ? `Every ${num(app.prefs.layout, 'patrolSeconds', 0)} seconds` : 'Off',
          apply: (_v, i) => kit.set('layout', 'patrolSeconds', [0, 10, 20, 30, 60][i]) })} />
    </SettingsCard>
    <SettingsCard>
      <Section>Local DVR</Section>
      <SettingRow title="Rewind buffer length" subtitle="How much recent footage to keep while DVR is turned on for a camera." value={`${retention} minutes`}
        onClick={() => kit.ask({ title: 'Local DVR retention', options: ['5 minutes', '10 minutes', '15 minutes', '30 minutes', '60 minutes'], selected: `${retention} minutes`,
          apply: (_v, i) => kit.set('security', 'dvrRetentionMinutes', [5, 10, 15, 30, 60][i]) })} />
      <Hint>Enable DVR from any single-camera view. Buffered playback is muted and clears when you leave the camera unless you export a clip.</Hint>
    </SettingsCard>
    <SettingsCard>
      <Section>Video compatibility</Section>
      <Toggle label="Convert all cameras to standard H.264" checked={bool(app.prefs.app, 'transcodeVideo', false)} onChange={v => kit.set('app', 'transcodeVideo', v)} />
      <SettingRow title="Recheck HD on all cameras" subtitle="Clears saved per-camera fixes and tests HD streams again in the background." value="Reset"
        onClick={() => { void api.clearStreamFixes().then(() => app.toast('HD will be checked again on every camera in the background.'), e => app.setStatus(message(e))) }} />
      <Hint>VintLens checks each camera’s HD stream in the background. Streams that need software/GPU decoding switch to compatibility playback automatically, and choppy or broken HD streams are hidden for 30 days.</Hint>
    </SettingsCard>
  </>
}
