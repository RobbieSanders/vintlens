import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { Button, Dialog, Hint } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { useApp } from '../../state'
import { clipReport, notificationReport } from '../../../../shared/reports'
import type { DiagnosticsSnapshot } from '../../../../shared/types'
import { SettingRow, SettingsCard, type Kit } from './kit'
import { EngineDiagnostics, testNotification } from './tools'

/** Decoder capabilities included in the safe report (no device identifiers). */
function rendererInfo(): Record<string, unknown> {
  const supported = (mime: string): boolean => { try { return MediaSource.isTypeSupported(mime) } catch { return false } }
  return { h264: supported('video/mp4; codecs="avc1.640028"'), hevc: supported('video/mp4; codecs="hvc1.1.6.L120.90"') || supported('video/mp4; codecs="hev1.1.6.L120.90"') }
}

export function SafeReportButton(): React.JSX.Element {
  const app = useApp()
  const [report, setReport] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  return <>
    <Button className="block" primary disabled={busy} onClick={() => {
      setBusy(true)
      api.safeReport(rendererInfo()).then(text => { if (alive.current) { setReport(text); app.setStatus('Safe report copied to the clipboard.') } }, e => { if (alive.current) app.setStatus(message(e)) }).finally(() => { if (alive.current) setBusy(false) })
    }}>{busy ? 'Preparing report…' : <><Icon name="clipboard" size={15} /> Copy problem report</>}</Button>
    <Hint>Copies details about ArgusView and your settings so you can paste them to the developer. Camera names are replaced with numbers, and passwords, sign-in info and addresses are never included.</Hint>
    {report !== null && <Dialog title="Problem report (copied — just paste it)" onClose={() => setReport(null)} wide><pre>{report}</pre></Dialog>}
  </>
}

export function DiagnosticsSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [engine, setEngine] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const report = async (title: string, kind: 'recording-health' | 'event-capability' | 'retrieval'): Promise<void> => {
    if (busy) return
    setBusy(true); app.setStatus('Checking with your camera sources…')
    try { const text = await api.report(kind); if (alive.current) { kit.showText(title, text); app.setStatus(`${title} ready.`) } }
    catch { if (alive.current) app.setStatus('Couldn’t get that information right now. Try again later.') }
    finally { if (alive.current) setBusy(false) }
  }
  const diagnosticsText = (build: (d: DiagnosticsSnapshot) => string, title: string): void => {
    const show = (): void => { api.diagnostics().then(d => { if (alive.current) kit.showText(title, build(d), show) }, e => { if (alive.current) app.setStatus(message(e)) }) }
    show()
  }
  return <>
    <SettingsCard tone="hero" icon="lifeBuoy" title="Something not working?" description="Copy a report and send it to the developer. It’s the fastest way to get help.">
      <SafeReportButton />
    </SettingsCard>
    <SettingsCard icon="folder" title="Your recordings">
      <SettingRow title="Play saved clips" subtitle="Open video clips you exported or downloaded from a camera app." value="Open"
        onClick={() => app.go({ name: 'recordings', from: 'settings' })} />
    </SettingsCard>
    <SettingsCard icon="cpu" title="Behind the scenes" description="Live technical details. Mostly useful when the developer asks for them.">
      <SettingRow title="Alerts" subtitle="How quickly alerts are arriving and being shown." value="View"
        onClick={() => diagnosticsText(notificationReport, 'Alert details')} />
      <SettingRow title="Smart detection" subtitle="How fast each camera is being checked." value="View"
        onClick={() => setEngine(true)} />
      <SettingRow title="Activity video playback" subtitle="How recent Activity clips were found and loaded." value="View"
        onClick={() => diagnosticsText(clipReport, 'Activity playback details')} />
    </SettingsCard>
    <Button className="block" onClick={() => setAdvanced(v => !v)}><Icon name={advanced ? 'chevronDown' : 'chevronRight'} size={15} />{advanced ? 'Hide expert tools' : 'Show expert tools'}</Button>
    {advanced && <>
      <SettingsCard icon="sliders" title="Popup fine-tuning" description="Leave these alone unless popups are slow, choppy or late.">
        {kit.toggle('Safer popup video', 'softwarePreview', false, 'Try this if popup video is black or glitchy.')}
        {kit.toggle('Faster popup video start', 'fastPreviewBuffer', false, 'Starts video sooner, but it may stutter a little.')}
        {kit.pick('Backup check for new events (seconds)', 'pollSeconds', ['15', '30', '60'], '15')}
        {kit.pick('Test popup stays for (seconds)', 'testDuration', ['15', '30', '60', '120', '180', '300'], '60')}
        <div className="action-row">
          <Button onClick={() => void testNotification(app, true)}>Test popup in 15 seconds</Button>
          <Button onClick={() => void api.dismissAlert().catch(() => {})}>Close popup</Button>
        </div>
      </SettingsCard>
      <SettingsCard icon="hub" title="Cloud recording checks" description="Reports about how connected cloud sources store and share recordings.">
        <SettingRow title="Camera storage health" disabled={busy} value="Check" onClick={() => void report('Camera storage health', 'recording-health')} />
        <SettingRow title="Smart Drive support" disabled={busy} value="Check" onClick={() => { setBusy(true); app.setStatus('Checking for a compatible Smart Drive…'); api.report('smart-drive').then(t => { if (alive.current) app.setStatus(t) }, () => { if (alive.current) app.setStatus('Couldn’t check Smart Drive support.') }).finally(() => { if (alive.current) setBusy(false) }) }} />
        <SettingRow title="Event recording support" disabled={busy} value="Check" onClick={() => void report('Event recording support', 'event-capability')} />
        <SettingRow title="Recording download test" disabled={busy} value="Check" onClick={() => void report('Recording download test', 'retrieval')} />
        {kit.toggle('Use this computer’s time zone for Activity times', 'historyLocalTime', false, 'Only turn on if times in Activity don’t match your camera app.')}
      </SettingsCard>
    </>}
    {engine && <EngineDiagnostics onClose={() => setEngine(false)} />}
  </>
}
