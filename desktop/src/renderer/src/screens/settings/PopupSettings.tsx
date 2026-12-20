import { api } from '../../api'
import { Button, Hint, Section } from '../../components/ui'
import { durationLabel, num, useApp } from '../../state'
import { LIVE, RECORDING, SNAPSHOT, TEXT, previewLabel, previewMode, type Kit } from './kit'
import { testNotification } from './tools'

export function PopupSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const duration = num(kit.a, 'popupDuration', 180)
  return <>
    <Section>Appearance & controls</Section>
    {kit.toggle('Show popup over other apps', 'overlay', false)}
    <Hint>Off: alerts use Windows notifications. On: an always-on-top VintLens popup with an optional camera preview.</Hint>
    <Button className="block" onClick={() => {
      const modes = [RECORDING, LIVE, SNAPSHOT, TEXT]
      kit.ask({ title: 'Notification preview', options: modes.map(previewLabel), selected: previewLabel(previewMode(kit.a)), apply: (_v, i) => { void api.setPreviewMode(modes[i]).then(app.setPrefs) } })
    }}>Vivint event preview: {previewLabel(previewMode(kit.a))}</Button>
    <Hint>Recorded video shows what happened; live video shows what is happening now. If a recording is unavailable, a snapshot or live video may be shown. A valid remembered PIN is required for camera imagery.</Hint>
    {kit.toggle('Hands-free popup', 'passivePopup', false)}
    <Hint>Off: Dismiss and View live buttons. On: closes automatically and clicks pass through to the app underneath.</Hint>
    {kit.pick('Position', 'popupPosition', ['Top right', 'Top left', 'Bottom right', 'Bottom left'], 'Top right')}
    {kit.pick('Size', 'popupSize', ['Small', 'Medium', 'Large'], 'Medium')}
    {kit.pick('Display', 'popupDisplay', ['Primary display', 'Display with cursor', 'Secondary display'], 'Primary display')}
    <Button className="block" onClick={() => {
      const values = [15, 30, 60, 120, 180, 300]
      kit.ask({ title: 'Popup duration', options: values.map(durationLabel), selected: durationLabel(duration), apply: (_v, i) => { void api.setPopupDuration(values[i]).then(app.setPrefs) } })
    }}>Display for: {durationLabel([15, 30, 60, 120, 180, 300].includes(duration) ? duration : 180)}</Button>
    <Section>Test</Section>
    <Button className="block" onClick={() => void testNotification(app, false)}>Test notification</Button>
  </>
}
