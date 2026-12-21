// Port of EventTimestamp: timezone-free history timestamps are interpreted in an
// assumed zone; ambiguous or skipped local times (DST transitions) fail closed.

export function normalize(raw: string | null | undefined): string {
  let value = (raw ?? '').trim()
  if (/^\d{4}-\d{2}-\d{2} \d{2}:.*/.test(value)) value = value.substring(0, 10) + 'T' + value.substring(11)
  if (/.*[+-]\d{4}$/.test(value)) value = value.substring(0, value.length - 2) + ':' + value.substring(value.length - 2)
  return value
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/
const OFFSET = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2}(?::\d{2})?)$/

interface Fields { year: number; month: number; day: number; hour: number; minute: number; second: number; millis: number }

function fields(match: RegExpMatchArray): Fields | null {
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const hour = Number(match[4]), minute = Number(match[5]), second = match[6] ? Number(match[6]) : 0
  const millis = match[7] ? Number((match[7] + '00').substring(0, 3)) : 0
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day < 1 || day > daysInMonth) return null
  return { year, month, day, hour, minute, second, millis }
}

function wallUtc(f: Fields): number {
  return Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second, f.millis)
}

function parseOffset(value: string): number | null {
  if (value === 'Z') return 0
  const m = /^([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value)
  if (!m) return null
  const hours = Number(m[2]), minutes = Number(m[3]), seconds = m[4] ? Number(m[4]) : 0
  if (hours > 18 || minutes > 59 || seconds > 59) return null
  return (m[1] === '-' ? -1 : 1) * ((hours * 60 + minutes) * 60 + seconds) * 1000
}

const formatters = new Map<string, Intl.DateTimeFormat>()
function offsetAt(zone: string, utc: number): number {
  let format = formatters.get(zone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    formatters.set(zone, format)
  }
  const parts: Record<string, number> = {}
  for (const part of format.formatToParts(new Date(utc))) if (part.type !== 'literal') parts[part.type] = Number(part.value)
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second)
  return wall - (utc - (((utc % 1000) + 1000) % 1000))
}

/** Converts a wall-clock time in `zone` to epoch ms, or -1 when it is skipped or ambiguous. */
export function fromLocal(wall: number, zone: string): number {
  if (zone === 'UTC') return wall
  const candidates = new Set([offsetAt(zone, wall - 86400000), offsetAt(zone, wall), offsetAt(zone, wall + 86400000)])
  const results = new Set<number>()
  for (const offset of candidates) {
    const instant = wall - offset
    if (offsetAt(zone, instant) === offset) results.add(instant)
  }
  return results.size === 1 ? [...results][0] : -1
}

export function format(raw: string): string {
  const value = normalize(raw)
  if (value === '') return 'Missing'
  if (/^[0-9]{10}$/.test(value)) return 'Epoch seconds'
  if (/^[0-9]{13}$/.test(value)) return 'Epoch milliseconds'
  if (/^[0-9]{16}$/.test(value)) return 'Epoch microseconds'
  const offset = OFFSET.exec(value)
  if (offset && fields(offset) && parseOffset(offset[8]) !== null) return 'ISO with offset'
  const local = LOCAL.exec(value)
  if (local && fields(local)) return 'ISO without offset'
  return 'Other / invalid'
}

export function parse(raw: string | null | undefined, assumedZone: string): number {
  const value = normalize(raw)
  try {
    if (/^[0-9]{10}$/.test(value)) return Number(value) * 1000
    if (/^[0-9]{13}$/.test(value)) return Number(value)
    if (/^[0-9]{16}$/.test(value)) return Math.floor(Number(value) / 1000)
    const offset = OFFSET.exec(value)
    if (offset) {
      const f = fields(offset), shift = parseOffset(offset[8])
      if (f && shift !== null) return wallUtc(f) - shift
    }
    const local = LOCAL.exec(value)
    if (!local) return -1
    const f = fields(local)
    if (!f) return -1
    return fromLocal(wallUtc(f), assumedZone)
  } catch {
    return -1
  }
}

export function systemZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function zone(local: boolean): string {
  return local ? systemZone() : 'UTC'
}

const displayFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })

export function display(time: number): string {
  if (!(time > 0)) return 'None'
  const parts = displayFormat.formatToParts(new Date(time))
  const get = (type: string): string => parts.find(p => p.type === type)?.value ?? ''
  return `${get('month')} ${get('day')} ${get('hour')}:${get('minute')}:${get('second')} ${get('dayPeriod')} ${get('timeZoneName')}`
}
