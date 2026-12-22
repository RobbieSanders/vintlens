import { api, message } from '../../api'
import { Hint, Toggle } from '../../components/ui'
import { bool, num, useApp } from '../../state'
import { SegmentRow, SettingRow, SettingsCard, type Kit } from './kit'

export function PlaybackSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const retention = num(kit.s, 'dvrRetentionMinutes', 5)
  const keepKey = typeof app.prefs.app.keepConnected === 'string' ? app.prefs.app.keepConnected : ''
  const continuousCameras = app.allCameras.filter(c => c.capabilities.continuousStream)
  const keepCamera = continuousCameras.find(c => c.key === keepKey) ?? null
  const keepName = keepCamera?.name ?? 'Off'
  const patrol = num(app.prefs.layout, 'patrolSeconds', 0)
  return <>
    <SettingsCard icon="video" title="Watching live">
      {kit.toggleSecurity('Keep the screen on while watching', 'keepAwake', true)}
      {kit.toggleSecurity('Show controls on top of the video', 'floatingControls', false)}
      <Toggle label="Save memory" description="Shows one camera at a time on the dashboard. Helpful on older computers."
        checked={bool(kit.a, 'lowMemory', false)} onChange={v => { kit.set('alerts', 'lowMemory', v); app.setGridPage(0) }} />
      <SegmentRow title="Cycle through cameras" subtitle="Automatically flips between cameras on the dashboard."
        value={patrol} options={[{ value: 0, label: 'Off' }, { value: 10, label: '10s' }, { value: 20, label: '20s' }, { value: 30, label: '30s' }, { value: 60, label: '60s' }]}
        onChange={v => kit.set('layout', 'patrolSeconds', v)} />
      <Toggle label="Reopen pop-out windows" description="Brings back any cameras you popped out the next time ArgusView opens."
        checked={bool(app.prefs.app, 'reopenPopouts', false)} onChange={v => kit.set('app', 'reopenPopouts', v)} />
    </SettingsCard>
    <SettingsCard icon="bolt" title="Faster start-up" description="Some cameras, like doorbells, take a few seconds to connect.">
      <SettingRow title="Keep a camera ready" subtitle="This camera stays connected so it opens instantly." value={keepName}
        onClick={() => kit.ask({ title: 'Keep which camera ready?', options: ['Off', ...continuousCameras.map(c => c.name)], selected: keepName,
          apply: (_v, i) => kit.set('app', 'keepConnected', i === 0 ? '' : continuousCameras[i - 1].key) })} />
      {keepCamera && (
        <Toggle label="Also keep it ready in the background" description="Makes alert popups for this camera show video right away."
          checked={bool(app.prefs.app, 'keepConnectedBackground', false)} onChange={v => kit.set('app', 'keepConnectedBackground', v)} />
      )}
    </SettingsCard>
    <SettingsCard icon="battery" title="Battery & on-demand cameras" description="Battery doorbells and cloud cameras show a fresh snapshot on the dashboard and stream only when you wake them.">
      <SegmentRow title="Go back to sleep after" subtitle="Live video stops on its own after this long. Motion and doorbell alerts wake the camera automatically."
        value={Math.max(30, num(app.prefs.app, 'onDemandSleepSeconds', 120))}
        options={[{ value: 60, label: '1 minute' }, { value: 120, label: '2 minutes (Recommended)' }, { value: 300, label: '5 minutes' }, { value: 600, label: '10 minutes' }]}
        onChange={v => kit.set('app', 'onDemandSleepSeconds', v)} />
      <Hint>Short live sessions preserve camera battery life and avoid cloud rate limits. Snapshots refresh about once a minute while ArgusView is visible.</Hint>
    </SettingsCard>
    <SettingsCard icon="rewind" title="Instant rewind" description="Turn on rewind from any single-camera view to scroll back through recent video.">
      <SegmentRow title="How far back" value={retention}
        options={[5, 10, 15, 30, 60].map(m => ({ value: m, label: `${m} min` }))}
        onChange={v => kit.set('security', 'dvrRetentionMinutes', v)} />
      <Hint>Rewind video is muted and is cleared when you leave the camera, unless you save a clip.</Hint>
    </SettingsCard>
    <SettingsCard icon="wrench" title="Fix video problems" description="ArgusView tests each camera’s HD video and switches to a safer mode on its own if needed.">
      <Toggle label="Compatibility mode for all cameras" description="Try this if video is black, frozen or won’t play. Uses a bit more computer power."
        checked={bool(app.prefs.app, 'transcodeVideo', false)} onChange={v => kit.set('app', 'transcodeVideo', v)} />
      <SettingRow title="Re-test HD video" subtitle="Forget earlier fixes and check every camera’s HD video again." value="Re-test"
        onClick={() => { void api.clearStreamFixes().then(() => app.toast('HD video will be re-tested on every camera in the background.'), e => app.setStatus(message(e))) }} />
    </SettingsCard>
  </>
}
