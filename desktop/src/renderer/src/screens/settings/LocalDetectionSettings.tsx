import { useEffect, useState } from 'react'
import { api, message } from '../../api'
import { Button, Hint, Section } from '../../components/ui'
import { bool, minuteLabel, num, str, useApp } from '../../state'
import type { Kit } from './kit'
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
  return <>
    <Section>Monitoring</Section>
    {kit.toggle('Enable local detection', 'localDetectionEnabled', true)}
    <Button className="block" onClick={() => kit.ask({ title: 'Local motion detection · Select an indoor camera', options: ['Off', ...app.allCameras.map(c => c.name)], selected: localLabel,
      apply: (_v, i) => { void api.setLocalCamera(i === 0 ? '' : app.allCameras[i - 1].key).then(p => { app.setPrefs(p); return api.localCamera() }).then(setLocalCamera, e => app.setStatus(message(e))) } })}>Camera: {localLabel}</Button>
    {bool(a, 'localDetectionEnabled', true) && <>
      <Button className="block" onClick={() => kit.ask({ title: 'Detection engine', options: ['Live', 'Buffered'], selected: str(a, 'detectionEngine', 'Buffered'), apply: v => kit.set('alerts', 'detectionEngine', v) })}>
        Detection engine: {str(a, 'detectionEngine', 'Buffered') === 'Live' ? 'Live' : 'Buffered'}</Button>
      <Hint>Live (experimental) analyzes fresh frames without waiting for recording. Buffered is the compatibility engine. Live falls back if the video path fails and pauses when Windows reports low memory.</Hint>
      {kit.pick('Detection mode', 'localDetectionMode', ['Basic motion', 'AI person'], 'Basic motion')}
      {kit.pick('Sensitivity', 'localMotionSensitivity', ['Low', 'Normal', 'High', 'Very high'], 'Normal')}
      {ai && <>
        {kit.pick('AI camera quality', 'aiQuality', ['SD', 'HD'], 'SD')}
        {kit.toggle('Automatic night vision enhancement', 'aiNight', false)}
        {kit.pick('AI confirmation', 'aiConfirmMode', ['Responsive', 'Balanced', 'Strict'], 'Balanced')}
        {kit.pick('AI framing', 'aiFraming', ['Full view', 'Center zoom'], 'Full view')}
        {kit.pick('Detection area', 'aiZone', ['Full frame', 'Ignore top 20%', 'Ignore top 35%'], 'Full frame')}
        <Hint>Balanced needs two matching detections within five analyzed frames. Responsive needs one valid detection; Strict needs three consecutive matches. Center zoom analyzes the center only, not the edges. SD is recommended for older computers.</Hint>
      </>}
      <Button className="block" onClick={() => setMotionTest(true)}>Live detection test</Button>
      <Button className="block" onClick={() => setEngine(true)}>Detection engine diagnostics</Button>
      <Section>Local event preview</Section>
      {kit.pick('Preview', 'localPreview', ['Snapshot', 'Recorded video', 'Text only'], 'Snapshot')}
      <Hint>Snapshot shows the detection frame immediately. With Live, Recorded video prepares recent footage after the alert, then offers replay if available. With Buffered, it uses completed footage. No additional monitoring camera connection.</Hint>
    </>}
    <Section>Pause schedule</Section>
    {kit.toggle('Pause local detection during scheduled hours', 'localQuietEnabled', false)}
    {bool(a, 'localQuietEnabled', false) && <>
      <Button className="block" onClick={() => kit.askTime('Pause local detection at', 'localQuietStart', num(a, 'localQuietStart', 1320))}>Pause at {minuteLabel(num(a, 'localQuietStart', 1320))}</Button>
      <Button className="block" onClick={() => kit.askTime('Resume local detection at', 'localQuietEnd', num(a, 'localQuietEnd', 420))}>Resume at {minuteLabel(num(a, 'localQuietEnd', 420))}</Button>
    </>}
    <Hint>Turning detection off or scheduling a pause stops local camera analysis without changing Vivint alerts. Your camera selection is saved. Normal alerts still follow notification and PIN settings. Detection runs while VintLens is minimized or in the tray, not while its window is open.</Hint>
    {motionTest && <MotionTest camera={localLabel} onClose={() => setMotionTest(false)} />}
    {engine && <EngineDiagnostics onClose={() => setEngine(false)} />}
  </>
}
