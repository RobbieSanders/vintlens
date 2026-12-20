import { useEffect, useState } from 'react'
import { api, message } from '../../api'
import { Button, Hint, Section } from '../../components/ui'
import { bool, minuteLabel, num, str, useApp } from '../../state'
import { SettingRow, SettingsCard, type Kit } from './kit'
import { EngineDiagnostics, MotionTest } from './tools'

export function LocalDetectionSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const a = kit.a
  const [localCamera, setLocalCamera] = useState('')
  const [motionTest, setMotionTest] = useState(false)
  const [engine, setEngine] = useState(false)
  useEffect(() => { api.localCamera().then(setLocalCamera, () => {}) }, [app.prefs])
  const localLabel = app.allCameras.find(c => c.key === localCamera)?.name ?? 'Off'
  const ai = str(a, 'localDetectionMode', 'Basic motion') === 'AI person'
  const enabled = bool(a, 'localDetectionEnabled', true)
  return <>
    <SettingsCard>
      <Section>On-device monitoring</Section>
      {kit.toggle('Enable local detection', 'localDetectionEnabled', true)}
      <SettingRow title="Monitored camera" subtitle="Runs offline motion or AI person detection on one camera while VintLens is in the tray." value={localLabel}
        onClick={() => kit.ask({ title: 'Local motion detection · Select a camera', options: ['Off', ...app.allCameras.map(c => c.name)], selected: localLabel,
          apply: (_v, i) => { void api.setLocalCamera(i === 0 ? '' : app.allCameras[i - 1].key).then(p => { app.setPrefs(p); return api.localCamera() }).then(setLocalCamera, e => app.setStatus(message(e))) } })} />
      {enabled && <>
        {kit.pick('Detection engine', 'detectionEngine', ['Live', 'Buffered'], 'Buffered', 'Live analyzes fresh frames immediately; Buffered is the compatibility fallback.')}
        {kit.pick('Detection mode', 'localDetectionMode', ['Basic motion', 'AI person'], 'Basic motion')}
        {kit.pick('Sensitivity', 'localMotionSensitivity', ['Low', 'Normal', 'High', 'Very high'], 'Normal')}
      </>}
    </SettingsCard>
    {enabled && ai && (
      <SettingsCard>
        <Section>AI object detection (YOLOX-s)</Section>
        {kit.toggle('Detect people', 'aiDetectPerson', true)}
        {kit.toggle('Detect vehicles (cars, trucks, motorcycles)', 'aiDetectVehicle', false)}
        {kit.toggle('Detect animals (dogs, cats, wildlife)', 'aiDetectAnimal', false)}
        {kit.pick('AI camera quality', 'aiQuality', ['SD', 'HD'], 'SD', 'SD uses less CPU; YOLOX-s analyzes 640×360 frames offline.')}
        {kit.toggle('Automatic night vision enhancement', 'aiNight', false)}
        {kit.pick('AI confirmation', 'aiConfirmMode', ['Responsive', 'Balanced', 'Strict'], 'Balanced', 'Balanced requires 2 matches in 5 frames; Responsive 1; Strict 3 in a row.')}
        {kit.pick('AI framing', 'aiFraming', ['Full view', 'Center zoom'], 'Full view')}
        {kit.pick('Detection area', 'aiZone', ['Full frame', 'Ignore top 20%', 'Ignore top 35%'], 'Full frame')}
      </SettingsCard>
    )}
    {enabled && (
      <SettingsCard>
        <Section>Local event preview & test</Section>
        {kit.pick('Local alert preview', 'localPreview', ['Snapshot', 'Recorded video', 'Text only'], 'Snapshot', 'What to show in the popup when local detection triggers.')}
        <div className="toolbar">
          <Button primary onClick={() => setMotionTest(true)}>Live detection test</Button>
          <Button onClick={() => setEngine(true)}>Engine diagnostics</Button>
        </div>
      </SettingsCard>
    )}
    <SettingsCard>
      <Section>Pause schedule</Section>
      {kit.toggle('Pause local detection during scheduled hours', 'localQuietEnabled', false)}
      {bool(a, 'localQuietEnabled', false) && <>
        <SettingRow title="Pause at" value={minuteLabel(num(a, 'localQuietStart', 1320))} onClick={() => kit.askTime('Pause local detection at', 'localQuietStart', num(a, 'localQuietStart', 1320))} />
        <SettingRow title="Resume at" value={minuteLabel(num(a, 'localQuietEnd', 420))} onClick={() => kit.askTime('Resume local detection at', 'localQuietEnd', num(a, 'localQuietEnd', 420))} />
      </>}
      <Hint>Detection runs while VintLens is minimized or in the system tray, not while the main window is open. Normal Vivint alerts are unaffected.</Hint>
    </SettingsCard>
    {motionTest && <MotionTest camera={localLabel} onClose={() => setMotionTest(false)} />}
    {engine && <EngineDiagnostics onClose={() => setEngine(false)} />}
  </>
}
