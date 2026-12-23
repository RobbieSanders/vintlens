// Isolated AI process: ONNX Runtime running D-FINE-M Transformer (Accurate, 55.1 mAP, Apache-2.0)
// or Megvii YOLOX-s (Fast, 40.5 mAP, Apache-2.0).
// Features hardware-adaptive accuracy improvements:
// - Auto-crops solid black pillarbox/letterbox borders (indoor 4:3 / 1:1 streams in 16:9 frames).
// - Runs D-FINE-M on CPU (DirectML's GridSample kernel corrupts D-FINE deformable attention logits)
//   with its official direct 640x640 resize (`do_pad: false`), while YOLOX-s uses DirectML GPU (~4 ms).
// - Runs a zoomed Motion-ROI second pass ONLY when Pass 1 misses and hardware is fast (<= 280 ms),
//   keeping low-end CPUs smooth while boosting distant/indoor person detection dramatically.
import { cpus } from 'node:os'
import { basename } from 'node:path'
import * as ort from 'onnxruntime-node'
import { Framing, computeRoiCrop, detectContentBounds, enhance, reject, type Box, type ContentBounds } from './logic'
import { decodeDfine, decodeYolox, nms, type DetectedBox, type DetectionLabel } from './yolox'

const INPUT = 640
const PLANE = INPUT * INPUT
const ROI_BUDGET_MS = 280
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
let dmlRuntimeFailed = false
let modelPath = ''
const input = new Float32Array(3 * PLANE)
const clip = (x: number): number => Math.max(0, Math.min(1, x))

async function releaseSession(target: ort.InferenceSession | null): Promise<void> {
  if (!target) return
  try { await target.release() } catch { /* best effort */ }
}

async function initialize(wantGpu: boolean): Promise<ort.InferenceSession> {
  if (!modelPath) throw new Error('Model path unavailable')
  // DirectML's GridSample operator corrupts D-FINE-M deformable-attention logits (producing ~6-15%
  // garbage scores instead of ~90%+); always run D-FINE-M on CPU while YOLOX-s uses DirectML GPU.
  const isDfineModel = basename(modelPath).toLowerCase().includes('dfine')
  const effectiveGpu = wantGpu && !isDfineModel && !dmlRuntimeFailed
  if (session && sessionGpu === effectiveGpu && sessionModelPath === modelPath) return session
  const prev = session
  session = null
  await releaseSession(prev)
  sessionGpu = effectiveGpu
  sessionModelPath = modelPath
  const threads = Math.min(isDfineModel ? 8 : 4, Math.max(2, Math.floor(cpus().length / 2)))
  let candidate: ort.InferenceSession | null = null
  if (effectiveGpu) {
    // Try fastest available Windows GPU EP explicitly (CUDA if installed, then DirectML) without silent CPU fallback.
    for (const ep of ['cuda', 'dml'] as const) {
      try {
        candidate = await ort.InferenceSession.create(modelPath, {
          executionProviders: [ep], intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: 'all'
        })
        activeProvider = 'dml'
        break
      } catch {
        candidate = null
      }
    }
  }
  if (!candidate) {
    candidate = await ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'], intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: 'all'
    })
    activeProvider = 'cpu'
  }
  if (candidate.inputNames.length < 1 || candidate.outputNames.length < 1) {
    await releaseSession(candidate)
    throw new Error('Unsupported AI model')
  }
  session = candidate
  return candidate
}

/**
 * Runs one D-FINE-M pass over a specified pixel crop (`region`) using D-FINE's official
 * RTDetrImageProcessor preprocessing: RGB 0..1, direct bilinear resize to 640x640 (`do_pad: false`).
 * Solid black pillarboxes are already trimmed by `detectContentBounds` beforehand.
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
  const inv255 = 1 / 255
  const rBase = 0, gBase = PLANE, bBase = PLANE * 2
  const scaleX = region.width / INPUT
  const scaleY = region.height / INPUT

  const minX = region.x, maxX = Math.min(frameW - 1, region.x + region.width - 1)
  const minY = region.y, maxY = Math.min(frameH - 1, region.y + region.height - 1)

  for (let y = 0; y < INPUT; y++) {
    const rowOffset = y * INPUT
    const sy = Math.max(minY, Math.min(maxY, region.y + (y + 0.5) * scaleY - 0.5))
    const y0 = Math.trunc(sy), y1 = Math.min(maxY, y0 + 1), fy = sy - y0
    const row0 = y0 * frameW, row1 = y1 * frameW
    const oneMinusFy = 1 - fy
    for (let x = 0; x < INPUT; x++) {
      const idx = rowOffset + x
      const sx = Math.max(minX, Math.min(maxX, region.x + (x + 0.5) * scaleX - 0.5))
      const x0 = Math.trunc(sx), x1 = Math.min(maxX, x0 + 1), fx = sx - x0
      const oneMinusFx = 1 - fx
      const p00 = (row0 + x0) * 3, p01 = (row0 + x1) * 3, p10 = (row1 + x0) * 3, p11 = (row1 + x1) * 3
      input[rBase + idx] = ((pixels[p00] * oneMinusFx + pixels[p01] * fx) * oneMinusFy + (pixels[p10] * oneMinusFx + pixels[p11] * fx) * fy) * inv255
      input[gBase + idx] = ((pixels[p00 + 1] * oneMinusFx + pixels[p01 + 1] * fx) * oneMinusFy + (pixels[p10 + 1] * oneMinusFx + pixels[p11 + 1] * fx) * fy) * inv255
      input[bBase + idx] = ((pixels[p00 + 2] * oneMinusFx + pixels[p01 + 2] * fx) * oneMinusFy + (pixels[p10 + 2] * oneMinusFx + pixels[p11 + 2] * fx) * fy) * inv255
    }
  }

  const inputTensor = new ort.Tensor('float32', input, [1, 3, INPUT, INPUT])
  let outputs: ort.InferenceSession.OnnxValueMapType | null = null
  let decoded: ReturnType<typeof decodeDfine>
  try {
    outputs = await model.run({ [model.inputNames[0]]: inputTensor })
    const logits = outputs['logits'].data as Float32Array
    const predBoxes = outputs['pred_boxes'].data as Float32Array
    // Decode down to 0.15 so a weak candidate can guide a zoomed ROI pass if Pass 1 misses threshold.
    const weakFloor = Math.min(threshold, 0.15)
    decoded = decodeDfine(logits, predBoxes, weakFloor, enabled)
  } finally {
    inputTensor.dispose()
    if (outputs) for (const t of Object.values(outputs)) t.dispose()
  }
  const suppressed = nms(decoded.candidates, 0.65, 25)

  const mapToFull = (det: DetectedBox): Box | null => {
    const l = (region.x + clip(det.left) * region.width) / frameW
    const r = (region.x + clip(det.right) * region.width) / frameW
    const t = (region.y + clip(det.top) * region.height) / frameH
    const b = (region.y + clip(det.bottom) * region.height) / frameH
    if (r <= l || b <= t) return null
    return { left: l, top: t, right: r, bottom: b, confidence: det.confidence, label: det.label }
  }

  const boxes: Box[] = []
  let bestWeakBox: Box | null = null
  for (const det of suppressed) {
    const mapped = mapToFull(det)
    if (!mapped) continue
    const rawScore = det.score ?? det.confidence / 100
    if (rawScore >= threshold) boxes.push(mapped)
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
  const padX = Math.floor(framing.padX)
  const padY = Math.floor(framing.padY)
  const contentW = Math.max(1, Math.min(INPUT - padX, Math.round(framing.contentW)))
  const contentH = Math.max(1, Math.min(INPUT - padY, Math.round(framing.contentH)))
  const exactCopy = contentW === region.width && contentH === region.height

  if (padY > 0) {
    const topPixels = padY * INPUT
    input.fill(114, bBase, bBase + topPixels)
    input.fill(114, gBase, gBase + topPixels)
    input.fill(114, rBase, rBase + topPixels)
  }
  const bottomStart = padY + contentH
  if (bottomStart < INPUT) {
    const startOff = bottomStart * INPUT
    input.fill(114, bBase + startOff, bBase + PLANE)
    input.fill(114, gBase + startOff, gBase + PLANE)
    input.fill(114, rBase + startOff, rBase + PLANE)
  }

  for (let y = padY; y < bottomStart; y++) {
    const rowOffset = y * INPUT
    if (padX > 0) {
      input.fill(114, bBase + rowOffset, bBase + rowOffset + padX)
      input.fill(114, gBase + rowOffset, gBase + rowOffset + padX)
      input.fill(114, rBase + rowOffset, rBase + rowOffset + padX)
    }
    const rightStart = padX + contentW
    if (rightStart < INPUT) {
      input.fill(114, bBase + rowOffset + rightStart, bBase + rowOffset + INPUT)
      input.fill(114, gBase + rowOffset + rightStart, gBase + rowOffset + INPUT)
      input.fill(114, rBase + rowOffset + rightStart, rBase + rowOffset + INPUT)
    }
    if (exactCopy) {
      const sy = Math.min(frameH - 1, region.y + (y - padY))
      let p = (sy * frameW + region.x) * 3
      let idx = rowOffset + padX
      for (let x = 0; x < contentW; x++, idx++, p += 3) {
        input[rBase + idx] = pixels[p]
        input[gBase + idx] = pixels[p + 1]
        input[bBase + idx] = pixels[p + 2]
      }
      continue
    }
    const maxY = Math.min(frameH - 1, region.y + region.height - 1)
    const maxX = Math.min(frameW - 1, region.x + region.width - 1)
    const sy = Math.max(region.y, Math.min(maxY, region.y + framing.sourceY(y)))
    const y0 = Math.trunc(sy), y1 = Math.min(maxY, y0 + 1), fy = sy - y0
    const row0 = y0 * frameW, row1 = y1 * frameW
    for (let x = padX; x < rightStart; x++) {
      const idx = rowOffset + x
      const sx = Math.max(region.x, Math.min(maxX, region.x + framing.sourceX(x)))
      const x0 = Math.trunc(sx), x1 = Math.min(maxX, x0 + 1), fx = sx - x0
      const p00 = (row0 + x0) * 3, p01 = (row0 + x1) * 3, p10 = (row1 + x0) * 3, p11 = (row1 + x1) * 3
      input[rBase + idx] = (pixels[p00] * (1 - fx) + pixels[p01] * fx) * (1 - fy) + (pixels[p10] * (1 - fx) + pixels[p11] * fx) * fy
      input[gBase + idx] = (pixels[p00 + 1] * (1 - fx) + pixels[p01 + 1] * fx) * (1 - fy) + (pixels[p10 + 1] * (1 - fx) + pixels[p11 + 1] * fx) * fy
      input[bBase + idx] = (pixels[p00 + 2] * (1 - fx) + pixels[p01 + 2] * fx) * (1 - fy) + (pixels[p10 + 2] * (1 - fx) + pixels[p11 + 2] * fx) * fy
    }
  }
  const inputTensor = new ort.Tensor('float32', input, [1, 3, INPUT, INPUT])
  let outputs: ort.InferenceSession.OnnxValueMapType | null = null
  let decoded: ReturnType<typeof decodeYolox>
  try {
    outputs = await model.run({ [model.inputNames[0]]: inputTensor })
    const raw = outputs[model.outputNames[0]].data as Float32Array
    decoded = decodeYolox(raw, INPUT, threshold, enabled)
  } finally {
    inputTensor.dispose()
    if (outputs) for (const t of Object.values(outputs)) t.dispose()
  }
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
  queue = queue.then(async () => {
    try {
      if (data.modelPath) modelPath = data.modelPath
      const result = await infer(data)
      port.postMessage({ id: data.id, result })
    } catch (error) {
      const wasDml = activeProvider === 'dml'
      const prev = session
      session = null
      await releaseSession(prev)
      if (wasDml && !dmlRuntimeFailed) {
        // DirectML runtime failure (e.g. GPU TDR): permanently fall back to CPU for this worker session and retry once.
        dmlRuntimeFailed = true
        try {
          const fallback = await infer({ ...data, gpu: false })
          port.postMessage({ id: data.id, result: fallback })
          return
        } catch (cpuErr) {
          port.postMessage({ id: data.id, error: 'Interpreter: ' + (cpuErr instanceof Error ? cpuErr.message : 'Error').slice(0, 120) })
          return
        }
      }
      port.postMessage({ id: data.id, error: 'Interpreter: ' + (error instanceof Error ? error.message : 'Error').slice(0, 120) })
    }
  })
})
