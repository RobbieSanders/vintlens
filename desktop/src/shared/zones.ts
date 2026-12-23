// Custom per-camera detection zone parsing and point-in-zone evaluation.
// Supports legacy presets ('Full frame', 'Ignore top 20%', 'Ignore top 35%'),
// user-drawn rectangles, and fine-tuned polygon masks in normalized [0..1] coordinates.

export interface ZoneRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface ZonePoint {
  x: number
  y: number
}

export type ZonePolygon = ZonePoint[]

export interface CameraZone {
  mode: 'full' | 'include' | 'exclude'
  rects: ZoneRect[]
  polygons?: ZonePolygon[]
}

export const MAX_ZONE_SHAPES = 6
export const MAX_POLYGON_POINTS = 16

const clip = (x: number): number => Math.max(0, Math.min(1, x))
const round3 = (x: number): number => Math.round(x * 1000) / 1000

export function normalizeRect(rect: Partial<ZoneRect> | null | undefined): ZoneRect | null {
  if (!rect || typeof rect !== 'object') return null
  if (![rect.left, rect.top, rect.right, rect.bottom].every(v => typeof v === 'number' && Number.isFinite(v))) return null
  const left = clip(Math.min(rect.left!, rect.right!))
  const right = clip(Math.max(rect.left!, rect.right!))
  const top = clip(Math.min(rect.top!, rect.bottom!))
  const bottom = clip(Math.max(rect.top!, rect.bottom!))
  if (right - left < 0.03 || bottom - top < 0.03) return null
  return {
    left: round3(left),
    top: round3(top),
    right: round3(right),
    bottom: round3(bottom)
  }
}

export function rectToPolygon(r: ZoneRect): ZonePolygon {
  return [
    { x: r.left, y: r.top },
    { x: r.right, y: r.top },
    { x: r.right, y: r.bottom },
    { x: r.left, y: r.bottom }
  ]
}

function parsePoint(raw: unknown): ZonePoint | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const [x, y] = raw
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
      return { x: round3(clip(x)), y: round3(clip(y)) }
    }
    return null
  }
  if (raw && typeof raw === 'object') {
    const { x, y } = raw as { x?: unknown; y?: unknown }
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
      return { x: round3(clip(x)), y: round3(clip(y)) }
    }
  }
  return null
}

function polygonArea(poly: ZonePolygon): number {
  let sum = 0
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    sum += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y)
  }
  return Math.abs(sum) / 2
}

/** True when all vertices lie within ~0.005 of a single line (flat/collapsed polygon). */
function isCollinear(poly: ZonePolygon): boolean {
  if (poly.length < 3) return true
  let bestA = poly[0], bestB = poly[1], bestD2 = -1
  for (let i = 0; i < poly.length; i++) {
    for (let j = i + 1; j < poly.length; j++) {
      const dx = poly[j].x - poly[i].x, dy = poly[j].y - poly[i].y
      const d2 = dx * dx + dy * dy
      if (d2 > bestD2) { bestD2 = d2; bestA = poly[i]; bestB = poly[j] }
    }
  }
  if (bestD2 < 1e-6) return true
  const len = Math.sqrt(bestD2)
  const ux = (bestB.x - bestA.x) / len, uy = (bestB.y - bestA.y) / len
  let maxDist = 0
  for (const p of poly) {
    const cross = Math.abs((p.x - bestA.x) * uy - (p.y - bestA.y) * ux)
    if (cross > maxDist) maxDist = cross
  }
  return maxDist < 0.01
}

function segmentsCross(a: ZonePoint, b: ZonePoint, c: ZonePoint, d: ZonePoint): boolean {
  const cross = (p: ZonePoint, q: ZonePoint, r: ZonePoint): number =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  const d1 = cross(a, b, c), d2 = cross(a, b, d)
  const d3 = cross(c, d, a), d4 = cross(c, d, b)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

function isSelfIntersecting(poly: ZonePolygon): boolean {
  const n = poly.length
  if (n < 4) return false
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n]
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      if (segmentsCross(a, b, poly[j], poly[(j + 1) % n])) return true
    }
  }
  return false
}

export function normalizePolygon(raw: unknown): ZonePolygon | null {
  if (!Array.isArray(raw)) return null
  const pts: ZonePolygon = []
  for (const item of raw) {
    if (pts.length >= MAX_POLYGON_POINTS) break
    const p = parsePoint(item)
    if (!p) return null
    pts.push(p)
  }
  if (pts.length < 3) return null
  let minX = 1, maxX = 0, minY = 1, maxY = 0
  for (const p of pts) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  if (maxX - minX < 0.03 || maxY - minY < 0.03) return null
  // Signed shoelace area cancels to ~0 for symmetric self-intersecting bowtie polygons; allow them if non-collinear.
  if (polygonArea(pts) < 0.0004 && (isCollinear(pts) || !isSelfIntersecting(pts))) return null
  return pts
}

/** If a 4-vertex polygon is an axis-aligned rectangle, return it as a compact ZoneRect. */
function polygonAsAxisRect(poly: ZonePolygon): ZoneRect | null {
  if (poly.length !== 4) return null
  const xs = poly.map(p => p.x), ys = poly.map(p => p.y)
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Math.min(...ys), maxY = Math.max(...ys)
  const eps = 0.0015
  // Every vertex must sit on one of the 4 bounding corners and all 4 corners must be distinct.
  const seen = new Set<string>()
  for (const p of poly) {
    const onLeft = Math.abs(p.x - minX) <= eps
    const onRight = Math.abs(p.x - maxX) <= eps
    const onTop = Math.abs(p.y - minY) <= eps
    const onBottom = Math.abs(p.y - maxY) <= eps
    if ((!onLeft && !onRight) || (!onTop && !onBottom)) return null
    seen.add(`${onLeft ? 'L' : 'R'}${onTop ? 'T' : 'B'}`)
  }
  if (seen.size !== 4) return null
  // Also require every edge to be horizontal or vertical (rejects diagonal/self-intersecting bowties).
  for (let i = 0; i < 4; i++) {
    const a = poly[i], b = poly[(i + 1) % 4]
    if (Math.abs(a.x - b.x) > eps && Math.abs(a.y - b.y) > eps) return null
  }
  return normalizeRect({ left: minX, top: minY, right: maxX, bottom: maxY })
}

export function zoneShapeCount(zone: CameraZone): number {
  return zone.rects.length + (zone.polygons?.length ?? 0)
}

/** Unified list of polygon shapes (both rects and custom polygons) for rendering & editing. */
export function zoneShapes(zone: CameraZone): ZonePolygon[] {
  return [...zone.rects.map(rectToPolygon), ...(zone.polygons ?? [])].slice(0, MAX_ZONE_SHAPES)
}

function pointOnSegment(x: number, y: number, ax: number, ay: number, bx: number, by: number): boolean {
  const eps = 1e-9
  if (x < Math.min(ax, bx) - eps || x > Math.max(ax, bx) + eps || y < Math.min(ay, by) - eps || y > Math.max(ay, by) + eps) return false
  const dx = bx - ax, dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq <= eps) return Math.hypot(x - ax, y - ay) <= eps
  const cross = Math.abs((x - ax) * dy - (y - ay) * dx)
  return cross <= eps * Math.sqrt(lenSq)
}

export function pointInPolygon(x: number, y: number, poly: ZonePolygon): boolean {
  if (poly.length < 3) return false
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y
    const xj = poly[j].x, yj = poly[j].y
    if (pointOnSegment(x, y, xi, yi, xj, yj)) return true
    const intersects = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
    if (intersects) inside = !inside
  }
  return inside
}

export function parseZone(raw: string | null | undefined): CameraZone {
  if (!raw || raw === 'Full frame') return { mode: 'full', rects: [] }
  if (raw === 'Ignore top 20%') return { mode: 'exclude', rects: [{ left: 0, top: 0, right: 1, bottom: 0.2 }] }
  if (raw === 'Ignore top 35%') return { mode: 'exclude', rects: [{ left: 0, top: 0, right: 1, bottom: 0.35 }] }
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { mode?: string; rects?: Partial<ZoneRect>[]; polygons?: unknown[] }
      const mode = parsed.mode === 'include' || parsed.mode === 'exclude' ? parsed.mode : 'full'
      const rects = Array.isArray(parsed.rects)
        ? parsed.rects.map(normalizeRect).filter((r): r is ZoneRect => r !== null).slice(0, MAX_ZONE_SHAPES)
        : []
      const remaining = Math.max(0, MAX_ZONE_SHAPES - rects.length)
      const polygons = Array.isArray(parsed.polygons)
        ? parsed.polygons.map(normalizePolygon).filter((p): p is ZonePolygon => p !== null).slice(0, remaining)
        : []
      if ((rects.length || polygons.length) && mode !== 'full') {
        return polygons.length ? { mode, rects, polygons } : { mode, rects }
      }
      return { mode: 'full', rects: [] }
    } catch { /* fall through to full */ }
  }
  return { mode: 'full', rects: [] }
}

export function serializeZone(zone: CameraZone): string {
  const rects: ZoneRect[] = []
  const polygons: [number, number][][] = []
  for (const r of zone.rects) {
    if (rects.length + polygons.length >= MAX_ZONE_SHAPES) break
    const clean = normalizeRect(r)
    if (clean) rects.push(clean)
  }
  for (const poly of zone.polygons ?? []) {
    if (rects.length + polygons.length >= MAX_ZONE_SHAPES) break
    const clean = normalizePolygon(poly)
    if (!clean) continue
    const asRect = polygonAsAxisRect(clean)
    if (asRect) rects.push(asRect)
    else polygons.push(clean.map(p => [p.x, p.y]))
  }
  if (zone.mode === 'full' || (!rects.length && !polygons.length)) return 'Full frame'
  const out: { mode: 'include' | 'exclude'; rects?: ZoneRect[]; polygons?: [number, number][][] } = { mode: zone.mode }
  if (rects.length) out.rects = rects
  if (polygons.length) out.polygons = polygons
  return JSON.stringify(out)
}

export function zoneSummary(raw: string | null | undefined): string {
  const z = parseZone(raw)
  const n = zoneShapeCount(z)
  if (z.mode === 'full' || !n) return 'Full frame'
  return z.mode === 'include' ? `${n} active ${n === 1 ? 'zone' : 'zones'}` : `${n} masked ${n === 1 ? 'zone' : 'zones'}`
}

/** Plain-language zone summary for settings screens. */
export function zoneFriendly(raw: string | null | undefined): string {
  const z = parseZone(raw)
  const n = zoneShapeCount(z)
  if (z.mode === 'full' || !n) return 'Whole picture'
  return z.mode === 'include' ? `Watching ${n} ${n === 1 ? 'area' : 'areas'}` : `Ignoring ${n} ${n === 1 ? 'area' : 'areas'}`
}

/**
 * True when a normalized bounding box is permitted by `zone`.
 * `anchor = 'center'` evaluates the box center; `anchor = 'ground'` evaluates the ground-plane feet
 * point (bottom-center nudged 8% inward) so tall people/vehicles standing inside an active zone
 * aren't missed when their upper torso extends above the zone's top edge.
 */
export function boxAllowedByZone(
  box: { left: number; top: number; right: number; bottom: number },
  zone: CameraZone,
  anchor: 'center' | 'ground' = 'center'
): boolean {
  if (zone.mode === 'full' || !zoneShapeCount(zone)) return true
  const l = clip(box.left), r = clip(box.right), t = clip(box.top), b = clip(box.bottom)
  const cx = (l + r) / 2
  const cy = anchor === 'ground' ? Math.max(t, b - (b - t) * 0.08) : (t + b) / 2
  const hitRect = zone.rects.some(rect => cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom)
  const hitPoly = !hitRect && (zone.polygons?.some(poly => pointInPolygon(cx, cy, poly)) ?? false)
  const hit = hitRect || hitPoly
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
  const alreadyCoveredByRect = current.rects.some(r => {
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return false
    const ix = Math.max(0, Math.min(r.right, rect.right) - Math.max(r.left, rect.left))
    const iy = Math.max(0, Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top))
    const inter = ix * iy
    const rectArea = (rect.right - rect.left) * (rect.bottom - rect.top)
    return rectArea > 0 && inter / rectArea >= 0.7
  })
  const alreadyCoveredByPoly = !alreadyCoveredByRect && (current.polygons?.some(p => pointInPolygon(cx, cy, p)) ?? false)
  if (alreadyCoveredByRect || alreadyCoveredByPoly) return { serialized: currentSerialized, added: false, reason: 'This spot is already being ignored.' }
  if (zoneShapeCount(current) >= MAX_ZONE_SHAPES) {
    return { serialized: currentSerialized, added: false, reason: `This camera already ignores ${MAX_ZONE_SHAPES} areas, the most allowed.` }
  }
  return {
    serialized: serializeZone({ mode: 'exclude', rects: [...current.rects, rect], polygons: current.polygons }),
    added: true
  }
}
