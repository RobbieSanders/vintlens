// Ports of LocalMotionDetector, PersonPresence, PersonValidation and LocalClipHandoff.
// Frames are 8-bit RGB (3 bytes per pixel).
import { boxAllowedByZone, parseZone, pointInPolygon, zoneShapeCount } from '../../shared/zones'

export const WIDTH = 640
export const HEIGHT = 360

export function luminance(rgb: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgb.length / 3)
  for (let i = 0, j = 0; j < out.length; i += 3, j++) out[j] = (77 * rgb[i] + 150 * rgb[i + 1] + 29 * rgb[i + 2]) >> 8
  return out
}

export function sameFrame(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export class LocalMotionDetector {
  private previous: Uint8Array | null = null
  private current = 0
  score(): number { return this.current }
  reset(): void { this.previous = null; this.current = 0 }
  update(frame: Uint8Array | null, percent: number): boolean {
    this.current = 0
    if (!frame || frame.length === 0) { this.reset(); return false }
    if (!this.previous || this.previous.length !== frame.length) { this.previous = frame.slice(); return false }
    const histogram = new Int32Array(511)
    for (let i = 0; i < frame.length; i++) histogram[frame[i] - this.previous[i] + 255]++
    let count = 0, median = 0
    for (let i = 0; i < histogram.length; i++) { count += histogram[i]; if (count > frame.length / 2) { median = i - 255; break } }
    let changed = 0
    for (let i = 0; i < frame.length; i++) if (Math.abs(frame[i] - this.previous[i] - median) >= 20) changed++
    this.previous = frame.slice()
    this.current = Math.trunc((changed * 100) / frame.length)
    return changed * 100 >= Math.max(1, percent) * frame.length
  }
}

function downsampleLumaInto(rgb: Uint8Array, width: number, height: number, gw: number, gh: number, out: Uint8Array): Uint8Array {
  const sx = width / gw, sy = height / gh
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor(gy * sy), y1 = Math.max(y0 + 1, Math.min(height, Math.floor((gy + 1) * sy)))
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor(gx * sx), x1 = Math.max(x0 + 1, Math.min(width, Math.floor((gx + 1) * sx)))
      let sum = 0, count = 0
      for (let y = y0; y < y1; y++) {
        let off = (y * width + x0) * 3
        for (let x = x0; x < x1; x++, off += 3) {
          sum += (77 * rgb[off] + 150 * rgb[off + 1] + 29 * rgb[off + 2]) >> 8
          count++
        }
      }
      out[gy * gw + gx] = count > 0 ? Math.round(sum / count) : 0
    }
  }
  return out
}

function medianShiftWithHist(curr: Uint8Array, ref: Float32Array | Uint8Array, hist: Int32Array): number {
  hist.fill(0)
  for (let i = 0; i < curr.length; i++) {
    const d = Math.max(-255, Math.min(255, Math.round(curr[i] - ref[i])))
    hist[d + 255]++
  }
  let acc = 0
  const half = curr.length / 2
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i]
    if (acc > half) return i - 255
  }
  return 0
}

/**
 * Per-camera adaptive background & motion-in-box filter.
 * Suppresses stationary false positives (TVs, lamps, furniture, parked cars) that sit in the
 * learned static background without foreground difference or pixel motion, while preserving
 * real people who walk into view and then stand or sit still.
 * Reuses preallocated typed arrays to avoid per-frame GC churn, and supports zone-aware masking
 * so motion inside masked areas never wakes ONNX or triggers ROI zoom.
 */
export interface PreparedSceneFrame {
  gw: number
  gh: number
  curr: Uint8Array
  bgShift: number
  prevShift: number
}

export class SceneBackground {
  private bg: Float32Array | null = null
  private prev: Uint8Array | null = null
  private currBuf: Uint8Array | null = null
  private alphaBuf: Float32Array | null = null
  private readonly histBuf = new Int32Array(511)
  private zoneRaw = ''
  private zoneMask: Uint8Array | null = null
  private zoneMaskDim = ''
  private gw = 0
  private gh = 0

  reset(): void {
    this.bg = null
    this.prev = null
    this.gw = 0
    this.gh = 0
  }

  /** Configures the camera's active/masked detection zone so checkActivity() and motionRegion() ignore masked areas. */
  setZone(zoneRaw: string): void {
    const clean = zoneRaw || 'Full frame'
    if (clean === this.zoneRaw) return
    this.zoneRaw = clean
    this.zoneMask = null
    this.zoneMaskDim = ''
  }

  private getZoneMask(gw: number, gh: number): Uint8Array | null {
    if (!this.zoneRaw || this.zoneRaw === 'Full frame') return null
    const dim = `${gw}x${gh}`
    if (this.zoneMask && this.zoneMaskDim === dim) return this.zoneMask
    const parsed = parseZone(this.zoneRaw)
    if (parsed.mode === 'full' || !zoneShapeCount(parsed)) {
      this.zoneMask = null
      this.zoneMaskDim = dim
      return null
    }
    const mask = new Uint8Array(gw * gh)
    for (let y = 0; y < gh; y++) {
      const ny = (y + 0.5) / gh
      const row = y * gw
      for (let x = 0; x < gw; x++) {
        const nx = (x + 0.5) / gw
        const hitRect = parsed.rects.some(r => nx >= r.left && nx <= r.right && ny >= r.top && ny <= r.bottom)
        const hitPoly = !hitRect && (parsed.polygons?.some(poly => pointInPolygon(nx, ny, poly)) ?? false)
        const hit = hitRect || hitPoly
        mask[row + x] = (parsed.mode === 'include' ? hit : !hit) ? 1 : 0
      }
    }
    this.zoneMask = mask
    this.zoneMaskDim = dim
    return mask
  }

  private commitPrev(curr: Uint8Array): void {
    if (!this.prev || this.prev.length !== curr.length) this.prev = new Uint8Array(curr.length)
    this.prev.set(curr)
  }

  /**
   * Fast motion-first pre-gate (<0.15 ms): returns false when the scene is completely still
   * against both the learned background and previous frame so AI inference can be skipped.
   * When still, smoothly adapts the background and advances `prev`.
   */
  prepareFrame(rgb: Uint8Array, width: number, height: number): PreparedSceneFrame | null {
    if (width <= 0 || height <= 0 || rgb.length < width * height * 3) return null
    const gw = Math.min(width, 160)
    const gh = Math.min(height, 90)
    const total = gw * gh
    if (!this.currBuf || this.currBuf.length !== total) this.currBuf = new Uint8Array(total)
    const curr = downsampleLumaInto(rgb, width, height, gw, gh, this.currBuf)
    if (!this.bg || !this.prev || this.gw !== gw || this.gh !== gh) {
      return { gw, gh, curr, bgShift: 0, prevShift: 0 }
    }
    return {
      gw,
      gh,
      curr,
      bgShift: medianShiftWithHist(curr, this.bg, this.histBuf),
      prevShift: medianShiftWithHist(curr, this.prev, this.histBuf)
    }
  }

  checkActivity(rgb: Uint8Array, width: number, height: number, prepared?: PreparedSceneFrame | null): boolean {
    const p = prepared ?? this.prepareFrame(rgb, width, height)
    if (!p) return true
    const { gw, gh, curr, bgShift, prevShift } = p
    if (!this.bg || !this.prev || this.gw !== gw || this.gh !== gh) return true
    const bg = this.bg
    const prev = this.prev
    const mask = this.getZoneMask(gw, gh)
    const total = gw * gh
    let fg = 0, mot = 0
    for (let i = 0; i < total; i++) {
      if (mask && mask[i] === 0) continue
      if (Math.abs(curr[i] - bg[i] - bgShift) >= 18) fg++
      if (Math.abs(curr[i] - prev[i] - prevShift) >= 16) mot++
      if (fg >= 8 || mot >= 8) return true
    }
    for (let i = 0; i < total; i++) bg[i] += 0.05 * (curr[i] - bg[i])
    this.commitPrev(curr)
    return false
  }

  /**
   * Computes a normalized bounding box around localized active motion/foreground (<0.15 ms)
   * for hardware-adaptive Motion-ROI zoomed inference. Returns null when still or full-frame change.
   */
  motionRegion(rgb: Uint8Array, width: number, height: number, prepared?: PreparedSceneFrame | null): { left: number; top: number; right: number; bottom: number } | null {
    const p = prepared ?? this.prepareFrame(rgb, width, height)
    if (!p) return null
    const { gw, gh, curr, bgShift, prevShift } = p
    if (!this.bg || !this.prev || this.gw !== gw || this.gh !== gh) return null
    const bg = this.bg
    const prev = this.prev
    const mask = this.getZoneMask(gw, gh)
    let minX = gw, minY = gh, maxX = -1, maxY = -1, count = 0
    for (let y = 0; y < gh; y++) {
      const row = y * gw
      for (let x = 0; x < gw; x++) {
        const i = row + x
        if (mask && mask[i] === 0) continue
        if (Math.abs(curr[i] - prev[i] - prevShift) >= 16 || Math.abs(curr[i] - bg[i] - bgShift) >= 22) {
          count++
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
    // Ignore tiny noise (< 6 cells) or full-frame light/IR flips (> 55% of frame).
    const total = gw * gh
    if (count < 6 || count > total * 0.55 || maxX < minX || maxY < minY) return null
    const boxW = (maxX - minX + 1) / gw
    const boxH = (maxY - minY + 1) / gh
    if (boxW > 0.78 && boxH > 0.78) return null
    return {
      left: minX / gw,
      top: minY / gh,
      right: (maxX + 1) / gw,
      bottom: (maxY + 1) / gh
    }
  }

  /**
   * Seeds or smoothly adapts the background without rejecting detections (used when ignoreStatic is off
   * so Motion-ROI zoom still works cleanly).
   */
  updateBackground(prepared: PreparedSceneFrame | null): void {
    if (!prepared) return
    const { gw, gh, curr } = prepared
    if (!this.bg || !this.prev || this.gw !== gw || this.gh !== gh) {
      this.gw = gw
      this.gh = gh
      this.bg = Float32Array.from(curr)
      this.commitPrev(curr)
      return
    }
    const bg = this.bg
    const total = gw * gh
    for (let i = 0; i < total; i++) bg[i] += 0.05 * (curr[i] - bg[i])
    this.commitPrev(curr)
  }

  evaluate(
    rgb: Uint8Array,
    width: number,
    height: number,
    boxes: Box[],
    keepPresent: boolean,
    prepared?: PreparedSceneFrame | null
  ): { active: Box[]; keptIndices: number[]; staticRejected: number } {
    const p = prepared ?? this.prepareFrame(rgb, width, height)
    if (!p) {
      return { active: boxes.slice(), keptIndices: boxes.map((_, i) => i), staticRejected: 0 }
    }
    const { gw, gh, curr } = p

    // First frame establishes the static room baseline so pre-existing objects do not alert.
    if (!this.bg || !this.prev || this.gw !== gw || this.gh !== gh) {
      this.gw = gw
      this.gh = gh
      this.bg = Float32Array.from(curr)
      this.commitPrev(curr)
      return { active: [], keptIndices: [], staticRejected: boxes.length }
    }

    const bg = this.bg
    const prev = this.prev
    const totalCells = gw * gh
    const bgShift = p.bgShift
    const prevShift = p.prevShift

    // Detect sudden full-frame IR cut-filter or contrast inversions (not uniform brightness shifts
    // and not a single close-up person) and cleanly re-seed background.
    let rawGlobalFg = 0, globalFg = 0, globalMot = 0
    for (let i = 0; i < totalCells; i++) {
      if (Math.abs(curr[i] - bg[i]) >= 18) rawGlobalFg++
      if (Math.abs(curr[i] - bg[i] - bgShift) >= 18) globalFg++
      if (Math.abs(curr[i] - prev[i] - prevShift) >= 16) globalMot++
    }
    if (!keepPresent && rawGlobalFg / totalCells > 0.78 && globalFg / totalCells >= 0.4 && globalMot / totalCells >= 0.4) {
      this.bg.set(curr)
      this.commitPrev(curr)
      return { active: [], keptIndices: [], staticRejected: boxes.length }
    }

    const active: Box[] = []
    const keptIndices: number[] = []
    const boxRegions: { x0: number; y0: number; x1: number; y1: number; freeze: boolean }[] = []
    let staticRejected = 0

    for (let idx = 0; idx < boxes.length; idx++) {
      const b = boxes[idx]
      const x0 = Math.max(0, Math.min(gw - 1, Math.floor(clip(b.left) * gw)))
      const y0 = Math.max(0, Math.min(gh - 1, Math.floor(clip(b.top) * gh)))
      const x1 = Math.max(x0 + 1, Math.min(gw, Math.ceil(clip(b.right) * gw)))
      const y1 = Math.max(y0 + 1, Math.min(gh, Math.ceil(clip(b.bottom) * gh)))
      let fg = 0, mot = 0, cells = 0
      for (let y = y0; y < y1; y++) {
        const row = y * gw
        for (let x = x0; x < x1; x++) {
          const i = row + x
          if (Math.abs(curr[i] - bg[i] - bgShift) >= 18) fg++
          if (Math.abs(curr[i] - prev[i] - prevShift) >= 16) mot++
          cells++
        }
      }
      const fgRatio = cells > 0 ? fg / cells : 0
      const motRatio = cells > 0 ? mot / cells : 0
      const moving = fgRatio >= 0.08 || motRatio >= 0.04 || (keepPresent && fgRatio >= 0.03)
      if (moving) {
        active.push(b)
        keptIndices.push(idx)
        boxRegions.push({ x0, y0, x1, y1, freeze: keepPresent || motRatio >= 0.02 })
      } else {
        staticRejected++
      }
    }

    // Adapt background outside active detections; freeze inside active boxes so a person who
    // walks in and sits still remains foreground.
    if (!this.alphaBuf || this.alphaBuf.length !== totalCells) this.alphaBuf = new Float32Array(totalCells)
    const alphaMap = this.alphaBuf
    alphaMap.fill(0.05)
    for (const r of boxRegions) {
      const a = r.freeze ? 0 : 0.004
      for (let y = r.y0; y < r.y1; y++) {
        const row = y * gw
        for (let x = r.x0; x < r.x1; x++) {
          if (a < alphaMap[row + x]) alphaMap[row + x] = a
        }
      }
    }
    for (let i = 0; i < totalCells; i++) {
      const a = alphaMap[i]
      if (a > 0) bg[i] += a * (curr[i] - bg[i])
    }
    this.commitPrev(curr)
    return { active, keptIndices, staticRejected }
  }
}

export type PresenceLabel = 'person' | 'vehicle' | 'animal'

interface PresenceSlot {
  present: boolean
  presentSince: number
  lingerFired: boolean
  absentSince: number
  absentFrames: number
}

const emptySlot = (): PresenceSlot => ({ present: false, presentSince: -1, lingerFired: false, absentSince: -1, absentFrames: 0 })

export class PersonPresence {
  private readonly slots: Record<PresenceLabel, PresenceSlot> = {
    person: emptySlot(),
    vehicle: emptySlot(),
    animal: emptySlot()
  }

  observe(present: boolean, now: number, label: PresenceLabel = 'person'): boolean {
    const slot = this.slots[label]
    if (present) {
      const entered = !slot.present
      if (entered) { slot.presentSince = now; slot.lingerFired = false }
      slot.present = true; slot.absentSince = -1; slot.absentFrames = 0
      return entered
    }
    if (!slot.present) return false
    if (slot.absentSince < 0) slot.absentSince = now
    slot.absentFrames++
    if (slot.absentFrames >= 3 && now - slot.absentSince >= 8000) {
      this.slots[label] = emptySlot()
    }
    return false
  }

  /** Fires once per presence episode when `label` (default 'person') remains continuously present for >= lingerMs. */
  checkLingering(now: number, lingerMs: number, label: PresenceLabel = 'person'): boolean {
    const slot = this.slots[label]
    if (!slot.present || slot.lingerFired || lingerMs <= 0 || slot.presentSince < 0) return false
    if (now - slot.presentSince >= lingerMs) { slot.lingerFired = true; return true }
    return false
  }

  isPresent(label?: PresenceLabel): boolean {
    if (label) return this.slots[label].present
    return this.slots.person.present || this.slots.vehicle.present || this.slots.animal.present
  }

  pause(): void {
    for (const slot of Object.values(this.slots)) { slot.absentSince = -1; slot.absentFrames = 0 }
  }

  reset(): void {
    this.slots.person = emptySlot()
    this.slots.vehicle = emptySlot()
    this.slots.animal = emptySlot()
  }
}

export interface Box { left: number; top: number; right: number; bottom: number; confidence: number; label?: 'person' | 'vehicle' | 'animal' }

const width = (b: Box): number => b.right - b.left
const height = (b: Box): number => b.bottom - b.top
const cx = (b: Box): number => (b.left + b.right) / 2
const cy = (b: Box): number => (b.top + b.bottom) / 2
const clip = (x: number): number => Math.max(0, Math.min(1, x))
// Java float math is emulated where boundary comparisons depend on single precision.
const f = Math.fround

export function reject(b: Box, zone: string): string | null {
  if (![b.left, b.top, b.right, b.bottom].every(Number.isFinite)) return 'Invalid coordinates'
  if (b.left < -0.25 || b.top < -0.25 || b.right > 1.25 || b.bottom > 1.25) return 'Box far outside frame'
  const w = f(clip(b.right) - clip(b.left)), h = f(clip(b.bottom) - clip(b.top))
  if (w <= 0 || h <= 0) return 'Invalid box'
  const highConf = b.confidence >= 65
  const maxArea = highConf ? 0.85 : 0.65
  const maxW = highConf ? 0.92 : 0.85
  if (f(w * h) > f(maxArea) || w > f(maxW)) return 'Rejected oversized box'
  if (w < f(0.015) || h < f(0.03)) return 'Rejected tiny box'
  const maxAspect = b.label === 'vehicle' || b.label === 'animal' ? 3.6 : highConf ? 2.4 : 1.8
  if (f(f(w * 320) / f(h * 180)) > f(maxAspect)) return 'Rejected wide box'
  const parsed = parseZone(zone)
  // For include (active) zones, accept either the box center or ground-plane feet anchor so tall people
  // standing on a porch/driveway aren't rejected when their torso extends above the upper zone edge.
  const allowed = parsed.mode === 'include'
    ? (boxAllowedByZone(b, parsed, 'ground') || boxAllowedByZone(b, parsed, 'center'))
    : boxAllowedByZone(b, parsed, 'center')
  if (!allowed) return parsed.mode === 'include' ? 'Outside active zone' : 'Inside masked zone'
  return null
}

function pairScore(a: Box, b: Box): number {
  if (!related(a, b)) return -1
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  const inter = w * h, union = width(a) * height(a) + width(b) * height(b) - inter
  const iou = union > 0 ? inter / union : 0
  const dist = Math.hypot(cx(a) - cx(b), cy(a) - cy(b))
  return iou + Math.max(0, 1 - dist) * 0.1
}

export function related(a: Box, b: Box): boolean {
  if ((a.label ?? 'person') !== (b.label ?? 'person')) return false
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  const intersection = w * h, union = width(a) * height(a) + width(b) * height(b) - intersection
  if (union > 0 && intersection / union >= 0.15) return true
  const dx = Math.abs(cx(a) - cx(b)), dy = Math.abs(cy(a) - cy(b))
  const areaA = width(a) * height(a), areaB = width(b) * height(b)
  return dx <= Math.max(0.08, Math.max(width(a), width(b)) * 0.65) && dy <= Math.max(0.08, Math.max(height(a), height(b)) * 0.5)
    && areaA > 0 && areaB > 0 && Math.min(areaA, areaB) / Math.max(areaA, areaB) >= 0.2
}

function bitCount(n: number): number { let c = 0; while (n) { c += n & 1; n >>>= 1 } return c }

export class Tracker {
  private static readonly MAX_GAP_MS = 12000
  private tracks: { box: Box; mask: number }[] = []
  private last = -1
  private best = 0
  static required(mode: string): number { return mode === 'Responsive' ? 1 : mode === 'Strict' ? 3 : 2 }
  observe(boxes: Box[], now: number, mode = 'Strict'): boolean {
    if (this.last < 0 || now < this.last || now - this.last > Tracker.MAX_GAP_MS) this.reset()
    this.last = now
    const next: { box: Box; mask: number }[] = []
    this.best = 0
    const strict = mode === 'Strict'
    // Greedy 1-to-1 IoU/proximity assignment so multiple concurrent objects keep distinct tracks.
    const candidates: Array<{ ti: number; bi: number; score: number }> = []
    for (let ti = 0; ti < this.tracks.length; ti++) {
      for (let bi = 0; bi < boxes.length; bi++) {
        const s = pairScore(this.tracks[ti].box, boxes[bi])
        if (s >= 0) candidates.push({ ti, bi, score: s })
      }
    }
    candidates.sort((a, b) => b.score - a.score)
    const matchedTrack = new Set<number>()
    const matchedBox = new Map<number, number>()
    for (const c of candidates) {
      if (matchedTrack.has(c.ti) || matchedBox.has(c.bi)) continue
      matchedTrack.add(c.ti)
      matchedBox.set(c.bi, c.ti)
    }
    for (let bi = 0; bi < boxes.length; bi++) {
      const ti = matchedBox.get(bi)
      const mask = ti !== undefined ? (((this.tracks[ti].mask << 1) & 31) | 1) : 1
      next.push({ box: boxes[bi], mask })
      this.best = Math.max(this.best, Math.min(Tracker.required(mode), bitCount(mask)))
    }
    if (!strict) {
      for (let ti = 0; ti < this.tracks.length; ti++) {
        if (matchedTrack.has(ti)) continue
        const shifted = (this.tracks[ti].mask << 1) & 31
        if (shifted !== 0) next.push({ box: this.tracks[ti].box, mask: shifted })
      }
    }
    this.tracks = next
    return this.best >= Tracker.required(mode)
  }
  /** Labels that were observed on the latest frame and have reached the required hit count. */
  confirmedLabels(mode = 'Strict'): Set<PresenceLabel> {
    const req = Tracker.required(mode)
    const out = new Set<PresenceLabel>()
    for (const t of this.tracks) {
      if ((t.mask & 1) === 1 && bitCount(t.mask) >= req) out.add(t.box.label ?? 'person')
    }
    return out
  }
  streak(): number { return this.best }
  reset(): void { this.tracks = []; this.last = -1; this.best = 0 }
}

/** Letterbox (or center-crop zoom) mapping between the 320x180 frame and the square model input. */
export class Framing {
  readonly cropX: number; readonly cropW: number; readonly scale: number
  readonly padX: number; readonly padY: number; readonly contentW: number; readonly contentH: number
  constructor(readonly width: number, readonly height: number, readonly outW: number, readonly outH: number, zoom: boolean) {
    this.cropW = zoom ? Math.min(width, height) : width
    this.cropX = (width - this.cropW) / 2
    this.scale = Math.min(outW / this.cropW, outH / height)
    this.contentW = this.cropW * this.scale
    this.contentH = height * this.scale
    this.padX = (outW - this.contentW) / 2
    this.padY = (outH - this.contentH) / 2
  }
  content(x: number, y: number): boolean { return x >= this.padX && x < this.padX + this.contentW && y >= this.padY && y < this.padY + this.contentH }
  sourceX(x: number): number { return Math.max(this.cropX, Math.min(this.cropX + this.cropW - 1, this.cropX + (x - this.padX) / this.scale)) }
  sourceY(y: number): number { return Math.max(0, Math.min(this.height - 1, (y - this.padY) / this.scale)) }
  map(l: number, t: number, r: number, b: number, confidence: number): Box | null {
    if (![l, t, r, b].every(Number.isFinite) || r <= l || b <= t) return null
    const x1 = l * this.outW, x2 = r * this.outW, y1 = t * this.outH, y2 = b * this.outH
    const raw = (x2 - x1) * (y2 - y1)
    const ix1 = Math.max(x1, this.padX), ix2 = Math.min(x2, this.padX + this.contentW)
    const iy1 = Math.max(y1, this.padY), iy2 = Math.min(y2, this.padY + this.contentH)
    if (ix2 <= ix1 || iy2 <= iy1 || ((ix2 - ix1) * (iy2 - iy1)) / raw < 0.6) return null
    // Allow high-confidence close-ups and zoomed Motion-ROI crops (up to 92% of crop); low-confidence full-crop boxes stay rejected.
    const maxCropArea = confidence >= 65 ? 0.92 : 0.65
    if (((ix2 - ix1) * (iy2 - iy1)) / (this.contentW * this.contentH) > maxCropArea) return null
    return {
      left: (this.cropX + (ix1 - this.padX) / this.scale) / this.width,
      top: (iy1 - this.padY) / this.scale / this.height,
      right: (this.cropX + (ix2 - this.padX) / this.scale) / this.width,
      bottom: (iy2 - this.padY) / this.scale / this.height,
      confidence
    }
  }
}

/** Grayscale/night enhancement; returns a new buffer and never modifies the input. */
export function enhance(rgb: Uint8Array, w: number, h: number, enabled: boolean): { pixels: Uint8Array; applied: boolean } {
  if (!enabled) return { pixels: rgb, applied: false }
  const pixels = w * h
  let neutral = 0, n = 0
  const histogram = new Int32Array(256)
  for (let i = 0; i < pixels; i += 4) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2]
    if (Math.max(r, g, b) - Math.min(r, g, b) <= 12) neutral++
    histogram[(77 * r + 150 * g + 29 * b) >> 8]++
    n++
  }
  if (n === 0 || neutral * 100 < n * 95) return { pixels: rgb, applied: false }
  let low = 0, high = 255, sum = 0
  const floor = Math.max(1, Math.trunc(n / 20))
  while (low < 255 && (sum += histogram[low]) < floor) low++
  sum = 0
  while (high > 0 && (sum += histogram[high]) < floor) high--
  const gray = luminance(rgb), out = new Uint8Array(rgb.length)
  // Shadow-lifting gamma curve (0.72) reveals dark cars and clothing in night IR instead of crushing shadows.
  const span = Math.max(1, high - low)
  const lut = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    const norm = Math.max(0, Math.min(1, (i - low) / span))
    lut[i] = Math.max(0, Math.min(255, Math.round(Math.pow(norm, 0.72) * 255)))
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = gray[i]
    let total = v * 4, weight = 4
    if (x > 0 && Math.abs(gray[i - 1] - v) <= 18) { total += gray[i - 1]; weight++ }
    if (x + 1 < w && Math.abs(gray[i + 1] - v) <= 18) { total += gray[i + 1]; weight++ }
    if (y > 0 && Math.abs(gray[i - w] - v) <= 18) { total += gray[i - w]; weight++ }
    if (y + 1 < h && Math.abs(gray[i + w] - v) <= 18) { total += gray[i + w]; weight++ }
    const value = lut[Math.max(0, Math.min(255, Math.round(total / weight)))]
    out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = value
  }
  return { pixels: out, applied: true }
}

/** Pixel rectangle inside a decoded RGB frame. */
export interface ContentBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Auto-detects solid black pillarbox/letterbox borders (common on 4:3 / 1:1 indoor cameras
 * embedded in 16:9 streams) in <0.05 ms so AI models don't waste pixels on black bars.
 */
export function detectContentBounds(rgb: Uint8Array, width: number, height: number): ContentBounds {
  const full: ContentBounds = { x: 0, y: 0, width, height }
  if (width < 64 || height < 64 || rgb.length < width * height * 3) return full
  const BLACK = 14
  const maxTrimX = Math.floor(width * 0.35)
  const maxTrimY = Math.floor(height * 0.25)
  const rowStep = Math.max(1, Math.floor(height / 16))
  const colStep = Math.max(1, Math.floor(width / 20))

  const colDark = (x: number): boolean => {
    for (let y = rowStep; y < height - rowStep; y += rowStep) {
      const i = (y * width + x) * 3
      if (rgb[i] > BLACK || rgb[i + 1] > BLACK || rgb[i + 2] > BLACK) return false
    }
    return true
  }
  const rowDark = (y: number): boolean => {
    for (let x = colStep; x < width - colStep; x += colStep) {
      const i = (y * width + x) * 3
      if (rgb[i] > BLACK || rgb[i + 1] > BLACK || rgb[i + 2] > BLACK) return false
    }
    return true
  }

  let left = 0
  while (left < maxTrimX && colDark(left)) left += 4
  let right = width
  while (width - right < maxTrimX && colDark(right - 1)) right -= 4
  let top = 0
  while (top < maxTrimY && rowDark(top)) top += 4
  let bottom = height
  while (height - bottom < maxTrimY && rowDark(bottom - 1)) bottom -= 4

  // If the entire scene is pitch black (e.g. night with IR off), don't trim at all.
  const cw = right - left, ch = bottom - top
  if (cw < width * 0.4 || ch < height * 0.5) return full
  if (left < 16 && width - right < 16 && top < 16 && height - bottom < 16) return full
  return { x: left, y: top, width: cw, height: ch }
}

/**
 * Expands a normalized motion ROI into a padded square pixel crop clamped inside content bounds
 * so a zoomed second AI pass preserves full-body & room context for distant people.
 */
export function computeRoiCrop(
  content: ContentBounds,
  roi: { left: number; top: number; right: number; bottom: number },
  frameW: number,
  frameH: number
): ContentBounds | null {
  const rx0 = Math.max(content.x, roi.left * frameW)
  const ry0 = Math.max(content.y, roi.top * frameH)
  const rx1 = Math.min(content.x + content.width, roi.right * frameW)
  const ry1 = Math.min(content.y + content.height, roi.bottom * frameH)
  if (rx1 <= rx0 || ry1 <= ry0) return null

  const cx = (rx0 + rx1) / 2
  const cy = (ry0 + ry1) / 2
  const rawSide = Math.max(rx1 - rx0, ry1 - ry0) * 1.9
  const minSide = Math.min(content.width, content.height) * 0.42
  const maxSide = Math.min(content.width, content.height) * 0.85
  const side = Math.round(Math.max(minSide, Math.min(maxSide, rawSide)))
  if (side >= content.width * 0.88 && side >= content.height * 0.88) return null

  const x = Math.round(Math.max(content.x, Math.min(content.x + content.width - side, cx - side / 2)))
  const y = Math.round(Math.max(content.y, Math.min(content.y + content.height - side, cy - side / 2)))
  return { x, y, width: side, height: side }
}

/** Synchronizes the motion worker's delivery with the popup preview lifecycle. */
export class LocalClipHandoff {
  private delivery = ''
  private pendingRequest = ''
  private resultPosted = false
  beginDelivery(key: string): boolean {
    if (!key || this.delivery !== '') return false
    this.delivery = key
    return true
  }
  deliveryPending(): boolean { return this.delivery !== '' }
  finishDelivery(key: string): void { if (this.delivery === key) this.delivery = '' }
  request(key: string): boolean {
    if (!key || key !== this.delivery) return false
    this.pendingRequest = key; this.resultPosted = false
    return true
  }
  requested(key: string): boolean { return !!key && this.pendingRequest !== '' && this.pendingRequest === key }
  canPoll(key: string): boolean { return this.requested(key) && !this.resultPosted }
  markResult(key: string): boolean { if (!this.canPoll(key)) return false; this.resultPosted = true; return true }
  complete(key: string): boolean { if (!this.requested(key)) return false; this.cancelRequest(); return true }
  cancelRequest(): void { this.pendingRequest = ''; this.resultPosted = false }
}
