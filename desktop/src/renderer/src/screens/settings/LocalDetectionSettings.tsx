import { useEffect, useState } from 'react'
import { api, message } from '../../api'
import { Button, ConfirmDialog, Hint, Section, Toggle } from '../../components/ui'
import { bool, minuteLabel, num, orderCameras, str, useApp } from '../../state'
import { zoneSummary } from '../../../../shared/zones'
import type { AiHardwareProfile, CameraAiStatus, PrefValue } from '../../../../shared/types'
import { SettingRow, SettingsCard, previewLabel, previewMode, type Kit } from './kit'
import { ZoneEditor } from './ZoneEditor'
import { EngineDiagnostics, MotionTest } from './tools'

const PER_CAM_BOOLS = ['aiDetectPerson', 'aiDetectVehicle', 'aiDetectAnimal', 'aiIgnoreStatic', 'aiNight', 'localAlwaysAlert', 'aiScheduleEnabled'] as const
const PER_CAM_STRS = ['localDetectionMode', 'localMotionSensitivity', 'aiConfirmMode', 'aiQuality', 'aiFraming'] as const
const PER_CAM_NUMS = ['aiLingerSeconds', 'aiCooldownSeconds', 'aiScheduleStart', 'aiScheduleEnd'] as const

export function LocalDetectionSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const a = kit.a
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [activeKey, setActiveKey] = useState('')
  const [zoneCamera, setZoneCamera] = useState<{ key: string; name: string } | null>(null)
  const [motionTest, setMotionTest] = useState(false)
  const [engine, setEngine] = useState(false)
  const [copying, setCopying] = useState(false)
  const [clearArchive, setClearArchive] = useState(false)
  const [archiveDir, setArchiveDir] = useState<{ dir: string; custom: boolean } | null>(null)
  const [statuses, setStatuses] = useState<Record<string, CameraAiStatus>>({})
  const [hardware, setHardware] = useState<AiHardwareProfile | null>(null)

  useEffect(() => { api.localCameras().then(setSelectedKeys, () => {}) }, [app.prefs])
  useEffect(() => { api.localEventsDir().then(setArchiveDir, () => {}) }, [])
  useEffect(() => { api.aiHardware().then(setHardware, () => {}) }, [])
  useEffect(() => {
    let active = true
    const poll = (): void => {
      api.motionStatuses().then(list => {
        if (!active) return
        setStatuses(Object.fromEntries(list.map(s => [s.cameraKey, s])))
      }, () => {})
    }
    poll()
    const t = window.setInterval(poll, 2000)
    return () => { active = false; window.clearInterval(t) }
  }, [])

  const ordered = orderCameras(app.allCameras, app.prefs.layout)
  const selectedCameras = ordered.filter(c => selectedKeys.includes(c.key))
  const currentCam = ordered.find(c => c.key === activeKey) ?? selectedCameras[0] ?? ordered[0] ?? null
  const enabled = bool(a, 'localDetectionEnabled', true)

  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(a, key)
  const camBool = (camKey: string, base: string, fallback: boolean): boolean =>
    has(base + ':' + camKey) ? bool(a, base + ':' + camKey, fallback) : bool(a, base, fallback)
  const camStr = (camKey: string, base: string, fallback: string): string =>
    has(base + ':' + camKey) ? str(a, base + ':' + camKey, fallback) : str(a, base, fallback)
  const camNum = (camKey: string, base: string, fallback: number): number =>
    has(base + ':' + camKey) ? num(a, base + ':' + camKey, fallback) : num(a, base, fallback)
  const zoneFor = (key: string): string => str(a, 'aiZone:' + key, '') || str(a, 'aiZone', 'Full frame')

  const toggleCamera = (key: string): void => {
    const turningOn = !selectedKeys.includes(key)
    const next = turningOn ? [...selectedKeys, key].slice(0, 6) : selectedKeys.filter(k => k !== key)
    if (turningOn) setActiveKey(key)
    void api.setLocalCameras(next).then(p => { app.setPrefs(p); return api.localCameras() }).then(setSelectedKeys, e => app.setStatus(message(e)))
  }

  const cameraSummary = (key: string): string => {
    const isAi = camStr(key, 'localDetectionMode', 'AI person') !== 'Basic motion'
    const sens = camStr(key, 'localMotionSensitivity', 'Normal')
    if (!isAi) return `Basic motion · ${sens}`
    const what: string[] = []
    if (camBool(key, 'aiDetectPerson', true)) what.push('People')
    if (camBool(key, 'aiDetectVehicle', false)) what.push('Vehicles')
    if (camBool(key, 'aiDetectAnimal', false)) what.push('Animals')
    if (!what.length) what.push('People')
    const extras = [what.join(', '), sens, zoneSummary(zoneFor(key))]
    if (camBool(key, 'localAlwaysAlert', false)) extras.push('24/7')
    return extras.join(' · ')
  }

  const copySettingsToAll = async (): Promise<void> => {
    if (!currentCam || ordered.length < 2) return
    setCopying(true)
    try {
      const targets = (selectedCameras.length > 1 ? selectedCameras : ordered).filter(c => c.key !== currentCam.key)
      const batch: Record<string, PrefValue> = {}
      for (const target of targets) {
        for (const base of PER_CAM_BOOLS) {
          batch[base + ':' + target.key] = camBool(currentCam.key, base, base === 'aiDetectPerson' || base === 'aiIgnoreStatic')
        }
        for (const base of PER_CAM_STRS) {
          const def = base === 'localDetectionMode' ? 'AI person' : base === 'localMotionSensitivity' ? 'Normal' : base === 'aiConfirmMode' ? 'Balanced' : base === 'aiQuality' ? 'SD' : 'Full view'
          const val = camStr(currentCam.key, base, def)
          batch[base + ':' + target.key] = base === 'aiQuality' && val === 'HD' && !target.qualities.includes('HD') ? 'SD' : val
        }
        for (const base of PER_CAM_NUMS) {
          const def = base === 'aiScheduleStart' ? 22 * 60 : base === 'aiScheduleEnd' ? 6 * 60 : 0
          batch[base + ':' + target.key] = camNum(currentCam.key, base, def)
        }
      }
      const latest = await api.setPrefs('alerts', batch)
      app.setPrefs(latest)
      app.setStatus(`Copied ${currentCam.name}’s AI settings to ${targets.length} other camera${targets.length === 1 ? '' : 's'} (zones kept separate).`)
    } catch (e) {
      app.setStatus(message(e))
    } finally {
      setCopying(false)
    }
  }

  const toggleObjectClass = (key: string, field: 'aiDetectPerson' | 'aiDetectVehicle' | 'aiDetectAnimal', next: boolean): void => {
    const p = field === 'aiDetectPerson' ? next : camBool(key, 'aiDetectPerson', true)
    const v = field === 'aiDetectVehicle' ? next : camBool(key, 'aiDetectVehicle', false)
    const an = field === 'aiDetectAnimal' ? next : camBool(key, 'aiDetectAnimal', false)
    if (!p && !v && !an) {
      app.setStatus('Keep at least one detection type enabled for Local AI.')
      return
    }
    kit.set('alerts', field + ':' + key, next)
  }

  const ck = currentCam?.key ?? ''
  const camHasHd = !!currentCam?.qualities.includes('HD')
  const ai = ck ? camStr(ck, 'localDetectionMode', 'AI person') !== 'Basic motion' : true
  const sens = ck ? camStr(ck, 'localMotionSensitivity', 'Normal') : 'Normal'
  const confirm = ck ? camStr(ck, 'aiConfirmMode', 'Balanced') : 'Balanced'
  const quality = ck && camHasHd ? camStr(ck, 'aiQuality', 'SD') : 'SD'
  const framing = ck ? camStr(ck, 'aiFraming', 'Full view') : 'Full view'
  const alwaysAlert = ck ? camBool(ck, 'localAlwaysAlert', false) : false
  const lingerSec = ck ? camNum(ck, 'aiLingerSeconds', 0) : 0
  const cooldownSec = ck ? camNum(ck, 'aiCooldownSeconds', ai ? 0 : 60) : 0
  const schedEnabled = ck ? camBool(ck, 'aiScheduleEnabled', false) : false
  const schedStart = ck ? camNum(ck, 'aiScheduleStart', 22 * 60) : 22 * 60
  const schedEnd = ck ? camNum(ck, 'aiScheduleEnd', 6 * 60) : 6 * 60
  const camActive = ck ? selectedKeys.includes(ck) : false
  const cooldownLabel = (sec: number): string => (sec <= 0 ? 'Off (presence-based)' : sec < 60 ? `${sec} seconds` : sec === 60 ? '1 minute' : `${sec / 60} minutes`)
  const modelMode = str(a, 'aiModelMode', 'Auto')
  const gpuMode = Object.prototype.hasOwnProperty.call(a, 'aiGpuMode') ? str(a, 'aiGpuMode', 'Auto') : (bool(a, 'aiGpu', false) ? 'On' : 'Auto')
  const clipSec = num(a, 'localClipSeconds', 10)
  const autoModelName = hardware?.recommendedModel === 'accurate' ? 'Accurate (D-FINE-M)' : 'Fast (YOLOX-s)'
  const activeAiName = modelMode === 'Accurate' || (modelMode === 'Auto' && hardware?.recommendedModel === 'accurate') ? 'D-FINE-M AI' : 'YOLOX-s AI'
  const modelDisplay = modelMode === 'Accurate' ? 'Accurate (D-FINE-M)' : modelMode === 'Fast' ? 'Fast (YOLOX-s)' : `Auto (${hardware ? autoModelName : 'detecting…'})`
  const gpuDisplay = gpuMode === 'On' ? 'On (DirectML)' : gpuMode === 'Off' ? 'Off (CPU only)' : `Auto (${hardware ? (hardware.recommendedGpu ? 'GPU DirectML' : 'CPU') : 'detecting…'})`

  return <>
    <SettingsCard>
      <Section>Cameras & local AI status (this PC only)</Section>
      {kit.toggle('Enable local AI & motion detection', 'localDetectionEnabled', true)}
      <Hint>These settings and zones control VintLens’s offline Local AI ({activeAiName}) on this PC — they do not modify your Vivint app settings. Click any camera below to tune its individual sensitivity, objects, night IR, schedule, and zone.</Hint>
      {ordered.map(cam => {
        const active = selectedKeys.includes(cam.key)
        const selected = currentCam?.key === cam.key
        const st = statuses[cam.key]
        const camSnooze = num(a, 'snoozeCam:' + cam.key, 0)
        const camSnoozed = camSnooze > Date.now()
        const badge = camSnoozed ? `Snoozed until ${new Date(camSnooze).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : active && st ? (
          st.state === 'monitoring' ? `${st.fps > 0 ? `${st.fps} fps` : 'Active'}${st.inferenceMs > 0 ? ` · ${st.inferenceMs} ms` : ''}`
          : st.state === 'connecting' ? 'Connecting…'
          : st.state === 'error' ? 'Error'
          : 'Paused'
        ) : null
        return (
          <div key={cam.key} className={`manage-row${active ? '' : ' muted-row'}${selected ? ' selected-row' : ''}`}
            style={{ cursor: 'pointer' }} onClick={() => setActiveKey(cam.key)}>
            <div className="manage-info">
              <div className="manage-name">
                {cam.name}
                {badge && <span className={`ai-status-pill ${camSnoozed ? 'paused' : st.state}`}>{badge}</span>}
              </div>
              <div className="manage-meta">{active ? cameraSummary(cam.key) : 'Vivint alerts only (Local AI off)'}</div>
            </div>
            <div className="manage-actions" onClick={e => e.stopPropagation()}>
              {camSnoozed && <Button className="small" onClick={() => { void api.snoozeCamera(cam.key, 0).then(app.setPrefs) }}>Resume</Button>}
              {active && <Button className="small" onClick={() => setZoneCamera({ key: cam.key, name: cam.name })}>Zone…</Button>}
              <Button className={`small${active ? ' primary' : ''}`} onClick={() => toggleCamera(cam.key)}>{active ? 'AI On' : 'Enable AI'}</Button>
            </div>
          </div>
        )
      })}
    </SettingsCard>

    {enabled && currentCam && (
      <SettingsCard>
        <Section>Per-camera AI settings · {currentCam.name}</Section>
        {ordered.length > 1 && (
          <div className="cam-tabs" role="tablist" aria-label="Choose camera to configure">
            {ordered.map(cam => (
              <button key={cam.key} type="button" role="tab" aria-selected={cam.key === currentCam.key}
                className={`cam-tab${cam.key === currentCam.key ? ' active' : ''}`}
                onClick={() => setActiveKey(cam.key)}>
                {selectedKeys.includes(cam.key) ? '● ' : ''}{cam.name}
              </button>
            ))}
          </div>
        )}
        {!camActive && (
          <Hint>Local AI is currently off for {currentCam.name}. Your settings below are saved and apply as soon as you click Enable AI.</Hint>
        )}
        <SettingRow title="Detection zone (this PC only)" subtitle="Draw green active areas or red masked areas (e.g. parked cars)."
          value={zoneSummary(zoneFor(ck))} onClick={() => setZoneCamera({ key: ck, name: currentCam.name })} />
        <SettingRow title="Detection mode" subtitle={`${activeAiName} (640×360 offline AI) recognizes objects accurately; Basic motion detects pixel changes.`}
          value={ai ? activeAiName : 'Basic motion'}
          onClick={() => kit.ask({ title: `${currentCam.name} · Detection mode`, options: [activeAiName, 'Basic motion'], selected: ai ? activeAiName : 'Basic motion',
            apply: v => kit.set('alerts', 'localDetectionMode:' + ck, v === 'Basic motion' ? 'Basic motion' : 'AI person') })} />
        {ai && <>
          <Toggle label="Detect people" checked={camBool(ck, 'aiDetectPerson', true)} onChange={v => toggleObjectClass(ck, 'aiDetectPerson', v)} />
          <Toggle label="Detect vehicles (cars, trucks, motorcycles)" checked={camBool(ck, 'aiDetectVehicle', false)} onChange={v => toggleObjectClass(ck, 'aiDetectVehicle', v)} />
          <Toggle label="Detect animals (dogs, cats, wildlife)" checked={camBool(ck, 'aiDetectAnimal', false)} onChange={v => toggleObjectClass(ck, 'aiDetectAnimal', v)} />
        </>}
        <SettingRow title="Sensitivity" subtitle={ai ? 'Confidence threshold: Low 72%, Normal 60%, High 50%, Very high 35%.' : 'Pixel change percentage needed to trigger.'}
          value={sens}
          onClick={() => kit.ask({ title: `${currentCam.name} · Sensitivity`, options: ['Low', 'Normal', 'High', 'Very high'], selected: sens,
            apply: v => kit.set('alerts', 'localMotionSensitivity:' + ck, v) })} />
        {ai && <>
          <SettingRow title="Confirmation frames" subtitle="Responsive: 1 frame · Balanced: 2 of 5 frames · Strict: 3 in a row."
            value={confirm}
            onClick={() => kit.ask({ title: `${currentCam.name} · Confirmation frames`, options: ['Responsive', 'Balanced', 'Strict'], selected: confirm,
              apply: v => kit.set('alerts', 'aiConfirmMode:' + ck, v) })} />
          <Toggle label="Ignore static objects (TVs, furniture, parked cars)" checked={camBool(ck, 'aiIgnoreStatic', true)} onChange={v => kit.set('alerts', 'aiIgnoreStatic:' + ck, v)} />
          <Toggle label="Automatic night vision enhancement" checked={camBool(ck, 'aiNight', false)} onChange={v => kit.set('alerts', 'aiNight:' + ck, v)} />
          <SettingRow title="Camera stream quality"
            subtitle={camHasHd ? `SD uses less CPU; HD gives ${activeAiName} sharper edges for distant or dark objects.` : 'HD is not available on this camera; SD is used automatically.'}
            value={camHasHd ? quality : 'SD only'}
            disabled={!camHasHd}
            onClick={() => kit.ask({ title: `${currentCam.name} · Camera stream quality`, options: ['SD', 'HD'], selected: quality,
              apply: v => kit.set('alerts', 'aiQuality:' + ck, v) })} />
          <SettingRow title="Camera framing" value={framing}
            onClick={() => kit.ask({ title: `${currentCam.name} · Camera framing`, options: ['Full view', 'Center zoom'], selected: framing,
              apply: v => kit.set('alerts', 'aiFraming:' + ck, v) })} />
          <SettingRow title="Loitering / lingering alert" subtitle="Send a high-priority alert if a person stays continuously in view."
            value={lingerSec > 0 ? `${lingerSec} seconds` : 'Off'}
            onClick={() => kit.ask({ title: `${currentCam.name} · Loitering threshold`, options: ['Off', '15 seconds', '30 seconds', '60 seconds'],
              selected: lingerSec > 0 ? `${lingerSec} seconds` : 'Off',
              apply: (_v, i) => kit.set('alerts', 'aiLingerSeconds:' + ck, [0, 15, 30, 60][i]) })} />
        </>}
        <SettingRow title="Alert cooldown" subtitle="Minimum wait before this camera sends another local alert."
          value={cooldownLabel(cooldownSec)}
          onClick={() => kit.ask({ title: `${currentCam.name} · Alert cooldown`, options: ['Off (presence-based)', '15 seconds', '30 seconds', '1 minute', '2 minutes', '5 minutes'],
            selected: cooldownLabel(cooldownSec),
            apply: (_v, i) => kit.set('alerts', 'aiCooldownSeconds:' + ck, [0, 15, 30, 60, 120, 300][i]) })} />
        <Toggle label="Only monitor this camera during specific hours" checked={schedEnabled} onChange={v => kit.set('alerts', 'aiScheduleEnabled:' + ck, v)} />
        {schedEnabled && <>
          <SettingRow title="Active window starts at" value={minuteLabel(schedStart)} onClick={() => kit.askTime(`${currentCam.name} · Active start`, 'aiScheduleStart:' + ck, schedStart)} />
          <SettingRow title="Active window ends at" value={minuteLabel(schedEnd)} onClick={() => kit.askTime(`${currentCam.name} · Active end`, 'aiScheduleEnd:' + ck, schedEnd)} />
        </>}
        <SettingRow title="When to alert" subtitle="Choose whether this camera alerts 24/7 or follows Vivint’s armed modes."
          value={alwaysAlert ? 'Always (even Disarmed)' : 'Match Vivint modes'}
          onClick={() => kit.ask({ title: `${currentCam.name} · When should Local AI alert?`, options: ['Match Vivint alarm modes', 'Always (even when Disarmed)'],
            selected: alwaysAlert ? 'Always (even when Disarmed)' : 'Match Vivint alarm modes',
            apply: (_v, i) => kit.set('alerts', 'localAlwaysAlert:' + ck, i === 1) })} />
        <div className="action-row">
          <Button primary onClick={() => setMotionTest(true)}>Live AI test · {currentCam.name}</Button>
          {ordered.length > 1 && (
            <Button disabled={copying} onClick={() => void copySettingsToAll()}>Copy settings to all AI cameras</Button>
          )}
        </div>
      </SettingsCard>
    )}

    {enabled && (
      <SettingsCard>
        <Section>AI model, hardware & capture engine</Section>
        {hardware && (
          <div className="hw-profile-box">
            <div className="hw-profile-title">Detected PC: {hardware.summary}</div>
            <div className="hw-profile-reason">{hardware.reason}</div>
          </div>
        )}
        <SettingRow title="AI detection model"
          subtitle="Auto picks the best model for your PC and steps down automatically if inference slows down. Accurate (D-FINE-M Transformer · 55.1 mAP) understands whole-room context to eliminate false alerts; Fast (YOLOX-s) uses the least CPU."
          value={modelDisplay}
          onClick={() => kit.ask({
            title: 'AI detection model',
            options: [
              `Auto — Recommended (${hardware ? autoModelName : 'matches your PC'})`,
              'Accurate (D-FINE-M Transformer · best accuracy)',
              'Fast (YOLOX-s · lightest CPU usage)'
            ],
            selected: modelMode === 'Accurate'
              ? 'Accurate (D-FINE-M Transformer · best accuracy)'
              : modelMode === 'Fast'
                ? 'Fast (YOLOX-s · lightest CPU usage)'
                : `Auto — Recommended (${hardware ? autoModelName : 'matches your PC'})`,
            apply: (_v, i) => kit.set('alerts', 'aiModelMode', ['Auto', 'Accurate', 'Fast'][i])
          })} />
        <SettingRow title="GPU acceleration (DirectML)"
          subtitle={hardware?.hasCapableGpu
            ? `Auto enables GPU acceleration on your ${hardware.gpuName} (with automatic CPU fallback).`
            : 'Auto uses CPU on this PC; you can still force DirectML On if you want to test it.'}
          value={gpuDisplay}
          onClick={() => kit.ask({
            title: 'GPU acceleration (DirectML)',
            options: [
              `Auto — Recommended (${hardware?.recommendedGpu ? 'GPU DirectML' : 'CPU'})`,
              'On (Force DirectML GPU)',
              'Off (CPU only)'
            ],
            selected: gpuMode === 'On'
              ? 'On (Force DirectML GPU)'
              : gpuMode === 'Off'
                ? 'Off (CPU only)'
                : `Auto — Recommended (${hardware?.recommendedGpu ? 'GPU DirectML' : 'CPU'})`,
            apply: (_v, i) => kit.set('alerts', 'aiGpuMode', ['Auto', 'On', 'Off'][i])
          })} />
        <SettingRow title="Popup preview" subtitle="Shared with Vivint alerts — change under Settings › Popups."
          value={previewLabel(previewMode(a))}
          onClick={() => app.setSettingsCategory('Popups')} />
        {kit.pick('Capture engine', 'detectionEngine', ['Live', 'Buffered'], 'Live', 'Live analyzes frames in real time; Buffered is the compatibility fallback.')}
        {kit.toggle('Keep Local AI active while viewing the Dashboard', 'localRunOnDashboard', false)}
        <Hint>Off (default): Local AI pauses while the Dashboard grid is open and resumes when VintLens is minimized to the tray. Turn on if you keep the Dashboard open on a second monitor and want live Local AI alerts + Spotlight highlights.</Hint>
        {kit.toggle('Save Local AI detections to Activity archive', 'saveLocalEvents', true)}
        {bool(a, 'saveLocalEvents', true) && <>
          <SettingRow title="Local AI clip length" subtitle="How many seconds of footage to save for each Local AI detection."
            value={`${clipSec} seconds`}
            onClick={() => kit.ask({ title: 'Local AI clip length', options: ['10 seconds', '20 seconds', '30 seconds'], selected: `${clipSec} seconds`,
              apply: (_v, i) => kit.set('alerts', 'localClipSeconds', [10, 20, 30][i]) })} />
          <SettingRow title="Local archive storage limit" subtitle="Older snapshots and clips are deleted automatically above this limit."
            value={`${num(a, 'localEventsCapMb', 500)} MB`}
            onClick={() => kit.ask({ title: 'Local archive storage limit', options: ['250 MB', '500 MB', '1000 MB', '2000 MB'], selected: `${num(a, 'localEventsCapMb', 500)} MB`,
              apply: (_v, i) => kit.set('alerts', 'localEventsCapMb', [250, 500, 1000, 2000][i]) })} />
          <SettingRow title="Local archive folder" subtitle={archiveDir?.dir ?? 'Default private cache'}
            value={archiveDir?.custom ? 'Custom' : 'Default'}
            onClick={() => { void api.chooseLocalEventsDir().then(res => { if (res) { setArchiveDir(res); app.setStatus(`Local AI archive folder updated: ${res.dir}`) } }, e => app.setStatus(message(e))) }} />
          {archiveDir?.custom && (
            <div className="action-row">
              <Button className="small" onClick={() => { void api.resetLocalEventsDir().then(res => { setArchiveDir(res); app.setStatus('Restored default Local AI archive folder.') }) }}>Reset folder to default</Button>
            </div>
          )}
        </>}
        {kit.toggle('Pause Local AI on a schedule', 'localQuietEnabled', false)}
        {bool(a, 'localQuietEnabled', false) && <>
          <SettingRow title="Pause starts at" value={minuteLabel(num(a, 'localQuietStart', 1320))} onClick={() => kit.askTime('Local AI pause start', 'localQuietStart', num(a, 'localQuietStart', 1320))} />
          <SettingRow title="Pause ends at" value={minuteLabel(num(a, 'localQuietEnd', 420))} onClick={() => kit.askTime('Local AI pause end', 'localQuietEnd', num(a, 'localQuietEnd', 420))} />
        </>}
        <div className="action-row">
          <Button onClick={() => setEngine(true)}>Engine diagnostics</Button>
          <Button onClick={() => setClearArchive(true)}>Clear local AI archive</Button>
        </div>
        <Hint>Local AI automatically follows Quiet hours, Snooze and Do Not Disturb under Notifications, and shares one AI worker across up to 6 cameras.</Hint>
      </SettingsCard>
    )}

    {zoneCamera && (
      <ZoneEditor cameraKey={zoneCamera.key} cameraName={zoneCamera.name} initialRaw={zoneFor(zoneCamera.key)}
        onClose={() => setZoneCamera(null)}
        onSave={serialized => kit.set('alerts', 'aiZone:' + zoneCamera.key, serialized)} />
    )}
    {motionTest && currentCam && <MotionTest cameraKey={currentCam.key} camera={currentCam.name} zoneRaw={zoneFor(currentCam.key)} onClose={() => setMotionTest(false)} />}
    {engine && <EngineDiagnostics onClose={() => setEngine(false)} />}
    {clearArchive && <ConfirmDialog title="Clear Local AI archive?" confirm="Clear archive"
      message="This deletes all saved Local AI snapshots and clips stored on this computer. Vivint cloud history is not affected."
      onClose={() => setClearArchive(false)}
      onConfirm={() => { setClearArchive(false); void api.clearLocalEvents().then(() => app.setStatus('Local AI archive cleared.'), e => app.setStatus(message(e))) }} />}
  </>
}
