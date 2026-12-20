import { useState } from 'react'
import { api, message } from '../../api'
import { Button, Dialog, Hint, Section } from '../../components/ui'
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
  return <>
    <Button className="block" primary disabled={busy} onClick={() => {
      setBusy(true)
      api.safeReport(rendererInfo()).then(text => { setReport(text); app.setStatus('Safe report copied to the clipboard.') }, e => app.setStatus(message(e))).finally(() => setBusy(false))
    }}>{busy ? 'Preparing report…' : 'Copy safe report'}</Button>
    <Hint>Copies app version, Windows hardware summary, settings and diagnostics to the clipboard for troubleshooting. Camera names are numbered; passwords, tokens, addresses and IDs are never included.</Hint>
    {report !== null && <Dialog title="Safe report (copied to clipboard)" onClose={() => setReport(null)} wide><pre>{report}</pre></Dialog>}
  </>
}

export function DiagnosticsSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [engine, setEngine] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const report = async (title: string, kind: 'recording-health' | 'event-capability' | 'retrieval'): Promise<void> => {
    if (busy) return
    setBusy(true); app.setStatus('Reading recording capability fields…')
    try { kit.showText(title, await api.report(kind)); app.setStatus(`${title} ready.`) } catch { app.setStatus('Recording diagnostics unavailable. Try again later.') } finally { setBusy(false) }
  }
  const diagnosticsText = (build: (d: DiagnosticsSnapshot) => string, title: string): void => {
    const show = (): void => { api.diagnostics().then(d => kit.showText(title, build(d), show), e => app.setStatus(message(e))) }
    show()
  }
  return <>
    <SettingsCard>
      <Section>Share with the developer</Section>
      <SafeReportButton />
    </SettingsCard>
    <SettingsCard>
      <Section>Live status reports</Section>
      <SettingRow title="Notification diagnostics" subtitle="Polling timing, PubNub connection state, and popup delivery stats." value="View"
        onClick={() => diagnosticsText(notificationReport, 'Notification diagnostics')} />
      <SettingRow title="Detection engine diagnostics" subtitle="Live frame rate, AI inference timings, and buffer health." value="View"
        onClick={() => setEngine(true)} />
      <SettingRow title="Recording request diagnostics" subtitle="Recent Activity clip link resolution and playback timings." value="View"
        onClick={() => diagnosticsText(clipReport, 'Recording request diagnostics')} />
      <SettingRow title="Imported recordings" subtitle="Play MP4 clips exported from the official Vivint app." value="Open"
        onClick={() => app.go({ name: 'recordings', from: 'settings' })} />
    </SettingsCard>
    <Button className="block" onClick={() => setAdvanced(v => !v)}>{advanced ? '▾  Hide advanced troubleshooting' : '▸  Show advanced troubleshooting'}</Button>
    {advanced && <>
      <SettingsCard>
        <Section>Popup & polling tuning</Section>
        {kit.toggle('Use software decoder for popup live previews', 'softwarePreview', false)}
        {kit.toggle('Reduce popup live preview buffering', 'fastPreviewBuffer', false)}
        {kit.pick('Backup event check interval (seconds)', 'pollSeconds', ['15', '30', '60'], '15')}
        {kit.pick('Test popup duration (seconds)', 'testDuration', ['15', '30', '60', '120', '180', '300'], '60')}
        <div className="toolbar">
          <Button onClick={() => void testNotification(app, true)}>Test popup in 15 seconds</Button>
          <Button onClick={() => void api.dismissAlert()}>Dismiss active popup</Button>
        </div>
        <Hint>Normally leave these unchanged unless troubleshooting popup performance or timing.</Hint>
      </SettingsCard>
      <SettingsCard>
        <Section>Storage & history tools</Section>
        <SettingRow title="Camera recording & storage health" disabled={busy} value="Inspect" onClick={() => void report('Camera recording & storage health', 'recording-health')} />
        <SettingRow title="Smart Drive compatibility" disabled={busy} value="Check" onClick={() => { setBusy(true); app.setStatus('Checking for a compatible Smart Drive…'); api.report('smart-drive').then(t => app.setStatus(t), () => app.setStatus('Recording compatibility could not be checked.')).finally(() => setBusy(false)) }} />
        <SettingRow title="Event recording capability report" disabled={busy} value="Inspect" onClick={() => void report('Event recording capability report', 'event-capability')} />
        <SettingRow title="Recording retrieval investigation" disabled={busy} value="Inspect" onClick={() => void report('Recording retrieval investigation', 'retrieval')} />
        {kit.toggle('History timestamps without timezone use this computer’s local time', 'historyLocalTime', false)}
        <Hint>Default UTC. Only change when timestamps differ from Vivint.</Hint>
      </SettingsCard>
    </>}
    {engine && <EngineDiagnostics onClose={() => setEngine(false)} />}
  </>
}
