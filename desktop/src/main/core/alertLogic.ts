import { createHash } from 'node:crypto'

// ---- AlertWindow: one-alert priority window ----
export const DEFAULT_SECONDS = 180

export function priority(kind: string | null, arm: string | null): number {
  if (arm === 'Disarmed' || arm === 'Always' || arm === 'None') {
    if (kind === 'Doorbell pressed') return 4
    if (kind === 'Person lingering') return 3
    if (kind === 'Person seen') return 2
    if (kind === 'Vehicle seen' || kind === 'Animal seen') return 1
  } else if (arm === 'Armed Stay') {
    if (kind === 'Person lingering') return 4
    if (kind === 'Doorbell pressed') return 3
    if (kind === 'Person seen' || kind === 'Vehicle seen' || kind === 'Animal seen') return 2
  } else if (arm === 'Armed Away') {
    if (kind === 'Person lingering') return 4
    if (kind === 'Person seen') return 3
    if (kind === 'Doorbell pressed' || kind === 'Vehicle seen' || kind === 'Animal seen') return 2
  } else return 0
  if (kind === 'Motion detected') return 1
  return 0
}

export function durationSeconds(seconds: number): number {
  return [15, 30, 60, 120, 180, 300].includes(seconds) ? seconds : DEFAULT_SECONDS
}

export function prefer(candidate: string, candidateArm: string, candidateTime: number, previous: string, previousArm: string, previousTime: number): boolean {
  const a = priority(candidate, candidateArm), b = priority(previous, previousArm)
  return a > 0 && (a > b || (a === b && candidateTime >= previousTime))
}

export class AlertWindow {
  private until = 0
  private highestKind: string | null = null
  private highestPanel: string | null = null
  private highestArm: string | null = null

  allows(kind: string, arm: string, panel: string | null, now: number): boolean {
    const p = priority(kind, arm)
    if (p === 0) return false
    if (now >= this.until) return true
    if (kind === this.highestKind) return false
    const comparisonArm = panel !== null && panel === this.highestPanel ? arm : this.highestArm
    return p > priority(this.highestKind, comparisonArm)
  }

  delivered(kind: string, arm: string, panel: string | null, now: number, durationMs: number): void {
    this.highestKind = kind
    this.highestArm = arm
    this.highestPanel = panel
    this.until = now + durationMs
  }

  clear(): void {
    this.until = 0
    this.highestKind = null
    this.highestArm = null
    this.highestPanel = null
  }

  remaining(now: number): number { return Math.max(0, this.until - now) }
}

// ---- AlertTiming ----
export const DEFAULT_POLL_SECONDS = 15
export const LIVE = 'Live camera'
export const RECORDING = 'Prefer recording (snapshot/live fallback)'
export const SNAPSHOT = 'Event snapshot'
export const TEXT = 'Text only'

export function pollSeconds(value: string | null | undefined): number {
  const seconds = Number.parseInt(value ?? '', 10)
  return seconds === 15 || seconds === 30 || seconds === 60 ? seconds : DEFAULT_POLL_SECONDS
}

export function due(lastFinished: number, now: number, seconds: number): boolean {
  return lastFinished < 0 || now - lastFinished >= seconds * 1000
}

export function backoffMs(failures: number): number {
  return Math.min(900000, 60000 * 2 ** Math.max(1, Math.min(5, failures)))
}

export function previewMode(saved: string | null | undefined, previouslyEnabled: boolean): string {
  if (saved === 'Prefer recording (live fallback)') return RECORDING
  if (saved === LIVE || saved === RECORDING || saved === SNAPSHOT || saved === TEXT) return saved
  return previouslyEnabled ? LIVE : TEXT
}

export function hasVideo(mode: string): boolean { return mode === LIVE || mode === RECORDING || mode === SNAPSHOT }
export function prefersRecording(mode: string): boolean { return mode === RECORDING }

export function rateLimited(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const lower = message.toLowerCase()
  return lower.includes('http 429') || lower.includes('rate limited')
}

// ---- AlertExtras helpers ----
export function hash(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

export function quiet(minute: number, start: number, end: number): boolean {
  if (start === end) return true
  return start < end ? minute >= start && minute < end : minute >= start || minute < end
}

/**
 * Extracts the panel/source scope prefix from a camera key or alert key.
 * - Legacy numeric keys (`12:34`, `12:1700000:front door:Doorbell`) -> `'12'`
 * - Panel-scoped plugin keys (`<provider>:<instance>:<panelId>:<deviceId>`) -> `'<provider>:<instance>:<panelId>'`
 * - Source-scoped keys (`rtsp:home:driveway`, `onvif:office:cam1:local-motion:...`) -> `'rtsp:home'` / `'onvif:office'`
 */
export function panel(key: string): string {
  const i = key.indexOf(':')
  if (i <= 0) return ''
  const first = key.substring(0, i)
  if (/^[0-9]+$/.test(first)) return first
  const j = key.indexOf(':', i + 1)
  if (j <= i + 1) return first
  const prefix = key.substring(0, j)
  const k = key.indexOf(':', j + 1)
  if (k > j + 1) {
    const third = key.substring(j + 1, k)
    const afterThird = key.substring(k + 1)
    if (/^[0-9]+$/.test(third) && !afterThird.startsWith('local-motion:')) return `${prefix}:${third}`
  }
  return prefix
}

export function cameraKey(panelId: string, camera: string): string {
  return 'cameraAlert:' + hash(panelId + ':' + camera.trim().toLowerCase())
}

/** Stable preference key hashed by camera.key so renames & duplicate names under one source never collide. */
export function stableCameraAlertKey(stableKey: string): string {
  return 'cameraAlertKey:' + hash(stableKey.trim())
}
