// Isolated AI process: ONNX Runtime running D-FINE-M Transformer (Accurate, 55.1 mAP, Apache-2.0)
// or Megvii YOLOX-s (Fast, 40.5 mAP, Apache-2.0). Receives 640x360 RGB frames and returns validated
// person/vehicle/animal boxes in frame pixels.
import { cpus } from 'node:os'
import * as ort from 'onnxruntime-node'
import { Framing, enhance, reject, type Box } from './logic'
import { decodeDfine, decodeYolox, nms, type DetectedBox, type DetectionLabel } from './yolox'

const INPUT = 640
const PLANE = INPUT * INPUT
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

  let suppressed: DetectedBox[]
  let peak: number
  let mapBox: (det: DetectedBox) => Box | null

  if (isDfine) {
    // D-FINE expects NCHW float32 in RGB order (0..1), direct bilinear resize to 640x640 (no letterbox).
    const cropW = zoom ? Math.min(width, height) : width
    const cropX = (width - cropW) / 2
    const inv255 = 1 / 255
    const rBase = 0, gBase = PLANE, bBase = PLANE * 2
    for (let y = 0; y < INPUT; y++) {
      const sy = Math.max(0, Math.min(height - 1, ((y + 0.5) * height) / INPUT - 0.5))
      const y0 = Math.trunc(sy), y1 = Math.min(height - 1, y0 + 1), fy = sy - y0
      const rowOffset = y * INPUT
      for (let x = 0; x < INPUT; x++) {
        const sx = Math.max(cropX, Math.min(cropX + cropW - 1, cropX + ((x + 0.5) * cropW) / INPUT - 0.5))
        const x0 = Math.trunc(sx), x1 = Math.min(width - 1, x0 + 1), fx = sx - x0
        const p00 = (y0 * width + x0) * 3, p01 = (y0 * width + x1) * 3, p10 = (y1 * width + x0) * 3, p11 = (y1 * width + x1) * 3
        const idx = rowOffset + x
        input[rBase + idx] = ((pixels[p00] * (1 - fx) + pixels[p01] * fx) * (1 - fy) + (pixels[p10] * (1 - fx) + pixels[p11] * fx) * fy) * inv255
        input[gBase + idx] = ((pixels[p00 + 1] * (1 - fx) + pixels[p01 + 1] * fx) * (1 - fy) + (pixels[p10 + 1] * (1 - fx) + pixels[p11 + 1] * fx) * fy) * inv255
        input[bBase + idx] = ((pixels[p00 + 2] * (1 - fx) + pixels[p01 + 2] * fx) * (1 - fy) + (pixels[p10 + 2] * (1 - fx) + pixels[p11 + 2] * fx) * fy) * inv255
      }
    }
    const outputs = await model.run({ [model.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, INPUT, INPUT]) })
    const logits = outputs['logits'].data as Float32Array
    const predBoxes = outputs['pred_boxes'].data as Float32Array
    const decoded = decodeDfine(logits, predBoxes, threshold, enabled)
    peak = decoded.peak
    suppressed = nms(decoded.candidates, 0.65, 25)
    mapBox = det => {
      const l = (cropX + det.left * cropW) / width
      const r = (cropX + det.right * cropW) / width
      const t = det.top
      const b = det.bottom
      if (r <= l || b <= t) return null
      return { left: l, top: t, right: r, bottom: b, confidence: det.confidence, label: det.label }
    }
  } else {
    const framing = new Framing(width, height, INPUT, INPUT, zoom)
    // YOLOX expects NCHW float32 in BGR order (0-255) with 114 letterbox padding.
    const bBase = 0
    const gBase = PLANE
    const rBase = PLANE * 2
    for (let y = 0; y < INPUT; y++) {
      const sy = framing.sourceY(y)
      const y0 = Math.trunc(sy), y1 = Math.min(height - 1, y0 + 1), fy = sy - y0
      const rowOffset = y * INPUT
      for (let x = 0; x < INPUT; x++) {
        const idx = rowOffset + x
        if (!framing.content(x, y)) {
          input[bBase + idx] = 114
          input[gBase + idx] = 114
          input[rBase + idx] = 114
          continue
        }
        const sx = framing.sourceX(x)
        const x0 = Math.trunc(sx), x1 = Math.min(width - 1, x0 + 1), fx = sx - x0
        const p00 = (y0 * width + x0) * 3, p01 = (y0 * width + x1) * 3, p10 = (y1 * width + x0) * 3, p11 = (y1 * width + x1) * 3
        const r = (pixels[p00] * (1 - fx) + pixels[p01] * fx) * (1 - fy) + (pixels[p10] * (1 - fx) + pixels[p11] * fx) * fy
        const g = (pixels[p00 + 1] * (1 - fx) + pixels[p01 + 1] * fx) * (1 - fy) + (pixels[p10 + 1] * (1 - fx) + pixels[p11 + 1] * fx) * fy
        const b = (pixels[p00 + 2] * (1 - fx) + pixels[p01 + 2] * fx) * (1 - fy) + (pixels[p10 + 2] * (1 - fx) + pixels[p11 + 2] * fx) * fy
        input[bBase + idx] = b
        input[gBase + idx] = g
        input[rBase + idx] = r
      }
    }
    const outputs = await model.run({ [model.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, INPUT, INPUT]) })
    const raw = outputs[model.outputNames[0]].data as Float32Array
    const decoded = decodeYolox(raw, INPUT, threshold, enabled)
    peak = decoded.peak
    suppressed = nms(decoded.candidates, 0.45, 25)
    mapBox = det => {
      const mapped = framing.map(det.left, det.top, det.right, det.bottom, det.confidence)
      return mapped ? { ...mapped, label: det.label } : null
    }
  }

  const accepted: Box[] = []
  let rejected = 0, validation = peak > 0 ? 'Below confidence threshold' : 'No object candidate'
  for (const det of suppressed) {
    const candidate = mapBox(det)
    const reason = candidate === null ? 'Rejected padding or oversized analysis region' : reject(candidate, request.zone)
    if (reason !== null || candidate === null) { rejected++; validation = reason ?? validation; continue }
    accepted.push({
      left: clip(candidate.left) * width,
      top: clip(candidate.top) * height,
      right: clip(candidate.right) * width,
      bottom: clip(candidate.bottom) * height,
      confidence: det.confidence,
      label: det.label
    })
  }
  if (accepted.length) validation = 'Valid shape' + (rejected > 0 ? ` · ${rejected} other box(es) rejected` : '')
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
