import { useEffect, useState } from 'react'
import { api } from '../../api'
import { Button, Hint } from '../../components/ui'
import { durationLabel, num, str, useApp } from '../../state'
import { LIVE, RECORDING, SNAPSHOT, TEXT, SegmentRow, SettingRow, SettingsCard, previewLabel, previewMode, type Kit } from './kit'
import { testNotification } from './tools'

const DURATIONS = [15, 30, 60, 120, 180, 300]

export function PopupSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const duration = num(kit.a, 'popupDuration', 180)
  const mode = previewMode(kit.a)
  const rawPopupSource = str(kit.a, 'popupSource', 'both')
  const popupSource = rawPopupSource === 'camera' || rawPopupSource === 'ai' ? rawPopupSource : 'both'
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
    <SettingsCard icon="window" title="What the popup shows" description="Applies to every alert — from smart detection and from your camera sources.">
      {kit.toggle('Show popups on top of other apps', 'overlay', false, 'Off uses a regular Windows notification instead.')}
      <SegmentRow title="Pop up for"
        subtitle={popupSource === 'ai'
          ? 'Only Smart detection alerts pop up (doorbell rings still pop up). Other camera events stay in Activity.'
          : popupSource === 'camera'
            ? 'Only events from your cameras & plugins pop up. Smart detection still saves clips to Activity.'
            : 'Both camera/plugin events and Smart detection alerts can pop up (duplicates are filtered automatically).'}
        value={popupSource}
        options={[
          { value: 'both', label: 'Both' },
          { value: 'camera', label: 'Camera events' },
          { value: 'ai', label: 'Smart detection' }
        ]}
        onChange={v => kit.set('alerts', 'popupSource', v)} />
      <SettingRow title="Popup shows" value={previewLabel(mode)}
        onClick={() => {
          const modes = [LIVE, RECORDING, SNAPSHOT, TEXT]
          kit.ask({
            title: 'What should the popup show?',
            options: modes.map(previewLabel),
            details: [
              'A photo of the moment, then the live camera.',
              'A short video of what just happened. Recommended.',
              'A single photo of the moment.',
              'Just the camera name and what happened.'
            ],
            selected: previewLabel(mode),
            apply: (_v, i) => { void api.setPreviewMode(modes[i]).then(app.setPrefs) }
          })
        }} />
      {kit.toggle('Hands-free popup', 'passivePopup', false, 'Closes by itself and lets clicks pass through to whatever is underneath. Off shows Dismiss and View live buttons.')}
    </SettingsCard>
    <SettingsCard icon="layout" title="Where & how long">
      <SegmentRow title="Corner" value={str(kit.a, 'popupPosition', 'Top right')}
        options={[{ value: 'Top left', label: 'Top left' }, { value: 'Top right', label: 'Top right' }, { value: 'Bottom left', label: 'Bottom left' }, { value: 'Bottom right', label: 'Bottom right' }]}
        onChange={v => kit.set('alerts', 'popupPosition', v)} />
      <SegmentRow title="Size" value={str(kit.a, 'popupSize', 'Medium')}
        options={[{ value: 'Small', label: 'Small' }, { value: 'Medium', label: 'Medium' }, { value: 'Large', label: 'Large' }]}
        onChange={v => kit.set('alerts', 'popupSize', v)} />
      <SegmentRow title="Screen" subtitle="Which monitor shows popups."
        value={str(kit.a, 'popupDisplay', 'Primary display')}
        options={[{ value: 'Primary display', label: 'Main' }, { value: 'Display with cursor', label: 'Where my mouse is' }, { value: 'Secondary display', label: 'Second' }]}
        onChange={v => kit.set('alerts', 'popupDisplay', v)} />
      <SettingRow title="Stay on screen for" subtitle="Then the popup closes by itself." value={durationLabel(DURATIONS.includes(duration) ? duration : 180)}
        onClick={() => kit.ask({ title: 'How long should popups stay?', options: DURATIONS.map(durationLabel), selected: durationLabel(duration), apply: (_v, i) => { void api.setPopupDuration(DURATIONS[i]).then(app.setPrefs) } })} />
    </SettingsCard>
    <SettingsCard icon="play" title="Try it out" description="See exactly what an alert will look like.">
      {mode === TEXT && (
        <div className="settings-note">
          <span>Popups are set to show text only, so the test won’t include video.</span>
          <Button className="small" primary onClick={() => { void api.setPreviewMode(RECORDING).then(app.setPrefs) }}>Show video instead</Button>
        </div>
      )}
      {app.allCameras.length > 1 && (
        <SettingRow title="Camera to use" value={chosenCamera?.name ?? 'None'}
          onClick={() => kit.ask({ title: 'Camera to use for the test', options: app.allCameras.map(c => c.name), selected: chosenCamera?.name,
            apply: (_v, i) => setTestCameraKey(app.allCameras[i].key) })} />
      )}
      <div className="toolbar">
        <Button primary onClick={() => void testNotification(app, false, chosenCamera?.key)}>Show a test popup</Button>
        <Button onClick={() => void testNotification(app, true, chosenCamera?.key)}>Test in 15 seconds</Button>
        <Button onClick={() => void api.dismissAlert()}>Close popup</Button>
      </div>
      <Hint>“Test in 15 seconds” gives you time to switch to another app, like a game or video, to check how the popup appears over it.</Hint>
    </SettingsCard>
  </>
}
