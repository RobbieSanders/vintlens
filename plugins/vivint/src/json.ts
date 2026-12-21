// org.json-style lenient accessors (optString converts numbers, optInt parses strings, …).
export type Json = Record<string, unknown>

export function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function optObject(o: Json | null | undefined, key: string): Json | null {
  const v = o?.[key]
  return isObject(v) ? v : null
}

export function optArray(o: Json | null | undefined, key: string): unknown[] | null {
  const v = o?.[key]
  return Array.isArray(v) ? v : null
}

export function optString(o: Json | null | undefined, key: string, fallback = ''): string {
  const v = o?.[key]
  if (typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) return Number.isInteger(v) ? String(v) : String(v)
  if (typeof v === 'boolean') return String(v)
  return fallback
}

export function optNumber(o: Json | null | undefined, key: string, fallback = 0): number {
  const v = o?.[key]
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return fallback
}

export function optInt(o: Json | null | undefined, key: string, fallback = 0): number {
  return Math.trunc(optNumber(o, key, fallback))
}

export function optBoolean(o: Json | null | undefined, key: string, fallback = false): boolean {
  const v = o?.[key]
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') { if (v.toLowerCase() === 'true') return true; if (v.toLowerCase() === 'false') return false }
  return fallback
}

export function objectAt(a: unknown[] | null, i: number): Json | null {
  const v = a?.[i]
  return isObject(v) ? v : null
}

export function parseObject(raw: string): Json | null {
  try {
    const value = JSON.parse(raw)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}
