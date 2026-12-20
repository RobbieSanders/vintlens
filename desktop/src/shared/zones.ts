// Custom per-camera detection zone parsing and point-in-zone evaluation.
// Supports legacy presets ('Full frame', 'Ignore top 20%', 'Ignore top 35%') and
// user-drawn include/exclude rectangles in normalized [0..1] coordinates.

export interface ZoneRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface CameraZone {
  mode: 'full' | 'include' | 'exclude'
  rects: ZoneRect[]
}

const clip = (x: number): number => Math.max(0, Math.min(1, x))

export function normalizeRect(rect: Partial<ZoneRect>): ZoneRect | null {
  if (![rect.left, rect.top, rect.right, rect.bottom].every(v => typeof v === 'number' && Number.isFinite(v))) return null
  const left = clip(Math.min(rect.left!, rect.right!))
  const right = clip(Math.max(rect.left!, rect.right!))
  const top = clip(Math.min(rect.top!, rect.bottom!))
  const bottom = clip(Math.max(rect.top!, rect.bottom!))
  if (right - left < 0.03 || bottom - top < 0.03) return null
  return {
    left: Math.round(left * 1000) / 1000,
    top: Math.round(top * 1000) / 1000,
    right: Math.round(right * 1000) / 1000,
    bottom: Math.round(bottom * 1000) / 1000
  }
}

export function parseZone(raw: string | null | undefined): CameraZone {
  if (!raw || raw === 'Full frame') return { mode: 'full', rects: [] }
  if (raw === 'Ignore top 20%') return { mode: 'exclude', rects: [{ left: 0, top: 0, right: 1, bottom: 0.2 }] }
  if (raw === 'Ignore top 35%') return { mode: 'exclude', rects: [{ left: 0, top: 0, right: 1, bottom: 0.35 }] }
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { mode?: string; rects?: Partial<ZoneRect>[] }
      const mode = parsed.mode === 'include' || parsed.mode === 'exclude' ? parsed.mode : 'full'
      const rects = Array.isArray(parsed.rects) ? parsed.rects.map(normalizeRect).filter((r): r is ZoneRect => r !== null).slice(0, 6) : []
      return rects.length && mode !== 'full' ? { mode, rects } : { mode: 'full', rects: [] }
    } catch { /* fall through to full */ }
  }
  return { mode: 'full', rects: [] }
}

export function serializeZone(zone: CameraZone): string {
  const rects = zone.rects.map(normalizeRect).filter((r): r is ZoneRect => r !== null).slice(0, 6)
  if (zone.mode === 'full' || !rects.length) return 'Full frame'
  return JSON.stringify({ mode: zone.mode, rects })
}

export function zoneSummary(raw: string | null | undefined): string {
  const z = parseZone(raw)
  if (z.mode === 'full' || !z.rects.length) return 'Full frame'
  const n = z.rects.length
  return z.mode === 'include' ? `${n} active ${n === 1 ? 'zone' : 'zones'}` : `${n} masked ${n === 1 ? 'zone' : 'zones'}`
}

/** True when a normalized bounding box is permitted by `zone` (evaluated at its anchor center). */
export function boxAllowedByZone(box: { left: number; top: number; right: number; bottom: number }, zone: CameraZone): boolean {
  if (zone.mode === 'full' || !zone.rects.length) return true
  const cx = (clip(box.left) + clip(box.right)) / 2
  const cy = (clip(box.top) + clip(box.bottom)) / 2
  const hit = zone.rects.some(r => cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom)
  return zone.mode === 'include' ? hit : !hit
}
