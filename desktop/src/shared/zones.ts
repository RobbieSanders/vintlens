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

/** Plain-language zone summary for settings screens. */
export function zoneFriendly(raw: string | null | undefined): string {
  const z = parseZone(raw)
  if (z.mode === 'full' || !z.rects.length) return 'Whole picture'
  const n = z.rects.length
  return z.mode === 'include' ? `Watching ${n} ${n === 1 ? 'area' : 'areas'}` : `Ignoring ${n} ${n === 1 ? 'area' : 'areas'}`
}

/** True when a normalized bounding box is permitted by `zone` (evaluated at its anchor center). */
export function boxAllowedByZone(box: { left: number; top: number; right: number; bottom: number }, zone: CameraZone): boolean {
  if (zone.mode === 'full' || !zone.rects.length) return true
  const cx = (clip(box.left) + clip(box.right)) / 2
  const cy = (clip(box.top) + clip(box.bottom)) / 2
  const hit = zone.rects.some(r => cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom)
  return zone.mode === 'include' ? hit : !hit
}

/**
 * Adds a padded masked (exclude) zone around a normalized [0..1] false-positive bounding box.
 * Never overwrites custom green include zones.
 */
export function addMaskedBox(
  raw: string | null | undefined,
  box: ZoneRect,
  pad = 0.025
): { serialized: string; added: boolean; reason?: string } {
  const rect = normalizeRect({
    left: clip(Math.min(box.left, box.right) - pad),
    top: clip(Math.min(box.top, box.bottom) - pad),
    right: clip(Math.max(box.left, box.right) + pad),
    bottom: clip(Math.max(box.top, box.bottom) + pad)
  })
  const current = parseZone(raw)
  const currentSerialized = serializeZone(current)
  if (!rect) return { serialized: currentSerialized, added: false, reason: 'This spot is too small to ignore.' }
  if (current.mode === 'include') {
    return { serialized: currentSerialized, added: false, reason: 'This camera only watches areas you drew. Change its detection area under Settings › Smart detection.' }
  }
  const cx = (rect.left + rect.right) / 2
  const cy = (rect.top + rect.bottom) / 2
  const alreadyCovered = current.rects.some(r => {
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return false
    const ix = Math.max(0, Math.min(r.right, rect.right) - Math.max(r.left, rect.left))
    const iy = Math.max(0, Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top))
    const inter = ix * iy
    const rectArea = (rect.right - rect.left) * (rect.bottom - rect.top)
    return rectArea > 0 && inter / rectArea >= 0.7
  })
  if (alreadyCovered) return { serialized: currentSerialized, added: false, reason: 'This spot is already being ignored.' }
  if (current.rects.length >= 6) {
    return { serialized: currentSerialized, added: false, reason: 'This camera already ignores 6 areas, the most allowed.' }
  }
  return {
    serialized: serializeZone({ mode: 'exclude', rects: [...current.rects, rect] }),
    added: true
  }
}
