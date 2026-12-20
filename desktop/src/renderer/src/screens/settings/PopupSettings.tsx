import { useEffect, useState } from 'react'
import { api } from '../../api'
import { Button, Hint, Section } from '../../components/ui'
import { durationLabel, num, useApp } from '../../state'
import { LIVE, RECORDING, SNAPSHOT, TEXT, SettingRow, SettingsCard, previewLabel, previewMode, type Kit } from './kit'
import { testNotification } from './tools'

export function PopupSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const duration = num(kit.a, 'popupDuration', 180)
  const mode = previewMode(kit.a)
  const [testCameraKey, setTestCameraKey] = useState('')
  const chosenCamera = app.allCameras.find(c => c.key === testCameraKey) ?? app.allCameras[0] ?? null

  // Keep the selected test camera warm on SD while this tab is open so "Test popup now" opens immediately.
  useEffect(() => {
    if (!chosenCamera || mode === TEXT) return
    const warm = (): void => { if (document.visibilityState === 'visible') void api.prewarm(chosenCamera.key, false, app.transcode).catch(() => {}) }
    warm()
    const timer = window.setInterval(warm, 7000)
    return () => window.clearInterval(timer)
  }, [chosenCamera?.key, mode, app.transcode]) // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    <SettingsCard>
      <Section>Appearance & preview</Section>
      {kit.toggle('Show popup over other apps', 'overlay', false)}
      <SettingRow title="Popup preview" subtitle="Applies to both Local AI alerts (including indoor cameras) and Vivint alerts. Recorded clip uses a local 5–10s PC buffer for Local AI; Live video shows the AI snapshot then live stream." value={previewLabel(mode)}
        onClick={() => {
          const modes = [LIVE, RECORDING, SNAPSHOT, TEXT]
          kit.ask({ title: 'Popup preview (Local AI & Vivint)', options: modes.map(previewLabel), selected: previewLabel(mode), apply: (_v, i) => { void api.setPreviewMode(modes[i]).then(app.setPrefs) } })
        }} />
      {kit.toggle('Hands-free popup (click-through)', 'passivePopup', false)}
      <Hint>Off: shows Dismiss and View live buttons. On: closes automatically and clicks pass through to the app underneath.</Hint>
    </SettingsCard>
    <SettingsCard>
      <Section>Placement & timing</Section>
      {kit.pick('Position', 'popupPosition', ['Top right', 'Top left', 'Bottom right', 'Bottom left'], 'Top right')}
      {kit.pick('Size', 'popupSize', ['Small', 'Medium', 'Large'], 'Medium')}
      {kit.pick('Display', 'popupDisplay', ['Primary display', 'Display with cursor', 'Secondary display'], 'Primary display', 'Choose which monitor shows alert popups.')}
      <SettingRow title="Display duration" subtitle="How long an alert popup stays on screen before closing automatically." value={durationLabel([15, 30, 60, 120, 180, 300].includes(duration) ? duration : 180)}
        onClick={() => {
          const values = [15, 30, 60, 120, 180, 300]
          kit.ask({ title: 'Popup duration', options: values.map(durationLabel), selected: durationLabel(duration), apply: (_v, i) => { void api.setPopupDuration(values[i]).then(app.setPrefs) } })
        }} />
    </SettingsCard>
    <SettingsCard>
      <Section>Test your popup</Section>
      {mode === TEXT && (
        <div className="settings-note">
          <span>Alert preview is set to <b>Text only</b>, so test popups won’t show live video.</span>
          <Button className="small" primary onClick={() => { void api.setPreviewMode(RECORDING).then(app.setPrefs) }}>Enable video preview</Button>
        </div>
      )}
      {app.allCameras.length > 1 && (
        <SettingRow title="Camera to test" subtitle="Which camera feed to show in the test popup." value={chosenCamera?.name ?? 'None'}
          onClick={() => kit.ask({ title: 'Camera to test', options: app.allCameras.map(c => c.name), selected: chosenCamera?.name,
            apply: (_v, i) => setTestCameraKey(app.allCameras[i].key) })} />
      )}
      <div className="toolbar">
        <Button primary onClick={() => void testNotification(app, false, chosenCamera?.key)}>Test popup now</Button>
        <Button onClick={() => void testNotification(app, true, chosenCamera?.key)}>Test in 15 seconds</Button>
        <Button onClick={() => void api.dismissAlert()}>Dismiss popup</Button>
      </div>
      <Hint>Test popup now shows a live video preview immediately (unless set to Text only). Use Test in 15 seconds to switch to another app and verify overlay placement.</Hint>
    </SettingsCard>
  </>
}
