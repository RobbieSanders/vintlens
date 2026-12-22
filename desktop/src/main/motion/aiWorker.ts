// Isolated AI process: ONNX Runtime running D-FINE-M Transformer (Accurate, 55.1 mAP, Apache-2.0)
// or Megvii YOLOX-s (Fast, 40.5 mAP, Apache-2.0).
// Features hardware-adaptive accuracy improvements:
// - Auto-crops solid black pillarbox/letterbox borders (indoor 4:3 / 1:1 streams in 16:9 frames).
// - Preserves natural aspect ratio via neutral gray letterboxing (no 1.78x vertical stretching).
// - Runs a zoomed Motion-ROI second pass ONLY when Pass 1 misses and hardware is fast (<= 180 ms),
//   keeping low-end GPUs & CPUs smooth while boosting distant/indoor person detection dramatically.
import { cpus } from 'node:os'
import * as ort from 'onnxruntime-node'
import { Framing, computeRoiCrop, detectContentBounds, enhance, reject, type Box, type ContentBounds } from './logic'
import { decodeDfine, decodeYolox, nms, type DetectedBox, type DetectionLabel } from './yolox'

const INPUT = 640
const PLANE = INPUT * INPUT
const ROI_BUDGET_MS = 180
const port = (process as unknown as { parentPort: { on(e: 'message', l: (m: { data: Request }) => void): void; postMessage(m: unknown): void } }).parentPort

interface Request {
  id: number
  modelPath?: string
  pixels: Uint8Array
  width: number
  height: number
  threshold: number
  night: boolean
  zone: string
  framing: string
  classes?: DetectionLabel[]
  gpu?: boolean
  roi?: { left: number; top: number; right: number; bottom: number } | null
}

let session: ort.InferenceSession | null = null
let sessionGpu = false
let sessionModelPath = ''
let activeProvider: 'cpu' | 'dml' = 'cpu'
let modelPath = ''
const input = new Float32Array(3 * PLANE)
const clip = (x: number): number => Math.max(0, Math.min(1, x))

async function initialize(wantGpu: boolean): Promise<ort.InferenceSession> {
  if (session && sessionGpu === wantGpu && sessionModelPath === modelPath) return session
  session = null
  sessionGpu = wantGpu
  sessionModelPath = modelPath
  if (!modelPath) throw new Error('Model path unavailable')
  const threads = Math.min(4, Math.max(2, Math.floor(cpus().length / 2)))
  let candidate: ort.InferenceSession | null = null
  if (wantGpu) {
    try {
      candidate = await ort.InferenceSession.create(modelPath, {
        executionProviders: ['dml', 'cpu'], intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: 'all'
      })
      activeProvider = 'dml'
    } catch {
      candidate = null
    }
  }
  if (!candidate) {
    candidate = await ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'], intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: 'all'
    })
    activeProvider = 'cpu'
  }
  if (candidate.inputNames.length < 1 || candidate.outputNames.length < 1) throw new Error('Unsupported AI model')
  session = candidate
  return candidate
}

/**
 * Runs one D-FINE-M pass over a specified pixel crop (`region`) using aspect-ratio-preserving
 * neutral gray letterboxing so people are never stretched vertically.
 */
async function runDfinePass(
  model: ort.InferenceSession,
  pixels: Uint8Array,
  frameW: number,
  frameH: number,
  region: ContentBounds,
  threshold: number,
  enabled: ReadonlySet<DetectionLabel>
): Promise<{ boxes: Box[]; peak: number; bestWeakBox: Box | null }> {
  const scale = Math.min(INPUT / region.width, INPUT / region.height)
  const scaledW = Math.max(1, Math.round(region.width * scale))
  const scaledH = Math.max(1, Math.round(region.height * scale))
  const padX = Math.floor((INPUT - scaledW) / 2)
  const padY = Math.floor((INPUT - scaledH) / 2)
  const inv255 = 1 / 255
  const PAD = 114 / 255
  const rBase = 0, gBase = PLANE, bBase = PLANE * 2
  const exactCopy = scaledW === region.width && scaledH === region.height

  // Fill top/bottom letterbox bands once using TypedArray.fill.
  if (padY > 0) {
    const topPixels = padY * INPUT
    input.fill(PAD, rBase, rBase + topPixels)
    input.fill(PAD, gBase, gBase + topPixels)
    input.fill(PAD, bBase, bBase + topPixels)
  }
  const bottomStart = padY + scaledH
  if (bottomStart < INPUT) {
    const startOff = bottomStart * INPUT
    input.fill(PAD, rBase + startOff, rBase + PLANE)
    input.fill(PAD, gBase + startOff, gBase + PLANE)
    input.fill(PAD, bBase + startOff, bBase + PLANE)
  }

  for (let y = padY; y < bottomStart; y++) {
    const rowOffset = y * INPUT
    if (padX > 0) {
      input.fill(PAD, rBase + rowOffset, rBase + rowOffset + padX)
      input.fill(PAD, gBase + rowOffset, gBase + rowOffset + padX)
      input.fill(PAD, bBase + rowOffset, bBase + rowOffset + padX)
    }
    const rightStart = padX + scaledW
    if (rightStart < INPUT) {
      input.fill(PAD, rBase + rowOffset + rightStart, rBase + rowOffset + INPUT)
      input.fill(PAD, gBase + rowOffset + rightStart, gBase + rowOffset + INPUT)
      input.fill(PAD, bBase + rowOffset + rightStart, bBase + rowOffset + INPUT)
    }
    if (exactCopy) {
      const sy = Math.min(frameH - 1, region.y + (y - padY))
      let p = (sy * frameW + region.x) * 3
      let idx = rowOffset + padX
      for (let x = 0; x < scaledW; x++, idx++, p += 3) {
        input[rBase + idx] = pixels[p] * inv255
        input[gBase + idx] = pixels[p + 1] * inv255
        input[bBase + idx] = pixels[p + 2] * inv255
      }
      continue
    }
    const sy = Math.max(0, Math.min(frameH - 1, region.y + ((y - padY + 0.5) * region.height) / scaledH - 0.5))
    const y0 = Math.trunc(sy), y1 = Math.min(frameH - 1, y0 + 1), fy = sy - y0
    const row0 = y0 * frameW, row1 = y1 * frameW
    for (let x = padX; x < rightStart; x++) {
      const idx = rowOffset + x
      const sx = Math.max(0, Math.min(frameW - 1, region.x + ((x - padX + 0.5) * region.width) / scaledW - 0.5))
      const x0 = Math.trunc(sx), x1 = Math.min(frameW - 1, x0 + 1), fx = sx - x0
      const p00 = (row0 + x0) * 3, p01 = (row0 + x1) * 3, p10 = (row1 + x0) * 3, p11 = (row1 + x1) * 3
      input[rBase + idx] = ((pixels[p00] * (1 - fx) + pixels[p01] * fx) * (1 - fy) + (pixels[p10] * (1 - fx) + pixels[p11] * fx) * fy) * inv255
      input[gBase + idx] = ((pixels[p00 + 1] * (1 - fx) + pixels[p01 + 1] * fx) * (1 - fy) + (pixels[p10 + 1] * (1 - fx) + pixels[p11 + 1] * fx) * fy) * inv255
      input[bBase + idx] = ((pixels[p00 + 2] * (1 - fx) + pixels[p01 + 2] * fx) * (1 - fy) + (pixels[p10 + 2] * (1 - fx) + pixels[p11 + 2] * fx) * fy) * inv255
    }
  }

  const outputs = await model.run({ [model.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, INPUT, INPUT]) })
  const logits = outputs['logits'].data as Float32Array
  const predBoxes = outputs['pred_boxes'].data as Float32Array
  // Decode down to 0.15 so a weak candidate can guide a zoomed ROI pass if Pass 1 misses threshold.
  const weakFloor = Math.min(threshold, 0.15)
  const decoded = decodeDfine(logits, predBoxes, weakFloor, enabled)
  const suppressed = nms(decoded.candidates, 0.65, 25)

  const mapToFull = (det: DetectedBox): Box | null => {
    const px0 = (det.left * INPUT - padX) / scaledW
    const px1 = (det.right * INPUT - padX) / scaledW
    const py0 = (det.top * INPUT - padY) / scaledH
    const py1 = (det.bottom * INPUT - padY) / scaledH
    const l = (region.x + clip(px0) * region.width) / frameW
    const r = (region.x + clip(px1) * region.width) / frameW
    const t = (region.y + clip(py0) * region.height) / frameH
    const b = (region.y + clip(py1) * region.height) / frameH
    if (r <= l || b <= t) return null
    return { left: l, top: t, right: r, bottom: b, confidence: det.confidence, label: det.label }
  }

  const boxes: Box[] = []
  let bestWeakBox: Box | null = null
  const thresholdPct = Math.round(threshold * 100)
  for (const det of suppressed) {
    const mapped = mapToFull(det)
    if (!mapped) continue
    if (det.confidence >= thresholdPct) boxes.push(mapped)
    else if (!bestWeakBox || det.confidence > bestWeakBox.confidence) bestWeakBox = mapped
  }
  return { boxes, peak: decoded.peak, bestWeakBox }
}

/** Runs one YOLOX-s pass over a specified pixel crop (`region`). */
async function runYoloxPass(
  model: ort.InferenceSession,
  pixels: Uint8Array,
  frameW: number,
  frameH: number,
  region: ContentBounds,
  threshold: number,
  enabled: ReadonlySet<DetectionLabel>
): Promise<{ boxes: Box[]; peak: number }> {
  const framing = new Framing(region.width, region.height, INPUT, INPUT, false)
  const bBase = 0, gBase = PLANE, rBase = PLANE * 2
  for (let y = 0; y < INPUT; y++) {
    const syLocal = framing.sourceY(y)
    const sy = Math.max(0, Math.min(frameH - 1, region.y + syLocal))
    const y0 = Math.trunc(sy), y1 = Math.min(frameH - 1, y0 + 1), fy = sy - y0
    const rowOffset = y * INPUT
    for (let x = 0; x < INPUT; x++) {
      const idx = rowOffset + x
      if (!framing.content(x, y)) {
        input[bBase + idx] = 114; input[gBase + idx] = 114; input[rBase + idx] = 114
        continue
      }
      const sxLocal = framing.sourceX(x)
      const sx = Math.max(0, Math.min(frameW - 1, region.x + sxLocal))
      const x0 = Math.trunc(sx), x1 = Math.min(frameW - 1, x0 + 1), fx = sx - x0
      const p00 = (y0 * frameW + x0) * 3, p01 = (y0 * frameW + x1) * 3, p10 = (y1 * frameW + x0) * 3, p11 = (y1 * frameW + x1) * 3
      const r = (pixels[p00] * (1 - fx) + pixels[p01] * fx) * (1 - fy) + (pixels[p10] * (1 - fx) + pixels[p11] * fx) * fy
      const g = (pixels[p00 + 1] * (1 - fx) + pixels[p01 + 1] * fx) * (1 - fy) + (pixels[p10 + 1] * (1 - fx) + pixels[p11 + 1] * fx) * fy
      const b = (pixels[p00 + 2] * (1 - fx) + pixels[p01 + 2] * fx) * (1 - fy) + (pixels[p10 + 2] * (1 - fx) + pixels[p11 + 2] * fx) * fy
      input[bBase + idx] = b; input[gBase + idx] = g; input[rBase + idx] = r
    }
  }
  const outputs = await model.run({ [model.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, INPUT, INPUT]) })
  const raw = outputs[model.outputNames[0]].data as Float32Array
  const decoded = decodeYolox(raw, INPUT, threshold, enabled)
  const suppressed = nms(decoded.candidates, 0.45, 25)
  const boxes: Box[] = []
  for (const det of suppressed) {
    const mapped = framing.map(det.left, det.top, det.right, det.bottom, det.confidence)
    if (!mapped) continue
    boxes.push({
      left: (region.x + mapped.left * region.width) / frameW,
      top: (region.y + mapped.top * region.height) / frameH,
      right: (region.x + mapped.right * region.width) / frameW,
      bottom: (region.y + mapped.bottom * region.height) / frameH,
      confidence: det.confidence,
      label: det.label
    })
  }
  return { boxes, peak: decoded.peak }
}

async function infer(request: Request): Promise<unknown> {
  const { width, height, threshold } = request
  if (width < 160 || height < 90 || !request.pixels || request.pixels.length !== width * height * 3 || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error('Invalid AI frame')
  }
  const model = await initialize(!!request.gpu)
  const started = performance.now()
  const enhanced = enhance(request.pixels, width, height, request.night)
  const pixels = enhanced.pixels
  const zoom = request.framing === 'Center zoom'
  const isDfine = model.outputNames.includes('logits') && model.outputNames.includes('pred_boxes')
  const enabled = new Set<DetectionLabel>(request.classes?.length ? request.classes : ['person'])

  // 1. Auto-trim solid black pillarbox/letterbox bars before running inference.
  const content = detectContentBounds(pixels, width, height)
  const primaryRegion: ContentBounds = zoom
    ? (() => {
        const side = Math.min(content.width, content.height)
        return { x: content.x + Math.floor((content.width - side) / 2), y: content.y + Math.floor((content.height - side) / 2), width: side, height: side }
      })()
    : content

  let rawBoxes: Box[]
  let peak: number
  let weakHint: Box | null = null

  if (isDfine) {
    const pass1 = await runDfinePass(model, pixels, width, height, primaryRegion, threshold, enabled)
    rawBoxes = pass1.boxes
    peak = pass1.peak
    weakHint = pass1.bestWeakBox
  } else {
    const pass1 = await runYoloxPass(model, pixels, width, height, primaryRegion, threshold, enabled)
    rawBoxes = pass1.boxes
    peak = pass1.peak
  }

  const validateBoxes = (candidates: Box[]): { accepted: Box[]; rejected: number; validation: string } => {
    const acc: Box[] = []
    let rej = 0
    let val = peak > 0 ? 'Below confidence threshold' : 'No object candidate'
    for (const candidate of candidates) {
      const reason = reject(candidate, request.zone)
      if (reason !== null) { rej++; val = reason; continue }
      acc.push({
        left: clip(candidate.left) * width,
        top: clip(candidate.top) * height,
        right: clip(candidate.right) * width,
        bottom: clip(candidate.bottom) * height,
        confidence: candidate.confidence,
        label: candidate.label
      })
    }
    if (acc.length) val = 'Valid shape' + (rej > 0 ? ` · ${rej} other box(es) rejected` : '')
    return { accepted: acc, rejected: rej, validation: val }
  }

  let { accepted, rejected, validation } = validateBoxes(rawBoxes)
  const pass1Ms = performance.now() - started

  // 2. Adaptive Motion-ROI zoomed second pass:
  //    Runs ONLY when Pass 1 found nothing AND hardware is fast enough (<= 180 ms) so low-end
  //    GPUs benefit without bogging down slow CPU-only machines.
  if (!accepted.length && !zoom && pass1Ms <= ROI_BUDGET_MS) {
    const roiCrop = (request.roi ? computeRoiCrop(content, request.roi, width, height) : null)
      ?? (weakHint ? computeRoiCrop(content, weakHint, width, height) : null)
    if (roiCrop) {
      const pass2 = isDfine
        ? await runDfinePass(model, pixels, width, height, roiCrop, threshold, enabled)
        : await runYoloxPass(model, pixels, width, height, roiCrop, threshold, enabled)
      if (pass2.peak > peak) peak = pass2.peak
      if (pass2.boxes.length) {
        const res2 = validateBoxes(pass2.boxes)
        if (res2.accepted.length) {
          accepted = res2.accepted
          rejected += res2.rejected
          validation = `${res2.validation} · ROI zoom`
        }
      }
    }
  }

  return {
    boxes: accepted, peak, rejected, validation, elapsed: Math.round(performance.now() - started),
    provider: activeProvider,
    model: isDfine ? 'accurate' : 'fast',
    nightState: enhanced.applied ? 'Night enhancement on' : request.night ? 'Standard color input' : 'Night enhancement off'
  }
}

// Serialize requests so the shared `input` tensor buffer and ONNX session are never accessed
// concurrently by multiple cameras.
let queue: Promise<void> = Promise.resolve()

port.on('message', ({ data }) => {
  if (data.modelPath) modelPath = data.modelPath
  queue = queue.then(async () => {
    try {
      const result = await infer(data)
      port.postMessage({ id: data.id, result })
    } catch (error) {
      session = null
      port.postMessage({ id: data.id, error: 'Interpreter: ' + (error instanceof Error ? error.message : 'Error').slice(0, 120) })
    }
  })
})
