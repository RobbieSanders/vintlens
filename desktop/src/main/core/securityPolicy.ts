export const SESSION_MS = 30 * 24 * 60 * 60 * 1000
export const IDLE_MS = 5 * 60 * 1000
export const LOCKOUT_MS = 5 * 60 * 1000

export type PinMode = 'strict' | 'balanced' | 'convenience'

export function valid(issued: number, lastSeen: number, now: number): boolean {
  return issued > 0 && now >= issued && now >= lastSeen - 300000 && now - issued < SESSION_MS
}

export function rememberedUntil(verified: number, sessionEnd: number, now: number, mode: string, hours: number, locked: boolean): number {
  if (locked || now >= sessionEnd || mode === 'strict') return 0
  if (mode === 'convenience') return sessionEnd
  if (mode !== 'balanced' || verified <= 0 || verified > now || hours < 1 || hours > 720) return 0
  const until = Math.min(sessionEnd, verified + hours * 3600000)
  return until > now ? until : 0
}

export function arm(code: number): string {
  switch (code) {
    case 3: case 5: return 'Armed Stay'
    case 4: case 6: return 'Armed Away'
    case 0: return 'Disarmed'
    default: return 'Unknown'
  }
}

function normalizedText(icon: string, message: string): string {
  return `${icon} ${message}`.toLowerCase().replace(/_/g, ' ').replace(/-/g, ' ')
}

const DOORBELL_PHRASES = [
  'doorbell pressed', 'doorbell rang', 'doorbell ring', 'doorbell press', 'doorbell button pressed', 'doorbell button press',
  'rang your doorbell', 'rang the doorbell', 'pressed your doorbell', 'pressed the doorbell', 'doorbell was rung',
  'doorbell was pressed', 'doorbell rung'
]

export function kind(icon: string, message: string): string | null {
  const text = normalizedText(icon, message)
  if (text.includes('lingering') || text.includes('loitering') || text.includes('person linger') || text.includes('person loiter')) return 'Person lingering'
  if (DOORBELL_PHRASES.some(phrase => text.includes(phrase))) return 'Doorbell pressed'
  if (text.includes('person seen') || text.includes('person detected') || text.includes('person detection')) return 'Person seen'
  if (text.includes('motion detected') || text.includes('camera motion') || text.includes('motion seen')) return 'Motion detected'
  return null
}

export function unknownEventCategory(icon: string, message: string): string {
  const text = normalizedText(icon, message)
  if (text.includes('doorbell')) return 'Doorbell-related'
  if (text.includes('motion') || text.includes('person') || text.includes('visitor') || text.includes('camera')) return 'Camera-related'
  if (text.includes('armed') || text.includes('disarm') || text.includes('alarm')) return 'Alarm-related'
  if (text.includes('door') || text.includes('lock') || text.includes('sensor')) return 'Sensor-related'
  return 'Other'
}

export function permitted(kindValue: string, armValue: string, stay: boolean, away: boolean, disarmed: boolean,
  lingering: boolean, doorbell: boolean, motion: boolean, person: boolean = motion): boolean {
  // Neutral arm states ('Always' / 'None') come from panel-less NVR/camera plugins without an alarm panel.
  const allowed = armValue === 'Always' || armValue === 'None'
    ? true
    : armValue === 'Armed Stay' ? stay : armValue === 'Armed Away' ? away : armValue === 'Disarmed' && disarmed
  return allowed && (kindValue === 'Person lingering' ? lingering : kindValue === 'Doorbell pressed' ? doorbell
    : (kindValue === 'Person seen' || kindValue === 'Vehicle seen' || kindValue === 'Animal seen') ? person : kindValue === 'Motion detected' && motion)
}
