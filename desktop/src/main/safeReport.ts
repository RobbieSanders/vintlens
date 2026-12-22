// "Copy safe report": app, computer and diagnostics summary for bug reports. Built only from
// the diagnostics store and settings; camera names are replaced and identifiers masked.
import { cpus, freemem, release, totalmem, version as osVersion } from 'node:os'
import { app, screen } from 'electron'
import type { AlertExtras, AlertPreferences } from './alertPrefs'
import type { AccessController } from './access'
import type { AlertService } from './alertService'
import { encoderStatus, ffmpegPath, relayStatus, relayTrace, streamFixSummary } from './media/ffmpeg'
import type { AppSession } from './session'
import type { Stores } from './store'
import type { SessionVault } from './vault'
import { clipReport, display, engineReport, notificationReport, sanitize } from '../shared/reports'
import type { DiagnosticsSnapshot } from '../shared/types'

export interface SafeReportDeps {
  access: AccessController
  alerts: AlertService
  options: AlertPreferences
  extras: AlertExtras
  vault: SessionVault
  stores: Stores
  session: AppSession
  renderer: Record<string, unknown>
  liveSummary?: () => string
}

const gib = (bytes: number): string => (bytes / 1073741824).toFixed(1) + ' GiB'
const yes = (v: boolean): string => (v ? 'On' : 'Off')

export async function buildSafeReport(d: SafeReportDeps): Promise<string> {
  const { options, stores } = d
  const a = (key: string, fallback: boolean): boolean => options.get(key, fallback)
  const snapshot: DiagnosticsSnapshot = {
    values: stores.diagnostics.all(), monitoring: d.alerts.monitoring(), quietNow: options.quietNow(), pollSeconds: options.pollSeconds(),
    durationSeconds: options.durationSeconds(), testDurationSeconds: options.testDurationSeconds(), historyLocalTime: options.get('historyLocalTime', false)
  }
  const sessionEnd = d.vault.sessionEnd()
  const primary = screen.getPrimaryDisplay()
  const cpu = cpus()
  const trimmed = !ffmpegPath().includes('ffmpeg-static')
  const layoutNum = stores.layout.num('layout', 5)
  const localCams = options.effectiveLocalCameras(d.vault.sessionMarker(), d.session.cameras)
  const lines = [
    'ArgusView safe diagnostic report',
    `Generated: ${display(Date.now())}`,
    'Contains no passwords, tokens, addresses, camera names, account IDs or video.',
    '',
    '== APP & COMPUTER ==',
    `App: ArgusView for Windows ${app.getVersion()} (Electron ${process.versions.electron}, Chromium ${process.versions.chrome}, Node ${process.versions.node})`,
    `Windows: ${osVersion()} (build ${release()}, ${process.arch})`,
    `CPU: ${cpu[0]?.model?.trim() ?? 'Unknown'} · ${cpu.length} logical cores · RAM ${gib(totalmem())} total, ${gib(freemem())} free`,
    `Displays: ${screen.getAllDisplays().length} · primary ${primary.size.width}x${primary.size.height} @ ${primary.scaleFactor}x`,
    `Video decoding: H.264 ${d.renderer.h264 ? 'supported' : 'unknown'} · HEVC ${d.renderer.hevc ? 'supported' : 'not supported'} · compatibility mode ${yes(stores.app.bool('transcodeVideo', false))} · conversion encoder ${encoderStatus()}`,
    `Per-camera video fixes: ${streamFixSummary()}`,
    `FFmpeg build: ${trimmed ? 'ArgusView trimmed (LGPL)' : 'ffmpeg-static (GPL)'}`,
    `Camera password relay: ${relayStatus()}`,
    '',
    '== SESSION & SETTINGS ==',
    `App PIN configured: ${d.vault.appLock.exists() ? 'Yes' : 'No'} · camera sources: ${d.vault.sources.list().length} · cloud sign-in ${sessionEnd > 0 ? `expires in ${Math.max(0, Math.ceil((sessionEnd - Date.now()) / 86400000))} day(s)` : 'not active'}`,
    `PIN mode: ${stores.security.str('mode', 'balanced')} · idle lock ${yes(a('idleLock', false))} · lock after sleep ${yes(stores.security.bool('sleep', false))}`,
    `Cameras discovered: ${d.session.cameras.length} · dashboard layout ${layoutNum === 0 ? 'Auto' : layoutNum === 5 ? 'Spotlight' : layoutNum} · keep a camera connected ${stores.app.str('keepConnected', '') ? 'On' : 'Off'}`,
    `Notifications: ${yes(options.enabled())} · monitoring ${snapshot.monitoring ? 'running' : 'stopped'} · instant alerts ${yes(options.realtime())} · do not disturb ${yes(a('dnd', false))} · snoozed ${yes(options.snoozedNow())}`,
    `Alert events: doorbell ${yes(a('doorbell', true))}, people ${yes(a('person', a('motion', false)))}, lingering ${yes(a('linger', true))}, motion ${yes(a('motion', false))} · preset ${options.profile()}`,
    `Alarm modes: home ${yes(a('stay', true))}, away ${yes(a('away', true))}, disarmed ${yes(a('disarmed', false))} · quiet hours ${yes(a('quietEnabled', false))}`,
    `Popup: ${a('overlay', false) ? 'ArgusView popup' : 'Windows notification'} · preview ${options.previewMode()} · hands-free ${yes(a('passivePopup', false))} · ${options.size()} ${options.position()} (${options.display()})`,
    `Local detection: ${yes(options.localDetectionEnabled())} · ${localCams.length} camera(s) · ${options.localDetectionMode()} · ${options.liveDetectionEngine() ? 'Live' : 'Buffered'} engine · GPU ${yes(options.aiGpu())} · preview ${options.localPreviewMode()} · pause schedule ${yes(a('localQuietEnabled', false))}`,
    '',
    '== NOTIFICATIONS ==', notificationReport(snapshot),
    '',
    '== LOCAL DETECTION ENGINE ==', engineReport(snapshot, options.liveDetectionEngine()),
    '',
    '== PLAYBACK & RECORDINGS ==', clipReport(snapshot),
    '',
    '== LIVE CONNECTIONS ==', d.liveSummary?.() ?? 'Not available',
    '',
    '== CAMERA PASSWORD RELAY (recent) ==', relayTrace(),
    '',
    '== RECENT NOTIFICATION DECISIONS ==', d.extras.report().split('\n\n').slice(0, 20).join('\n\n')
  ]
  return sanitize(lines.join('\n'), d.session.cameras.map(c => c.name))
}
