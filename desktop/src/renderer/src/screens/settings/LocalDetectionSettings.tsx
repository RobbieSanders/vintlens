import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, ConfirmDialog, Hint, SourceTag, Toggle } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { bool, minuteLabel, num, orderCameras, str, useApp } from '../../state'
import { zoneFriendly } from '../../../../shared/zones'
import type { AiHardwareProfile, CameraAiStatus, PrefValue } from '../../../../shared/types'
import { MoreOptions, SegmentRow, SettingRow, SettingsCard, SettingsTabs, Subhead, previewLabel, previewMode, type Kit } from './kit'
import { ZoneEditor } from './ZoneEditor'
import { EngineDiagnostics, MotionTest } from './tools'

const PER_CAM_BOOLS = ['aiDetectPerson', 'aiDetectVehicle', 'aiDetectAnimal', 'aiIgnoreStatic', 'aiNight', 'localAlwaysAlert', 'aiScheduleEnabled'] as const
const PER_CAM_STRS = ['localDetectionMode', 'localMotionSensitivity', 'aiConfirmMode', 'aiQuality', 'aiFraming'] as const
const PER_CAM_NUMS = ['aiLingerSeconds', 'aiCooldownSeconds', 'aiScheduleStart', 'aiScheduleEnd'] as const

// Stored values stay the same; only the words people see are friendlier.
const SENSITIVITY = [
  { value: 'Low', label: 'Low' },
  { value: 'Normal', label: 'Normal' },
  { value: 'High', label: 'High' },
  { value: 'Very high', label: 'Highest' }
]
const sensitivityLabel = (v: string): string => SENSITIVITY.find(s => s.value === v)?.label ?? v
const CONFIRM = [
  { value: 'Responsive', label: 'Fastest' },
  { value: 'Balanced', label: 'Balanced' },
  { value: 'Strict', label: 'Most careful' }
]
const COOLDOWNS = [0, 15, 30, 60, 120, 300]
const cooldownLabel = (sec: number): string => (sec <= 0 ? 'Smart' : sec < 60 ? `${sec} seconds` : sec === 60 ? '1 minute' : `${sec / 60} minutes`)
const QUALITY_NAME = { accurate: 'Best accuracy', fast: 'Light & fast' } as const
type SdTab = 'cameras' | 'speed' | 'clips'

export function LocalDetectionSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const a = kit.a
  const [tab, setTab] = useState<SdTab>(() => (app.settingsTab === 'speed' || app.settingsTab === 'clips' ? app.settingsTab : 'cameras'))
  useEffect(() => {
    if (app.settingsTab === 'cameras' || app.settingsTab === 'speed' || app.settingsTab === 'clips') {
      setTab(app.settingsTab)
      app.setSettingsTab('')
    }
  }, [app.settingsTab]) // eslint-disable-line react-hooks/exhaustive-deps
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [activeKey, setActiveKey] = useState('')
  const [swapSeq, setSwapSeq] = useState(0)
  const [connector, setConnector] = useState<{ x1: number; x2: number; y1: number; y2: number } | null>(null)
  const [zoneCamera, setZoneCamera] = useState<{ key: string; name: string } | null>(null)
  const [motionTest, setMotionTest] = useState(false)
  const [engine, setEngine] = useState(false)
  const [copying, setCopying] = useState(false)
  const [clearArchive, setClearArchive] = useState(false)
  const [archiveDir, setArchiveDir] = useState<{ dir: string; custom: boolean } | null>(null)
  const [statuses, setStatuses] = useState<Record<string, CameraAiStatus>>({})
  const [hardware, setHardware] = useState<AiHardwareProfile | null>(null)

  const selectedRef = useRef<string[]>([])
  const togglingRef = useRef<Promise<void>>(Promise.resolve())
  const togglePendingCount = useRef(0)
  const fetchSeqRef = useRef(0)
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const splitRef = useRef<HTMLDivElement>(null)
  const listCardRef = useRef<HTMLElement>(null)
  const detailCardRef = useRef<HTMLElement>(null)
  const selectedRowRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (togglePendingCount.current > 0) return
    const seq = ++fetchSeqRef.current
    api.localCameras().then(list => {
      if (seq !== fetchSeqRef.current || togglePendingCount.current > 0) return
      selectedRef.current = list
      setSelectedKeys(list)
    }, () => {})
  }, [app.prefs, app.allCameras])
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

  // Only cameras that can stream around the clock can run 24/7 smart detection.
  const allOrdered = orderCameras(app.allCameras, app.prefs.layout)
  const ordered = allOrdered.filter(c => c.capabilities.localAiSupported)
  const unsupported = allOrdered.filter(c => !c.capabilities.localAiSupported)
  const selectedCameras = ordered.filter(c => selectedKeys.includes(c.key))
  const currentCam = ordered.find(c => c.key === activeKey) ?? selectedCameras[0] ?? ordered[0] ?? null
  const currentIndex = currentCam ? ordered.findIndex(c => c.key === currentCam.key) : -1
  const enabled = bool(a, 'localDetectionEnabled', true)

  const selectCamera = useCallback((key: string): void => {
    if (key !== currentCam?.key) setSwapSeq(s => s + 1)
    setActiveKey(key)
  }, [currentCam?.key])

  const measureConnector = useCallback((): void => {
    const split = splitRef.current
    const listCard = listCardRef.current
    const detailCard = detailCardRef.current
    const row = selectedRowRef.current
    if (!split || !listCard || !detailCard || !row) {
      setConnector(prev => (prev ? null : prev))
      return
    }
    const splitRect = split.getBoundingClientRect()
    const listRect = listCard.getBoundingClientRect()
    const detailRect = detailCard.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    // Only show the horizontal bridge when the list and detail cards sit side by side.
    if (detailRect.left <= listRect.right + 4) {
      setConnector(prev => (prev ? null : prev))
      return
    }
    const x1 = Math.round(listRect.right - splitRect.left)
    const x2 = Math.round(detailRect.left - splitRect.left)
    const y1 = Math.round(rowRect.top + rowRect.height / 2 - splitRect.top)
    const detailTop = detailRect.top - splitRect.top
    const detailBottom = detailRect.bottom - splitRect.top
    const y2 = Math.round(Math.max(detailTop + 22, Math.min(detailBottom - 22, y1)))
    setConnector(prev => (prev && prev.x1 === x1 && prev.x2 === x2 && prev.y1 === y1 && prev.y2 === y2 ? prev : { x1, x2, y1, y2 }))
  }, [])

  useLayoutEffect(() => {
    if (!enabled || tab !== 'cameras' || !currentCam) {
      setConnector(null)
      return
    }
    measureConnector()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measureConnector)
    if (splitRef.current) ro.observe(splitRef.current)
    if (listCardRef.current) ro.observe(listCardRef.current)
    if (detailCardRef.current) ro.observe(detailCardRef.current)
    window.addEventListener('resize', measureConnector)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measureConnector)
    }
  }, [enabled, tab, currentCam?.key, ordered.length, selectedKeys, measureConnector])

  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(a, key)
  const camBool = (camKey: string, base: string, fallback: boolean): boolean =>
    has(base + ':' + camKey) ? bool(a, base + ':' + camKey, fallback) : bool(a, base, fallback)
  const camStr = (camKey: string, base: string, fallback: string): string =>
    has(base + ':' + camKey) ? str(a, base + ':' + camKey, fallback) : str(a, base, fallback)
  const camNum = (camKey: string, base: string, fallback: number): number =>
    has(base + ':' + camKey) ? num(a, base + ':' + camKey, fallback) : num(a, base, fallback)
  const zoneFor = (key: string): string => str(a, 'aiZone:' + key, '') || str(a, 'aiZone', 'Full frame')

  const toggleCamera = (key: string): void => {
    togglePendingCount.current++
    fetchSeqRef.current++
    togglingRef.current = togglingRef.current.then(async () => {
      try {
        const current = selectedRef.current
        const activeSet = new Set(ordered.map(c => c.key))
        const validCurrent = current.filter(k => activeSet.has(k))
        const turningOn = !validCurrent.includes(key)
        if (turningOn && validCurrent.length >= 6) {
          app.setStatus('Smart detection can watch up to 6 cameras at once. Turn one off first.')
          return
        }
        const next = turningOn ? [...validCurrent, key] : validCurrent.filter(k => k !== key)
        selectedRef.current = next
        setSelectedKeys(next)
        if (turningOn) selectCamera(key)
        const p = await api.setLocalCameras(next)
        app.setPrefs(p)
        if (togglePendingCount.current <= 1) {
          const synced = await api.localCameras()
          if (togglePendingCount.current <= 1) {
            selectedRef.current = synced
            setSelectedKeys(synced)
          }
        }
      } catch (e) {
        app.setStatus(message(e))
      } finally {
        togglePendingCount.current = Math.max(0, togglePendingCount.current - 1)
      }
    })
  }

  const lookingFor = (key: string): string => {
    const what: string[] = []
    if (camBool(key, 'aiDetectPerson', true)) what.push('people')
    if (camBool(key, 'aiDetectVehicle', false)) what.push('vehicles')
    if (camBool(key, 'aiDetectAnimal', false)) what.push('animals')
    if (!what.length) what.push('people')
    return what.length === 1 ? what[0] : `${what.slice(0, -1).join(', ')} & ${what[what.length - 1]}`
  }

  const cameraSummary = (key: string): string => {
    const isAi = camStr(key, 'localDetectionMode', 'AI person') !== 'Basic motion'
    const sens = sensitivityLabel(camStr(key, 'localMotionSensitivity', 'Normal'))
    const parts = [isAi ? `Looking for ${lookingFor(key)}` : 'Any movement', `${sens} sensitivity`, zoneFriendly(zoneFor(key))]
    if (camBool(key, 'localAlwaysAlert', false)) parts.push('alerts 24/7')
    return parts.join(' · ')
  }

  const copySettingsToAll = async (): Promise<void> => {
    if (!currentCam || ordered.length < 2) return
    setCopying(true)
    try {
      const srcIsBasic = camStr(currentCam.key, 'localDetectionMode', 'AI person') === 'Basic motion'
      const targets = (selectedCameras.length > 1 ? selectedCameras : ordered).filter(c => c.key !== currentCam.key)
      let latest = app.prefs
      for (let i = 0; i < targets.length; i += 6) {
        const chunk = targets.slice(i, i + 6)
        const batch: Record<string, PrefValue> = {}
        for (const target of chunk) {
          for (const base of PER_CAM_BOOLS) {
            batch[base + ':' + target.key] = camBool(currentCam.key, base, base === 'aiDetectPerson' || base === 'aiIgnoreStatic')
          }
          for (const base of PER_CAM_STRS) {
            const def = base === 'localDetectionMode' ? 'AI person' : base === 'localMotionSensitivity' ? 'Normal' : base === 'aiConfirmMode' ? 'Balanced' : base === 'aiQuality' ? 'SD' : 'Full view'
            const val = camStr(currentCam.key, base, def)
            batch[base + ':' + target.key] = base === 'aiQuality' && val === 'HD' && !target.qualities.includes('HD') ? 'SD' : val
          }
          for (const base of PER_CAM_NUMS) {
            const def = base === 'aiScheduleStart' ? 22 * 60 : base === 'aiScheduleEnd' ? 6 * 60 : base === 'aiCooldownSeconds' ? (srcIsBasic ? 60 : 0) : 0
            batch[base + ':' + target.key] = camNum(currentCam.key, base, def)
          }
        }
        latest = await api.setPrefs('alerts', batch)
      }
      app.setPrefs(latest)
      const scopeLabel = selectedCameras.length > 1 ? 'watched' : 'other'
      app.setStatus(`Copied ${currentCam.name}’s settings to ${targets.length} ${scopeLabel} camera${targets.length === 1 ? '' : 's'}. Detection areas were left as they are.`)
    } catch (e) {
      app.setStatus(message(e))
    } finally {
      setCopying(false)
    }
  }

  const toggleObjectClass = (key: string, field: 'aiDetectPerson' | 'aiDetectVehicle' | 'aiDetectAnimal'): void => {
    const next = !camBool(key, field, field === 'aiDetectPerson')
    const p = field === 'aiDetectPerson' ? next : camBool(key, 'aiDetectPerson', true)
    const v = field === 'aiDetectVehicle' ? next : camBool(key, 'aiDetectVehicle', false)
    const an = field === 'aiDetectAnimal' ? next : camBool(key, 'aiDetectAnimal', false)
    if (!p && !v && !an) {
      app.setStatus('Pick at least one thing for this camera to look for.')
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

  const modelMode = str(a, 'aiModelMode', 'Auto')
  const gpuMode = has('aiGpuMode') ? str(a, 'aiGpuMode', 'Auto') : (bool(a, 'aiGpu', false) ? 'On' : 'Auto')
  const clipSec = num(a, 'localClipSeconds', 10)
  const capMb = num(a, 'localEventsCapMb', 500)
  const hasAccurate = hardware?.hasAccurateModel ?? true
  const wantAccurate = modelMode === 'Accurate' || (modelMode === 'Auto' && hardware?.recommendedModel === 'accurate')
  const effectiveModel: 'accurate' | 'fast' = wantAccurate && hasAccurate ? 'accurate' : 'fast'
  const effectiveGpu = effectiveModel === 'fast' && (gpuMode === 'On' || (gpuMode === 'Auto' && !!hardware?.recommendedGpu))
  const qualityValue = modelMode === 'Accurate'
    ? (hasAccurate ? QUALITY_NAME.accurate : `${QUALITY_NAME.fast} (accurate model not installed)`)
    : modelMode === 'Fast' ? QUALITY_NAME.fast
    : `Automatic${hardware ? ` · ${QUALITY_NAME[effectiveModel]}` : ''}`
  const gpuValue = effectiveModel === 'accurate'
    ? 'CPU (D-FINE-M)'
    : gpuMode === 'On' ? 'Always' : gpuMode === 'Off' ? 'Never' : `Automatic${hardware ? ` · ${effectiveGpu ? 'On' : 'Off'}` : ''}`
  const watching = ordered.filter(c => selectedKeys.includes(c.key)).length

  const statusBadge = (key: string): { text: string; tone: string; detail?: string } | null => {
    const snoozeUntil = num(a, 'snoozeCam:' + key, 0)
    if (snoozeUntil > Date.now()) return { text: `Snoozed until ${new Date(snoozeUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`, tone: 'paused' }
    const st = statuses[key]
    if (!selectedKeys.includes(key) || !st) return null
    const detail = `${st.fps > 0 ? `${st.fps} frames/sec` : ''}${st.inferenceMs > 0 ? ` · ${st.inferenceMs} ms per check` : ''}${st.error ? ` · ${st.error}` : ''}`
    if (st.state === 'monitoring') return { text: 'Watching', tone: 'monitoring', detail }
    if (st.state === 'connecting') return { text: 'Starting…', tone: 'connecting', detail }
    if (st.state === 'error') return { text: 'Having trouble · retrying', tone: 'error', detail }
    return { text: 'Paused', tone: 'paused', detail: st.status }
  }
  const currentBadge = currentCam ? statusBadge(currentCam.key) : null

  const tabs: { value: SdTab; label: string; icon: string; badge?: string }[] = [
    { value: 'cameras', label: 'Cameras', icon: 'camera', badge: `${watching}/${ordered.length}` },
    { value: 'speed', label: 'Speed & hardware', icon: 'cpu' },
    { value: 'clips', label: 'Schedule & clips', icon: 'calendar' }
  ]

  return <>
    <div className={`sd-master${enabled ? ' on' : ''}`}>
      <span className="sd-master-icon" aria-hidden="true"><Icon name="sparkles" size={20} /></span>
      <div className="sd-master-text">
        <div className="sd-master-title">
          Smart detection
          <span className={`sd-state${enabled ? ' on' : ''}`}>{enabled ? 'On' : 'Off'}</span>
        </div>
        <div className="sd-master-desc">
          Tells people, vehicles and animals apart from shadows, bugs and swaying trees — right here on this computer. Nothing is uploaded anywhere.
        </div>
        {enabled && (
          <div className="status-chips sd-master-chips">
            <span className="status-chip good"><Icon name="target" size={13} />{hardware ? QUALITY_NAME[effectiveModel] : 'Checking your computer…'}</span>
            {hardware && <span className="status-chip"><Icon name={effectiveGpu ? 'gpu' : 'cpu'} size={13} />{effectiveGpu ? 'Using your graphics card' : 'Using your processor'}</span>}
            <span className="status-chip"><Icon name="camera" size={13} />{watching} of {ordered.length} camera{ordered.length === 1 ? '' : 's'} watched</span>
          </div>
        )}
      </div>
      <div className="sd-master-toggle" role="switch" aria-checked={enabled} aria-label="Use smart detection" tabIndex={0}
        title={enabled ? 'On — you’ll get fast alerts for the cameras you choose below.' : 'Off — you’ll only get the alerts your camera sources send.'}
        onClick={() => kit.set('alerts', 'localDetectionEnabled', !enabled)}
        onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); kit.set('alerts', 'localDetectionEnabled', !enabled) } }}>
        <span className="sd-master-toggle-text">
          <span className="toggle-label">Use smart detection</span>
          <span className="toggle-sub">{enabled ? 'On — fast alerts for the cameras you choose.' : 'Off — only your camera sources’ own alerts.'}</span>
        </span>
        <span className={`switch${enabled ? ' on' : ''}`} />
      </div>
    </div>

    {enabled && <SettingsTabs label="Smart detection sections" value={tab} tabs={tabs} onChange={setTab} />}

    {enabled && tab === 'cameras' && (
      <div ref={splitRef} className="sd-split sd-master-detail" role="tabpanel" aria-labelledby="stab-cameras">
        <SettingsCard cardRef={listCardRef} icon="camera" title="Watched cameras" description="Turn on the cameras to watch (up to 6). Select one to edit its settings."
          actions={<span className="card-count" title={`${watching} of ${ordered.length} watched`}>{watching}/{ordered.length}</span>}>
          {ordered.map((cam, idx) => {
            const active = selectedKeys.includes(cam.key)
            const selected = currentCam?.key === cam.key
            const badge = statusBadge(cam.key)
            const snoozed = num(a, 'snoozeCam:' + cam.key, 0) > Date.now()
            return (
              <div key={cam.key} ref={el => { if (el) rowRefs.current.set(cam.key, el); else rowRefs.current.delete(cam.key); if (selected) selectedRowRef.current = el }}
                className={`manage-row clickable sd-cam-row${active ? '' : ' muted-row'}${selected ? ' selected-row' : ''}`}
                role="button" tabIndex={0} aria-pressed={selected}
                title={selected ? `Currently editing ${cam.name}` : `Edit ${cam.name} settings`}
                onClick={() => selectCamera(cam.key)}
                onKeyDown={e => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectCamera(cam.key) }
                  else if (e.key === 'ArrowDown' && idx < ordered.length - 1) {
                    e.preventDefault()
                    const nextKey = ordered[idx + 1].key
                    selectCamera(nextKey)
                    rowRefs.current.get(nextKey)?.focus()
                  } else if (e.key === 'ArrowUp' && idx > 0) {
                    e.preventDefault()
                    const prevKey = ordered[idx - 1].key
                    selectCamera(prevKey)
                    rowRefs.current.get(prevKey)?.focus()
                  }
                }}>
                <span className={`cam-dot${active ? ' on' : ''}`} aria-hidden="true" />
                <div className="manage-info">
                  <div className="manage-name">
                    {cam.name}
                    {cam.sourceName && <SourceTag name={cam.sourceName} providerId={cam.providerId} />}
                    {badge && <span className={`ai-status-pill ${badge.tone}`} title={badge.detail || undefined}>{badge.text}</span>}
                  </div>
                  <div className="manage-meta" title={active ? cameraSummary(cam.key) : undefined}>
                    {active ? cameraSummary(cam.key) : 'Not watched · you’ll still get its source’s own alerts'}
                  </div>
                </div>
                <div className="manage-actions" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                  {snoozed && <Button className="small" onClick={() => { void api.snoozeCamera(cam.key, 0).then(app.setPrefs) }}>Unsnooze</Button>}
                  <span className={`switch${active ? ' on' : ''}`} role="switch" aria-checked={active} aria-label={`Watch ${cam.name}`} tabIndex={0}
                    onClick={() => toggleCamera(cam.key)}
                    onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleCamera(cam.key) } }} />
                </div>
                <span className={`sd-cam-chevron${selected ? ' on' : ''}`} aria-hidden="true">
                  <Icon name="chevronRight" size={14} strokeWidth={selected ? 2.2 : 1.75} />
                </span>
              </div>
            )
          })}
          {!ordered.length && !unsupported.length && <Hint>No cameras yet. Use Settings › Cameras › Refresh camera list.</Hint>}
          {unsupported.length > 0 && (
            <div className="capability-hint" role="note">
              <Icon name="battery" size={14} />
              <span>
                <b>{unsupported.length === 1 ? unsupported[0].name : `${unsupported.length} cameras`}</b>
                {unsupported.length === 1 ? ' isn’t' : ' aren’t'} listed because battery and on-demand cameras only wake up when something happens, so they can’t run smart detection around the clock. You’ll still get {unsupported.length === 1 ? 'its' : 'their'} own motion alerts.
              </span>
            </div>
          )}
        </SettingsCard>

        {connector && (Math.abs(connector.y1 - connector.y2) <= 1 ? (
          <div className="sd-connector" aria-hidden="true"
            style={{ left: connector.x1 - 1, width: Math.max(0, connector.x2 - connector.x1 + 2), top: connector.y1 }}>
            <span className="sd-connector-dot" />
            <span className="sd-connector-line" />
            <span className="sd-connector-tip" />
          </div>
        ) : (
          <svg className="sd-connector-svg" aria-hidden="true">
            <path className="sd-connector-path"
              d={`M ${connector.x1} ${connector.y1} C ${(connector.x1 + connector.x2) / 2} ${connector.y1}, ${(connector.x1 + connector.x2) / 2} ${connector.y2}, ${connector.x2 - 2} ${connector.y2}`} />
            <circle className="sd-connector-svg-dot" cx={connector.x1} cy={connector.y1} r={3.2} />
            <path className="sd-connector-svg-tip" d={`M ${connector.x2 - 6} ${connector.y2 - 4.5} L ${connector.x2} ${connector.y2} L ${connector.x2 - 6} ${connector.y2 + 4.5}`} />
          </svg>
        ))}

        {currentCam ? (
          <SettingsCard cardRef={detailCardRef} className="sd-detail-card" icon="sliders" title={`${currentCam.name} settings`}
            eyebrow={
              <span key={currentCam.key} className="sd-detail-eyebrow">
                <span>Editing selected camera</span>
                {ordered.length > 1 && <span className="sd-detail-pos">· {currentIndex + 1} of {ordered.length}</span>}
              </span>
            }
            titleContent={
              <span key={currentCam.key} className="sd-detail-title">
                <span className={`cam-dot${camActive ? ' on' : ''}`} aria-hidden="true" />
                <span className="sd-detail-name">{currentCam.name}</span>
                {currentCam.sourceName && <SourceTag name={currentCam.sourceName} providerId={currentCam.providerId} />}
                {currentBadge
                  ? <span className={`ai-status-pill ${currentBadge.tone}`} title={currentBadge.detail || undefined}>{currentBadge.text}</span>
                  : !camActive && <span className="ai-status-pill">Not watched</span>}
              </span>
            }
            description={<span key={currentCam.key} className="sd-detail-desc">Changes below apply only to <b>{currentCam.name}</b>.</span>}
            actions={<Button className="small" primary onClick={() => setMotionTest(true)} title={`Test ${currentCam.name} live`}><Icon name="play" size={13} /> Test live</Button>}>
            {swapSeq > 0 && <span key={swapSeq} className="sd-detail-flash" aria-hidden="true" />}
            {!camActive && (
              <div className="settings-note">
                <span>{currentCam.name} isn’t being watched yet. Changes are saved and start working once you turn it on.</span>
                <Button className="small" primary onClick={() => toggleCamera(ck)}>Turn on</Button>
              </div>
            )}

            <SegmentRow title="Alert me about" icon="eye"
              subtitle={ai ? 'Recognizes what’s actually there, so rain, shadows and bugs won’t set it off.' : 'Any change in the picture. Simpler, but expect more false alarms.'}
              value={ai ? 'ai' : 'basic'}
              options={[{ value: 'ai', label: 'Specific things' }, { value: 'basic', label: 'Any movement' }]}
              onChange={v => kit.set('alerts', 'localDetectionMode:' + ck, v === 'basic' ? 'Basic motion' : 'AI person')} />
            {ai && (
              <div className="object-chips" role="group" aria-label="Things to look for">
                {([['aiDetectPerson', 'person', 'People', true], ['aiDetectVehicle', 'car', 'Vehicles', false], ['aiDetectAnimal', 'paw', 'Animals', false]] as const).map(([field, icon, label, def]) => {
                  const on = camBool(ck, field, def)
                  return (
                    <button key={field} type="button" role="checkbox" aria-checked={on} className={`object-chip${on ? ' on' : ''}`} onClick={() => toggleObjectClass(ck, field)}>
                      <span className="object-icon" aria-hidden="true"><Icon name={icon} size={22} strokeWidth={1.5} /></span>
                      <span>{label}</span>
                      <span className="object-check" aria-hidden="true">{on && <Icon name="check" size={13} strokeWidth={2.2} />}</span>
                    </button>
                  )
                })}
              </div>
            )}
            <SettingRow icon="zone" title="Detection area" subtitle="Watch the whole picture, or draw boxes to focus on a spot or ignore a busy street."
              value={zoneFriendly(zoneFor(ck))} onClick={() => setZoneCamera({ key: ck, name: currentCam.name })} />
            <SegmentRow title="Sensitivity" icon="sliders"
              subtitle={ai ? 'Higher catches smaller or farther-away things, but may cause more false alarms.' : 'Higher reacts to smaller movements.'}
              value={sens} options={SENSITIVITY}
              onChange={v => kit.set('alerts', 'localMotionSensitivity:' + ck, v)} />

            <MoreOptions label="More camera options">
              {ai && <>
                <Subhead>Accuracy</Subhead>
                <SegmentRow title="Double-check before alerting" icon="shieldCheck"
                  subtitle={confirm === 'Responsive' ? 'Alerts the instant something is spotted.' : confirm === 'Strict' ? 'Waits until it’s seen clearly a few times in a row. Hardly ever fooled.' : 'Confirms quickly to avoid one-off mistakes.'}
                  value={confirm} options={CONFIRM}
                  onChange={v => kit.set('alerts', 'aiConfirmMode:' + ck, v)} />
                <Toggle icon="target" label="Ignore things that never move" checked={camBool(ck, 'aiIgnoreStatic', true)} onChange={v => kit.set('alerts', 'aiIgnoreStatic:' + ck, v)}
                  description="Stops alerts about things that are always in view, like a TV, a poster or a parked car." />
                <Toggle icon="moon" label="Improve night vision" checked={camBool(ck, 'aiNight', false)} onChange={v => kit.set('alerts', 'aiNight:' + ck, v)}
                  description="Brightens dark night-vision video so people are easier to spot." />
              </>}

              <Subhead>When it alerts</Subhead>
              <SegmentRow title="When to alert" icon="shield"
                subtitle={alwaysAlert ? 'Any time, even when your alarm is off.' : 'Follows the alarm modes you picked under Notifications.'}
                value={alwaysAlert ? 'always' : 'match'}
                options={[{ value: 'match', label: 'Based on alarm' }, { value: 'always', label: 'Always' }]}
                onChange={v => kit.set('alerts', 'localAlwaysAlert:' + ck, v === 'always')} />
              <Toggle icon="clock" label="Only watch during certain hours" checked={schedEnabled} onChange={v => kit.set('alerts', 'aiScheduleEnabled:' + ck, v)}
                description={schedEnabled ? `Watching from ${minuteLabel(schedStart)} to ${minuteLabel(schedEnd)}.` : 'Watch around the clock.'} />
              {schedEnabled && <div className="time-pair">
                <SettingRow title="From" value={minuteLabel(schedStart)} onClick={() => kit.askTime(`${currentCam.name} · Start watching at`, 'aiScheduleStart:' + ck, schedStart, schedEnd)} />
                <SettingRow title="Until" value={minuteLabel(schedEnd)} onClick={() => kit.askTime(`${currentCam.name} · Stop watching at`, 'aiScheduleEnd:' + ck, schedEnd, schedStart)} />
              </div>}
              {ai && (
                <SegmentRow title="Someone hanging around" icon="walk" subtitle="Send an extra, urgent alert if a person stays in view this long."
                  value={lingerSec} options={[{ value: 0, label: 'Off' }, { value: 15, label: '15s' }, { value: 30, label: '30s' }, { value: 60, label: '60s' }]}
                  onChange={v => kit.set('alerts', 'aiLingerSeconds:' + ck, v)} />
              )}
              <SettingRow icon="bellOff" title="Wait between alerts" subtitle="How long this camera stays quiet after it alerts you."
                value={cooldownLabel(cooldownSec)}
                onClick={() => kit.ask({
                  title: `${currentCam.name} · Wait between alerts`,
                  options: COOLDOWNS.map(cooldownLabel),
                  details: ['Alerts once per visit, then again only after they leave and someone new shows up.', '', '', '', '', ''],
                  selected: cooldownLabel(cooldownSec),
                  apply: (_v, i) => kit.set('alerts', 'aiCooldownSeconds:' + ck, COOLDOWNS[i])
                })} />

              {ai && <>
                <Subhead>Video</Subhead>
                <SegmentRow title="Video detail" icon="video" disabled={!camHasHd}
                  subtitle={camHasHd ? 'High helps spot people farther away, but uses more computer power.' : 'This camera only offers standard video.'}
                  value={quality} options={[{ value: 'SD', label: 'Standard' }, { value: 'HD', label: 'High' }]}
                  onChange={v => kit.set('alerts', 'aiQuality:' + ck, v)} />
                <SegmentRow title="Part of the picture to check" icon="crop" subtitle="Zooming into the center helps with small, far-away subjects on wide cameras."
                  value={framing} options={[{ value: 'Full view', label: 'Whole picture' }, { value: 'Center zoom', label: 'Zoom into center' }]}
                  onChange={v => kit.set('alerts', 'aiFraming:' + ck, v)} />
              </>}

              <div className="action-row">
                <Button onClick={() => setMotionTest(true)}><Icon name="play" size={14} /> Test {currentCam.name} live</Button>
                {ordered.length > 1 && (
                  <Button disabled={copying} onClick={() => void copySettingsToAll()}>{copying ? 'Copying…' : 'Use these settings on other cameras'}</Button>
                )}
              </div>
            </MoreOptions>
          </SettingsCard>
        ) : (
          <SettingsCard icon="sliders" title="Camera settings" description="Pick a camera on the left to adjust it.">
            <Hint>Once you have a camera that supports smart detection, its settings show up here.</Hint>
          </SettingsCard>
        )}
      </div>
    )}

    {enabled && tab === 'speed' && (
      <div role="tabpanel" aria-labelledby="stab-speed" className="sd-panel">
        <SettingsCard icon="bolt" title="Speed & accuracy" description="ArgusView picks what works best for your computer. Most people should leave these on Automatic.">
          {hardware ? (
            <div className="hw-profile-box">
              <div className="hw-profile-title"><Icon name="cpu" size={15} /> Your computer: {hardware.summary}</div>
              <div className="hw-profile-reason">{hardware.reason}</div>
            </div>
          ) : <Hint>Checking your computer…</Hint>}
          <SettingRow icon="target" title="Detection quality"
            subtitle={effectiveModel === 'accurate' ? 'Fewest false alarms, even in busy rooms.' : 'Light on your computer; may be fooled a bit more often.'}
            value={qualityValue}
            onClick={() => kit.ask({
              title: 'Detection quality',
              options: ['Automatic (recommended)', QUALITY_NAME.accurate, QUALITY_NAME.fast],
              details: [
                hardware
                  ? `Right now that’s ${QUALITY_NAME[hardware.recommendedModel]} for your computer. If your computer gets busy, it switches to Light & fast on its own.`
                  : 'Picks the best option for your computer and adjusts on its own if your computer gets busy.',
                'Fewest false alarms. Recognizes people even in tricky scenes with TVs, posters or furniture. Uses more computer power.',
                'Uses very little computer power. Great for older or smaller PCs, but may be fooled a little more often.'
              ],
              selected: modelMode === 'Accurate' ? QUALITY_NAME.accurate : modelMode === 'Fast' ? QUALITY_NAME.fast : 'Automatic (recommended)',
              apply: (_v, i) => kit.set('alerts', 'aiModelMode', ['Auto', 'Accurate', 'Fast'][i])
            })} />
          <SettingRow icon="gpu" title="Use graphics card"
            subtitle={effectiveGpu ? 'Detection runs on your graphics card, keeping your processor free.' : 'Detection runs on your processor.'}
            value={gpuValue}
            onClick={() => kit.ask({
              title: 'Use graphics card',
              options: ['Automatic (recommended)', 'Always', 'Never'],
              details: [
                hardware?.hasCapableGpu
                  ? `Uses your ${hardware.gpuName} so detection is faster and your computer stays responsive.`
                  : 'No suitable graphics card was found, so ArgusView uses your processor.',
                'Always try the graphics card. If it doesn’t work, ArgusView switches back to the processor by itself.',
                'Only use the processor. Pick this if you notice problems in games or other apps.'
              ],
              selected: gpuMode === 'On' ? 'Always' : gpuMode === 'Off' ? 'Never' : 'Automatic (recommended)',
              apply: (_v, i) => kit.set('alerts', 'aiGpuMode', ['Auto', 'On', 'Off'][i])
            })} />
          <Toggle icon="grid" label="Keep watching while the dashboard is open" checked={bool(a, 'localRunOnDashboard', false)} onChange={v => kit.set('alerts', 'localRunOnDashboard', v)}
            description="Normally detection takes a break while you’re looking at your cameras. Turn on if you keep the dashboard open on a second screen." />
          <MoreOptions label="Technical details">
            <SegmentRow title="Video capture method" subtitle="Only switch to Compatibility if detection keeps stopping on its own."
              value={str(a, 'detectionEngine', 'Live')} options={[{ value: 'Live', label: 'Real-time' }, { value: 'Buffered', label: 'Compatibility' }]}
              onChange={v => kit.set('alerts', 'detectionEngine', v)} />
            <div className="tech-note">
              <div><b>Detector:</b> {effectiveModel === 'accurate' ? 'D-FINE-M transformer (COCO 55.1 mAP)' : 'YOLOX-s (COCO 40.5 mAP)'} · ONNX Runtime</div>
              <div><b>Acceleration:</b> {effectiveGpu ? 'DirectML (GPU), CPU fallback' : 'CPU'}</div>
              {hardware && <div><b>Hardware:</b> {hardware.cpuModel} · {hardware.cpuThreads} threads · {hardware.totalRamGb} GB RAM · {hardware.gpuName}</div>}
              <div><b>Pipeline:</b> motion-gated · up to 6 cameras on one shared AI worker</div>
            </div>
            <div className="action-row">
              <Button className="small" onClick={() => setEngine(true)}>Show live engine details</Button>
            </div>
          </MoreOptions>
        </SettingsCard>
      </div>
    )}

    {enabled && tab === 'clips' && (
      <div className="sd-split even" role="tabpanel" aria-labelledby="stab-clips">
        <SettingsCard icon="bell" title="Alerts & schedule" description="How smart detection alerts look, and when it takes a break.">
          <SettingRow icon="window" title="Popup shows" subtitle="Shared with camera source alerts. Change it under Alert popups."
            value={previewLabel(previewMode(a))}
            onClick={() => app.setSettingsCategory('Popups')} />
          <Toggle icon="pause" label="Pause every day at set times" checked={bool(a, 'localQuietEnabled', false)} onChange={v => kit.set('alerts', 'localQuietEnabled', v)}
            description="Turns smart detection off for all cameras during these hours." />
          {bool(a, 'localQuietEnabled', false) && <div className="time-pair">
            <SettingRow title="Pause at" value={minuteLabel(num(a, 'localQuietStart', 1320))} onClick={() => kit.askTime('Pause smart detection at', 'localQuietStart', num(a, 'localQuietStart', 1320), num(a, 'localQuietEnd', 420))} />
            <SettingRow title="Resume at" value={minuteLabel(num(a, 'localQuietEnd', 420))} onClick={() => kit.askTime('Resume smart detection at', 'localQuietEnd', num(a, 'localQuietEnd', 420), num(a, 'localQuietStart', 1320))} />
          </div>}
          <Hint>Smart detection also follows your quiet hours, snooze and Do Not Disturb from Notifications.</Hint>
        </SettingsCard>

        <SettingsCard icon="video" title="Saved clips" description="Keep a short video and photo of each detection in Activity. They’re stored only on this computer.">
          <Toggle label="Save clips of detections" checked={bool(a, 'saveLocalEvents', true)} onChange={v => kit.set('alerts', 'saveLocalEvents', v)} />
          {bool(a, 'saveLocalEvents', true) && <>
            <SegmentRow title="Clip length" value={clipSec}
              options={[{ value: 10, label: '10s' }, { value: 20, label: '20s' }, { value: 30, label: '30s' }]}
              onChange={v => kit.set('alerts', 'localClipSeconds', v)} />
            <SegmentRow title="Space to use" subtitle="The oldest clips are deleted automatically to stay under this."
              value={capMb} options={[{ value: 250, label: '250 MB' }, { value: 500, label: '500 MB' }, { value: 1000, label: '1 GB' }, { value: 2000, label: '2 GB' }]}
              onChange={v => kit.set('alerts', 'localEventsCapMb', v)} />
            <SettingRow icon="folder" title="Save location" subtitle={archiveDir?.dir ?? 'ArgusView’s private folder'}
              value={archiveDir?.custom ? 'Custom folder' : 'Default'}
              onClick={() => { void api.chooseLocalEventsDir().then(res => { if (res) { setArchiveDir(res); app.setStatus(`Clips will now be saved to ${res.dir}`) } }, e => app.setStatus(message(e))) }} />
          </>}
          <div className="action-row">
            {archiveDir?.custom && (
              <Button className="small" onClick={() => { void api.resetLocalEventsDir().then(res => { setArchiveDir(res); app.setStatus('Clips will be saved to the default folder again.') }) }}>Use default folder</Button>
            )}
            <Button className="small danger" onClick={() => setClearArchive(true)}>Delete all saved clips</Button>
          </div>
        </SettingsCard>
      </div>
    )}

    <Hint>These settings only affect ArgusView. They don’t change anything on your cameras or in their own apps.</Hint>

    {zoneCamera && (
      <ZoneEditor cameraKey={zoneCamera.key} cameraName={zoneCamera.name} initialRaw={zoneFor(zoneCamera.key)}
        onClose={() => setZoneCamera(null)}
        onSave={serialized => kit.set('alerts', 'aiZone:' + zoneCamera.key, serialized)} />
    )}
    {motionTest && currentCam && <MotionTest cameraKey={currentCam.key} camera={currentCam.name} zoneRaw={zoneFor(currentCam.key)} onClose={() => setMotionTest(false)} />}
    {engine && <EngineDiagnostics onClose={() => setEngine(false)} />}
    {clearArchive && <ConfirmDialog title="Delete all saved clips?" confirm="Delete clips"
      message="This deletes every smart detection photo and clip saved on this computer. Cloud history from your camera sources isn’t affected."
      onClose={() => setClearArchive(false)}
      onConfirm={() => { setClearArchive(false); void api.clearLocalEvents().then(() => app.setStatus('All saved clips deleted.'), e => app.setStatus(message(e))) }} />}
  </>
}
