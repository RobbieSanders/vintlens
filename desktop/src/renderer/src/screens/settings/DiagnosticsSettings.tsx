import { useState } from 'react'
import { api, message } from '../../api'
import { Button, Dialog, Hint, Section } from '../../components/ui'
import { useApp } from '../../state'
import { clipReport, notificationReport } from '../../../../shared/reports'
import type { DiagnosticsSnapshot } from '../../../../shared/types'
import type { Kit } from './kit'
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
    <Hint>Copies app version, Windows and hardware summary, settings and diagnostics to the clipboard for a bug report. Camera names are replaced with numbers; passwords, tokens, addresses, account IDs and video are never included. Review it before sharing.</Hint>
    {report !== null && <Dialog title="Safe report (copied to clipboard)" onClose={() => setReport(null)} wide><pre>{report}</pre></Dialog>}
  </>
}

export function DiagnosticsSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [engine, setEngine] = useState(false)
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
    <Section>Share with the developer</Section>
    <SafeReportButton />
    <Section>Notifications & playback</Section>
    <Button className="block" onClick={() => diagnosticsText(notificationReport, 'Notification diagnostics')}>Notification diagnostics</Button>
    <Button className="block" onClick={() => setEngine(true)}>Detection engine diagnostics</Button>
    <Button className="block" onClick={() => diagnosticsText(clipReport, 'Recording request diagnostics')}>Recording request diagnostics</Button>
    <Section>Notification troubleshooting</Section>
    {kit.toggle('Use software decoder for live previews', 'softwarePreview', false)}
    {kit.toggle('Reduce live preview buffering', 'fastPreviewBuffer', false)}
    {kit.pick('Backup event check interval (seconds)', 'pollSeconds', ['15', '30', '60'], '15')}
    <Hint>These advanced options can affect compatibility, speed and network use. Normally leave them unchanged.</Hint>
    {kit.pick('Test popup duration (seconds)', 'testDuration', ['15', '30', '60', '120', '180', '300'], '60')}
    <Button className="block" onClick={() => void testNotification(app, true)}>Test popup in 15 seconds</Button>
    <Button className="block" onClick={() => void api.dismissAlert()}>Dismiss active popup</Button>
    <Section>Storage & advanced reports</Section>
    <Button className="block" disabled={busy} onClick={() => void report('Camera recording & storage health', 'recording-health')}>Camera recording & storage health</Button>
    <Button className="block" disabled={busy} onClick={() => { setBusy(true); app.setStatus('Checking for a compatible Smart Drive…'); api.report('smart-drive').then(t => app.setStatus(t), () => app.setStatus('Recording compatibility could not be checked.')).finally(() => setBusy(false)) }}>Smart Drive compatibility</Button>
    <Button className="block" disabled={busy} onClick={() => void report('Event recording capability report', 'event-capability')}>Event recording capability report</Button>
    <Button className="block" disabled={busy} onClick={() => void report('Recording retrieval investigation', 'retrieval')}>Recording retrieval investigation</Button>
    <Button className="block" onClick={() => app.go({ name: 'recordings', from: 'settings' })}>Imported recordings / local playback test</Button>
    {kit.toggle('History timestamps without timezone use this computer’s local time', 'historyLocalTime', false)}
    <Hint>Default UTC. Only change when timestamps differ from Vivint.</Hint>
    {engine && <EngineDiagnostics onClose={() => setEngine(false)} />}
  </>
}
