import { bool, minuteLabel, num } from '../../state'
import type { PrefValue } from '../../../../shared/types'
import { previewLabel, previewMode, TEXT } from './kit'

export type EventChoice = 'doorbell' | 'people' | 'everything'
export type WhenChoice = 'armed' | 'away' | 'always'
export type StyleChoice = 'preview' | 'popup' | 'windows'

export function eventChoice(a: Record<string, PrefValue>): EventChoice | null {
  const doorbell = bool(a, 'doorbell', true), motion = bool(a, 'motion', false)
  const person = bool(a, 'person', motion), linger = bool(a, 'linger', true)
  if (doorbell && !person && !linger && !motion) return 'doorbell'
  if (doorbell && person && linger && !motion) return 'people'
  if (doorbell && person && linger && motion) return 'everything'
  return null
}

export function whenChoice(a: Record<string, PrefValue>): WhenChoice | null {
  const stay = bool(a, 'stay', true), away = bool(a, 'away', true), disarmed = bool(a, 'disarmed', false)
  if (stay && away && !disarmed) return 'armed'
  if (!stay && away && !disarmed) return 'away'
  if (stay && away && disarmed) return 'always'
  return null
}

export function styleChoice(a: Record<string, PrefValue>): StyleChoice {
  if (!bool(a, 'overlay', false)) return 'windows'
  return previewMode(a) === TEXT ? 'popup' : 'preview'
}

export const EVENT_LABELS: Record<EventChoice, string> = { doorbell: 'Doorbell only', people: 'Doorbell and people', everything: 'Doorbell, people and other motion' }
export const WHEN_LABELS: Record<WhenChoice, string> = { armed: 'When the system is armed (Home or Away)', away: 'Only when armed Away', always: 'All the time, including disarmed' }

export function summary(a: Record<string, PrefValue>, enabledCameras: number, totalCameras: number): string[] {
  const events = eventChoice(a), when = whenChoice(a), style = styleChoice(a)
  return [
    `Alerts for: ${events ? EVENT_LABELS[events] : 'Custom event choices'}`,
    `Cameras: ${totalCameras === 0 ? 'None' : enabledCameras === totalCameras ? `All ${totalCameras}` : `${enabledCameras} of ${totalCameras}`}`,
    `When: ${when ? WHEN_LABELS[when] : 'Custom alarm modes'}${bool(a, 'quietEnabled', false) ? ` · ${minuteLabel(num(a, 'quietEnd', 420))}–${minuteLabel(num(a, 'quietStart', 1320))}` : ''}${bool(a, 'dnd', false) ? ' · do not disturb' : ''}`,
    `Shown as: ${style === 'windows' ? 'Windows notification' : style === 'popup' ? 'ArgusView popup (text only)' : `ArgusView popup with ${previewLabel(previewMode(a)).toLowerCase()}`}`
  ]
}
