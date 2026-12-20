import { useEffect, useState } from 'react'
import { api, message } from '../../api'
import { Button, Hint, MultiChoiceDialog, Section } from '../../components/ui'
import { bool, minuteLabel, num, str, useApp } from '../../state'
import { zoneSummary } from '../../../../shared/zones'
import { SettingRow, SettingsCard, type Kit } from './kit'
import { ZoneEditor } from './ZoneEditor'
import { EngineDiagnostics, MotionTest } from './tools'

export function LocalDetectionSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const a = kit.a
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [pickCameras, setPickCameras] = useState(false)
  const [zoneCamera, setZoneCamera] = useState<{ key: string; name: string } | null>(null)
  const [testCameraKey, setTestCameraKey] = useState('')
  const [motionTest, setMotionTest] = useState(false)
  const [engine, setEngine] = useState(false)

  useEffect(() => { api.localCameras().then(setSelectedKeys, () => {}) }, [app.prefs])

  const selectedCameras = app.allCameras.filter(c => selectedKeys.includes(c.key))
  const testCamera = selectedCameras.find(c => c.key === testCameraKey) ?? selectedCameras[0] ?? null
  const enabled = bool(a, 'localDetectionEnabled', true)
  const ai = str(a, 'localDetectionMode', 'AI person') !== 'Basic motion'
  const alwaysAlert = bool(a, 'localAlwaysAlert', false)
  const zoneFor = (key: string): string => str(a, 'aiZone:' + key, '') || str(a, 'aiZone', 'Full frame')

  return <>
    <SettingsCard>
      <Section>Monitored cameras (up to 3)</Section>
      {kit.toggle('Enable local AI & motion detection', 'localDetectionEnabled', true)}
      <SettingRow title="Monitored cameras" subtitle="Ideal for indoor cameras without Vivint alerts, or faster (~1 s) outdoor popups."
        value={selectedCameras.length ? `${selectedCameras.length} selected` : 'None'}
        onClick={() => setPickCameras(true)} />
      {selectedCameras.length > 0 && selectedCameras.map(cam => (
        <div key={cam.key} className="manage-row">
          <div className="manage-info">
            <div className="manage-name">{cam.name}</div>
            <div className="manage-meta">Zone: {zoneSummary(zoneFor(cam.key))}</div>
          </div>
          <div className="manage-actions">
            <Button className="small" onClick={() => setZoneCamera({ key: cam.key, name: cam.name })}>Edit zone…</Button>
          </div>
        </div>
      ))}
      <Hint>When Local AI alerts for a camera, duplicate Vivint popups for that same camera are automatically suppressed for 60 seconds while Vivint still logs clips in Activity.</Hint>
    </SettingsCard>

    {enabled && (
      <SettingsCard>
        <Section>YOLOX-s AI detection</Section>
        <SettingRow title="Detection mode" subtitle="YOLOX-s (640×360 offline AI) recognizes objects accurately; Basic motion detects pixel changes."
          value={ai ? 'YOLOX-s AI' : 'Basic motion'}
          onClick={() => kit.ask({ title: 'Detection mode', options: ['YOLOX-s AI', 'Basic motion'], selected: ai ? 'YOLOX-s AI' : 'Basic motion',
            apply: v => kit.set('alerts', 'localDetectionMode', v === 'Basic motion' ? 'Basic motion' : 'AI person') })} />
        {ai && <>
          {kit.toggle('Detect people', 'aiDetectPerson', true)}
          {kit.toggle('Detect vehicles (cars, trucks, motorcycles)', 'aiDetectVehicle', false)}
          {kit.toggle('Detect animals (dogs, cats, wildlife)', 'aiDetectAnimal', false)}
        </>}
        {kit.pick('Sensitivity', 'localMotionSensitivity', ['Low', 'Normal', 'High', 'Very high'], 'Normal',
          ai ? 'Confidence threshold: Low 70%, Normal 55%, High 45%, Very high 30%.' : 'Pixel change percentage needed to trigger.')}
        {ai && <>
          {kit.pick('Confirmation frames', 'aiConfirmMode', ['Responsive', 'Balanced', 'Strict'], 'Balanced', 'Responsive: 1 frame · Balanced: 2 of 5 frames · Strict: 3 in a row.')}
          {kit.toggle('Automatic night vision enhancement', 'aiNight', false)}
          {kit.pick('Camera stream quality', 'aiQuality', ['SD', 'HD'], 'SD', 'SD uses less CPU; YOLOX-s analyzes 640×360 frames offline.')}
          {kit.pick('Camera framing', 'aiFraming', ['Full view', 'Center zoom'], 'Full view')}
        </>}
      </SettingsCard>
    )}

    {enabled && (
      <SettingsCard>
        <Section>Alerts, schedule & popup preview</Section>
        <SettingRow title="When to alert" subtitle="Choose whether indoor/local AI cameras alert 24/7 or follow Vivint's armed modes."
          value={alwaysAlert ? 'Always (even Disarmed)' : 'Match Vivint modes'}
          onClick={() => kit.ask({ title: 'When should Local AI alert?', options: ['Match Vivint alarm modes', 'Always (even when Disarmed)'],
            selected: alwaysAlert ? 'Always (even when Disarmed)' : 'Match Vivint alarm modes',
            apply: (_v, i) => kit.set('alerts', 'localAlwaysAlert', i === 1) })} />
        {kit.pick('Popup preview', 'localPreview', ['Snapshot + Live video', 'Snapshot', 'Recorded video', 'Text only'], 'Snapshot + Live video',
          'Snapshot + Live video shows the AI box immediately, then switches to live camera video.')}
        {kit.toggle('Pause local detection during scheduled hours', 'localQuietEnabled', false)}
        {bool(a, 'localQuietEnabled', false) && <>
          <SettingRow title="Pause at" value={minuteLabel(num(a, 'localQuietStart', 1320))} onClick={() => kit.askTime('Pause local detection at', 'localQuietStart', num(a, 'localQuietStart', 1320))} />
          <SettingRow title="Resume at" value={minuteLabel(num(a, 'localQuietEnd', 420))} onClick={() => kit.askTime('Resume local detection at', 'localQuietEnd', num(a, 'localQuietEnd', 420))} />
        </>}
        <Hint>Local AI runs while VintLens is minimized or in the system tray, pausing automatically when you open live cameras.</Hint>
      </SettingsCard>
    )}

    {enabled && (
      <SettingsCard>
        <Section>Live YOLOX test & engine</Section>
        {selectedCameras.length > 1 && (
          <SettingRow title="Camera to test" value={testCamera?.name ?? 'None'}
            onClick={() => kit.ask({ title: 'Camera to test', options: selectedCameras.map(c => c.name), selected: testCamera?.name,
              apply: (_v, i) => setTestCameraKey(selectedCameras[i].key) })} />
        )}
        <div className="action-row">
          <Button primary disabled={!testCamera} onClick={() => setMotionTest(true)}>Live YOLOX test</Button>
          <Button onClick={() => setEngine(true)}>Engine diagnostics</Button>
        </div>
        {kit.pick('Capture engine', 'detectionEngine', ['Live', 'Buffered'], 'Live', 'Live analyzes frames in real time; Buffered is the compatibility fallback.')}
      </SettingsCard>
    )}

    {pickCameras && (
      <MultiChoiceDialog title="Local AI cameras (select up to 3)" options={app.allCameras.map(c => c.name)}
        checked={app.allCameras.map(c => selectedKeys.includes(c.key))}
        onClose={() => setPickCameras(false)}
        onSave={checked => {
          const next = app.allCameras.filter((_c, i) => checked[i]).map(c => c.key).slice(0, 3)
          setPickCameras(false)
          void api.setLocalCameras(next).then(p => { app.setPrefs(p); return api.localCameras() }).then(setSelectedKeys, e => app.setStatus(message(e)))
        }} />
    )}
    {zoneCamera && (
      <ZoneEditor cameraKey={zoneCamera.key} cameraName={zoneCamera.name} initialRaw={zoneFor(zoneCamera.key)}
        onClose={() => setZoneCamera(null)}
        onSave={serialized => kit.set('alerts', 'aiZone:' + zoneCamera.key, serialized)} />
    )}
    {motionTest && testCamera && <MotionTest cameraKey={testCamera.key} camera={testCamera.name} zoneRaw={zoneFor(testCamera.key)} onClose={() => setMotionTest(false)} />}
    {engine && <EngineDiagnostics onClose={() => setEngine(false)} />}
  </>
}
