// Diagnostic report text shared by the Settings dialogs and the "Copy safe report" bundle.
// Values come from the diagnostics store, which never records credentials, URLs or footage.
import type { DiagnosticsSnapshot } from './types'

const fullFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
export const display = (time: number): string => (time > 0 ? fullFormat.format(time).replace(',', '') : 'None')
export const durationLabel = (seconds: number): string => (seconds < 60 ? `${seconds} seconds` : seconds === 60 ? '1 minute' : `${seconds / 60} minutes`)

/**
 * Removes anything identifying from report text: camera names become "Camera N"; IPv4
 * addresses, e-mail addresses, URLs and long token-like strings are masked.
 */
export function sanitize(text: string, cameraNames: string[]): string {
  let out = text
  const names = [...new Set(cameraNames.map(n => n.trim()).filter(n => n.length > 2))].sort((a, b) => b.length - a.length)
  names.forEach((name, i) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'gi'), `Camera ${names.length - i}`)
  })
  return out
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, '[url]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\[(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:%[a-z0-9_.-]+)?\](?::\d+)?/gi, '[address]')
    .replace(/(?<![A-Za-z0-9:])(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}(?:%[a-z0-9_.-]+)?(?![A-Za-z0-9:])/gi, '[address]')
    .replace(/(?<![A-Za-z0-9:])(?:[0-9a-f]{1,4}:)*:[0-9a-f]{0,4}(?::[0-9a-f]{1,4})*(?:%[a-z0-9_.-]+)?(?![A-Za-z0-9:])/gi, m => (m.includes('::') && /[0-9a-f]/i.test(m) ? '[address]' : m))
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[address]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[id]')
}
export const v = (d: DiagnosticsSnapshot, key: string, fallback: string): string => { const x = d.values[key]; return x === undefined || x === '' ? fallback : String(x) }
export const n = (d: DiagnosticsSnapshot, key: string): number => { const x = d.values[key]; return typeof x === 'number' ? x : 0 }
const when = (time: number): string => (time > 0 ? display(time) : 'Never')

export function notificationReport(d: DiagnosticsSnapshot): string {
  return `CONNECTION & MONITORING\nMonitoring: ${d.monitoring ? 'Running' : 'Not running'}\nHistory status: ${v(d, 'pollState', 'No polling result yet')}`
    + `\nLast poll: ${when(n(d, 'lastAttempt'))}\nLast successful sync: ${when(n(d, 'lastSuccess'))}\n${v(d, 'pollReport', 'No event counts yet')}`
    + `\nNew eligible alerts in last poll: ${n(d, 'eligible')}\n${v(d, 'filterReport', 'No filter counts yet')}`
    + `\n\nLOCAL DETECTION (last background check)\n${v(d, 'motionBackground53', 'No background check yet')}\nLast background frame: ${display(n(d, 'motionBackgroundFrame53'))}`
    + `\nLast background decision: ${v(d, 'motionBackgroundDecision53', 'None')}\nLast local preview: ${v(d, 'localPreview53Status', 'None')}\nEngine: ${v(d, 'liveEngine54', 'Not started')}`
    + `\nLive sample-to-popup: ${n(d, 'liveSampleToPopup54')} ms\n\nPOPUP DELIVERY\nLast delivery: ${v(d, 'delivery', 'None')}`
    + `\nPopup duration: ${durationLabel(d.durationSeconds)} · one alert at a time\nPriority decision: ${v(d, 'priorityDecision', 'None')}`
    + `\nLast popup opened: ${v(d, 'popupOpened', 'None')}\nLast popup closed: ${v(d, 'popupClosed', 'None')}\nWindow visibility: ${v(d, 'windowVisibility', 'None')}`
    + `\nPreview state: ${v(d, 'previewState', 'None')}\nPreview lookup: ${v(d, 'previewLookup', 'None')}\nPopup focus: ${v(d, 'popupFocus', 'None')}\nAuto-open state: ${v(d, 'autoViewState', 'None')}`
    + `\n\nREAL-TIME EVENTS\nReal-time subscription: ${v(d, 'realtimeState', 'Disabled')}\nReal-time messages: ${n(d, 'realtimeMessages')} · doorbell signals: ${n(d, 'realtimeDings')} · visitor hints: ${n(d, 'realtimeVisitors')}`
    + `\nLast real-time signal: ${display(n(d, 'realtimeLast'))}\nReal-time decision: ${v(d, 'realtimeDecision', 'None')}`
    + `\n\nTIMING\nLast delivered source: ${v(d, 'eventSource', 'None')}\nEvent-to-notification latency: ${v(d, 'eventLatency', 'None')}\n${v(d, 'eventTiming', 'No real event timing yet')}`
    + `\nLast history request duration: ${n(d, 'lastRequestMs')} ms\nRetry backoff: ${v(d, 'retryDelay', 'None')}\nLast real preview source: ${v(d, 'previewSource', 'None')}`
    + `\nQuiet hours currently: ${d.quietNow ? 'Active' : 'Inactive'}\nTimezone-free timestamps: ${d.historyLocalTime ? 'Computer local time' : 'UTC'}.`
    + `\nNormal polling: ${d.pollSeconds} seconds after the previous check completes, while the computer is unlocked. Failed requests back off.`
    + '\nCounts are from connected cloud history plugins. No raw event data or account details are stored.'
}

export function clipReport(d: DiagnosticsSnapshot): string {
  return `${v(d, 'clipRequestState', 'No recording requested yet')}\n\n${v(d, 'clipTiming', 'No timing yet')}\n\nLocal rewind: ${v(d, 'shiftTiming', 'Not tested')}\nBuffer: ${v(d, 'shiftBuffer', 'Not tested')}`
    + `\n\nLive camera: ${v(d, 'liveTiming', 'Not tested')}\n\nRecent camera pages:\n${v(d, 'liveHistory', 'None yet')}\n\nDashboard cameras:\n${v(d, 'gridTiming', 'Not tested')}`
}

export function engineReport(d: DiagnosticsSnapshot, live: boolean): string {
  const last = n(d, 'liveLastReceive54')
  return `Selected: ${live ? 'Live' : 'Buffered'} · Last active: ${v(d, 'liveEngine54', 'Not started')}\nLive recovery: ${v(d, 'liveFallback54', 'None')}`
    + `\nLast decoder frame: ${last === 0 ? 'None' : display(last)}\nDecoder frames/s: ${(n(d, 'liveFps54') / 10).toFixed(1)} · Sample interval: ${n(d, 'liveInterval54')} ms`
    + `\nReceived: ${n(d, 'liveReceived54')} · Sampled: ${n(d, 'liveSampled54')}\nSuperseded: ${n(d, 'liveReplaced54')} · Throttled: ${n(d, 'liveThrottled54')} · Stale: ${n(d, 'liveStale54')}`
    + `\nLast sample age at analysis: ${n(d, 'liveFrameAge54')} ms\nLast sample to confirmation: ${n(d, 'liveSampleToConfirm54')} ms\nLast sample to notification: ${n(d, 'liveSampleToPopup54')} ms`
    + `\nAvailable RAM: ${n(d, 'liveRam54')} MiB · Main process CPU: ${n(d, 'liveCpu54')}% of one core (AI process excluded)\nRolling recording: ${d.values.liveRecording54 ? 'On' : 'Off'}`
    + `\nLast buffer check: ${v(d, 'liveBufferStatus55', 'Not checked')}\nCompleted buffer: ${(n(d, 'liveBufferDuration55') / 1000).toFixed(1)}s · ${n(d, 'liveBufferSegments55')} segments · ${n(d, 'liveBufferFiles55')} files · ${(n(d, 'liveBufferBytes55') / 1048576).toFixed(2)} MiB`
    + `\nLast completed file: ${n(d, 'liveBufferLatest55') === 0 ? 'None' : display(n(d, 'liveBufferLatest55'))}`
    + `\nLast clip preparation: ${v(d, 'liveClipStage55', 'None')} · Wait ${n(d, 'liveClipWait55')} ms · Copy ${n(d, 'liveClipPrepare55')} ms`
    + `\nPrepared clip: ${(n(d, 'liveClipDuration55') / 1000).toFixed(1)}s · ${n(d, 'liveClipSegments55')} segments · ${(n(d, 'liveClipBytes55') / 1048576).toFixed(2)} MiB`
    + `\nPlayback: ${v(d, 'livePlaybackStage55', 'Not attempted')} · First frame ${n(d, 'liveClipFirstFrame55')} ms\nMonitoring: ${v(d, 'localMotion', 'Not started')}`
    + `\nBackground: ${v(d, 'motionBackground53', 'None')}\nPreview: ${v(d, 'localPreview53Status', 'None')}`
    + '\nTiming starts when a decoded frame is received locally; camera/network delay is not measured. Values show the most recent live session.'
}

