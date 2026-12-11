import { api, message } from '../../api'
import { Button, Hint, Section, Toggle } from '../../components/ui'
import { bool, num, useApp } from '../../state'
import type { Kit } from './kit'

export function PlaybackSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const retention = num(kit.s, 'dvrRetentionMinutes', 5)
  const keepKey = typeof app.prefs.app.keepConnected === 'string' ? app.prefs.app.keepConnected : ''
  const keepName = app.allCameras.find(c => c.key === keepKey)?.name ?? 'Off'
  return <>
    <Section>Live viewing</Section>
    {kit.toggleSecurity('Keep screen awake on live cameras', 'keepAwake', true)}
    {kit.toggleSecurity('Float controls over video', 'floatingControls', false)}
    <Toggle label="Low-memory mode (single camera dashboard)" checked={bool(kit.a, 'lowMemory', false)} onChange={v => { kit.set('alerts', 'lowMemory', v); app.setGridPage(0) }} />
    <Toggle label="Video compatibility mode (convert camera video)" checked={bool(app.prefs.app, 'transcodeVideo', false)} onChange={v => kit.set('app', 'transcodeVideo', v)} />
    <Button className="block" onClick={() => kit.ask({ title: 'Keep a camera connected', options: ['Off', ...app.allCameras.map(c => c.name)], selected: keepName,
      apply: (_v, i) => kit.set('app', 'keepConnected', i === 0 ? '' : app.allCameras[i - 1].key) })}>Keep connected: {keepName}</Button>
    <Hint>Keeps one camera's video connection open while VintLens is on screen, so a slow-starting camera such as a doorbell appears almost instantly. It uses one of your Vivint system's video connections and a little network bandwidth; it closes when VintLens is minimized, hidden or locked.</Hint>
    <Button className="block" onClick={() => { void api.clearStreamFixes().then(() => app.toast('HD will be checked again on every camera in the background.'), e => app.setStatus(message(e))) }}>Check HD on all cameras again</Button>
    <Hint>VintLens checks each camera's HD in the background, one camera at a time while you aren't watching it. HD that plays normally is offered as usual, HD the normal player can't show uses TV-style playback, and HD that doesn't play, or is choppy (under 8 pictures per second or freezing), is hidden. Results are kept for 30 days; check again after a camera firmware update or Wi-Fi change.</Hint>
    <Hint>Float controls places controls over the video instead of below it. Compatibility mode converts camera video to H.264 when this computer cannot decode the camera format directly; it uses more CPU and is turned on automatically when needed.</Hint>
    <Section>Local DVR</Section>
    <Button className="block" onClick={() => kit.ask({ title: 'Local DVR retention', options: ['5 minutes', '10 minutes', '15 minutes', '30 minutes', '60 minutes'], selected: `${retention} minutes`,
      apply: (_v, i) => kit.set('security', 'dvrRetentionMinutes', [5, 10, 15, 30, 60][i]) })}>Rewind retention: {retention} minutes</Button>
    <Hint>Enable DVR from a camera page. Buffered live viewing is muted and delayed. Local footage clears when leaving the camera unless you save a clip.</Hint>
  </>
}
