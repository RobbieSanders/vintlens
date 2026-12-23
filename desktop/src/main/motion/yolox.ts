// Pure YOLOX ONNX output decoder, class mapper, and Non-Maximum Suppression (NMS).
// Supports standard Megvii YOLOX exports ([1, 8400, 85] for 640x640, strides 8/16/32).

export type DetectionLabel = 'person' | 'vehicle' | 'animal'

export interface DetectedBox {
  left: number
  top: number
  right: number
  bottom: number
  confidence: number
  /** Exact floating-point score in [0, 1] preserved for NMS ordering and threshold checks. */
  score?: number
  label: DetectionLabel
}

// Standard 0-indexed COCO classes mapped into home-security categories.
const CLASS_MAP: Record<number, DetectionLabel> = {
  0: 'person',
  1: 'vehicle', // bicycle
  2: 'vehicle', // car
  3: 'vehicle', // motorcycle
  5: 'vehicle', // bus
  7: 'vehicle', // truck
  14: 'animal', // bird
  15: 'animal', // cat
  16: 'animal', // dog
  17: 'animal', // horse
  18: 'animal', // sheep
  19: 'animal', // cow
  21: 'animal'  // bear
}

const NUM_CLASSES = 80
const STRIDES = [8, 16, 32] as const

export function categoryForCocoClass(classId: number): DetectionLabel | null {
  return CLASS_MAP[classId] ?? null
}

/**
 * Decodes raw YOLOX grid output into normalized [0, 1] bounding boxes in model-input space.
 * Runs argmax across all 80 COCO classes first so objects YOLOX classifies as non-security
 * classes (e.g. tv, chair, couch, potted plant, refrigerator) are never reported as a person.
 */
export function decodeYolox(
  output: Float32Array,
  inputSize: number,
  threshold: number,
  enabled: ReadonlySet<DetectionLabel>
): { candidates: DetectedBox[]; peak: number } {
  const candidates: DetectedBox[] = []
  let peak = 0
  if (!enabled.size || inputSize <= 0) return { candidates, peak }

  const strideCols = 5 + NUM_CLASSES
  let row = 0
  const invSize = 1 / inputSize

  for (const stride of STRIDES) {
    const grid = inputSize / stride
    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++, row++) {
        const base = row * strideCols
        if (base + strideCols > output.length) break
        const obj = output[base + 4]
        // Fast skip: even if class confidence were 1.0, obj * 1.0 could not beat peak/threshold.
        if (!Number.isFinite(obj) || obj < 0.05) continue
        let bestClass = -1
        let bestProb = 0
        const clsBase = base + 5
        for (let cid = 0; cid < NUM_CLASSES; cid++) {
          const p = output[clsBase + cid]
          if (p > bestProb) { bestProb = p; bestClass = cid }
        }
        const bestLabel = bestClass >= 0 ? CLASS_MAP[bestClass] ?? null : null
        if (!bestLabel || !enabled.has(bestLabel)) continue
        const bestScore = obj * bestProb
        const pct = Math.max(0, Math.min(100, Math.round(bestScore * 100)))
        if (pct > peak) peak = pct
        if (bestScore < threshold) continue

        const cx = (output[base] + gx) * stride
        const cy = (output[base + 1] + gy) * stride
        const w = Math.exp(Math.min(10, output[base + 2])) * stride
        const h = Math.exp(Math.min(10, output[base + 3])) * stride
        if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue

        candidates.push({
          left: (cx - w / 2) * invSize,
          top: (cy - h / 2) * invSize,
          right: (cx + w / 2) * invSize,
          bottom: (cy + h / 2) * invSize,
          confidence: pct,
          score: bestScore,
          label: bestLabel
        })
      }
    }
  }
  return { candidates, peak }
}

/**
 * Decodes D-FINE / RT-DETRv2 transformer outputs (`logits: [1, 300, 80]`, `pred_boxes: [1, 300, 4]`
 * in normalized `[cx, cy, w, h]`). Runs argmax across all 80 COCO classes first so non-security
 * classes (tvmonitor, chair, couch, potted plant, etc.) never report as a person.
 */
export function decodeDfine(
  logits: Float32Array,
  boxes: Float32Array,
  threshold: number,
  enabled: ReadonlySet<DetectionLabel>
): { candidates: DetectedBox[]; peak: number } {
  const candidates: DetectedBox[] = []
  let peak = 0
  if (!enabled.size) return { candidates, peak }
  const queries = Math.min(Math.floor(logits.length / NUM_CLASSES), Math.floor(boxes.length / 4))
  for (let q = 0; q < queries; q++) {
    const lBase = q * NUM_CLASSES
    let bestClass = -1
    let bestLogit = -Infinity
    for (let cid = 0; cid < NUM_CLASSES; cid++) {
      const v = logits[lBase + cid]
      if (Number.isFinite(v) && v > bestLogit) { bestLogit = v; bestClass = cid }
    }
    const bestLabel = bestClass >= 0 ? CLASS_MAP[bestClass] ?? null : null
    if (!bestLabel || !enabled.has(bestLabel)) continue
    const score = 1 / (1 + Math.exp(-bestLogit))
    const pct = Math.max(0, Math.min(100, Math.round(score * 100)))
    if (pct > peak) peak = pct
    if (score < threshold) continue

    const bBase = q * 4
    const cx = boxes[bBase], cy = boxes[bBase + 1], w = boxes[bBase + 2], h = boxes[bBase + 3]
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue
    candidates.push({
      left: cx - w / 2,
      top: cy - h / 2,
      right: cx + w / 2,
      bottom: cy + h / 2,
      confidence: pct,
      score,
      label: bestLabel
    })
  }
  return { candidates, peak }
}

function iou(a: DetectedBox, b: DetectedBox): number {
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  const inter = ix * iy
  if (inter <= 0) return 0
  const areaA = Math.max(0, a.right - a.left) * Math.max(0, a.bottom - a.top)
  const areaB = Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top)
  const union = areaA + areaB - inter
  return union > 0 ? inter / union : 0
}

/** Class-aware greedy Non-Maximum Suppression. */
export function nms(boxes: DetectedBox[], iouThreshold = 0.45, maxKeep = 25): DetectedBox[] {
  if (boxes.length <= 1) return boxes.slice()
  const sorted = [...boxes].sort((a, b) => (b.score ?? b.confidence / 100) - (a.score ?? a.confidence / 100))
  const kept: DetectedBox[] = []
  for (const candidate of sorted) {
    if (kept.some(existing => existing.label === candidate.label && iou(existing, candidate) > iouThreshold)) continue
    kept.push(candidate)
    if (kept.length >= maxKeep) break
  }
  return kept
}
