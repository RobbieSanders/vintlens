// Isolated AI process (port of PersonAiService): CPU-only ONNX Runtime, one thread.
// Receives 320x180 RGB frames and returns validated person boxes in frame pixels.
import * as ort from 'onnxruntime-node'
import { Framing, enhance, reject, type Box } from './logic'

const INPUT = 300
const PERSON_CLASS = 1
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
}

let session: ort.InferenceSession | null = null
let modelPath = ''
const input = new Uint8Array(INPUT * INPUT * 3)
const clip = (x: number): number => Math.max(0, Math.min(1, x))

async function initialize(): Promise<ort.InferenceSession> {
  if (session) return session
  if (!modelPath) throw new Error('Model path unavailable')
  const candidate = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1, graphOptimizationLevel: 'all'
  })
  const meta = candidate.inputMetadata[0] as { type?: string } | undefined
  if (candidate.inputNames.length !== 1 || (meta?.type && meta.type !== 'uint8')) throw new Error('Unsupported model input')
  for (const name of ['detection_boxes', 'detection_classes', 'detection_scores', 'num_detections']) {
    if (!candidate.outputNames.includes(name)) throw new Error('Unexpected AI outputs')
  }
  session = candidate
  return candidate
}

async function infer(request: Request): Promise<unknown> {
  const { width, height, threshold } = request
  if (width !== 320 || height !== 180 || !request.pixels || request.pixels.length !== width * height * 3 || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error('Invalid AI frame')
  }
  const model = await initialize()
  const started = performance.now()
  const enhanced = enhance(request.pixels, width, height, request.night)
  const pixels = enhanced.pixels
  const framing = new Framing(width, height, INPUT, INPUT, request.framing === 'Center zoom')
  let o = 0
  for (let y = 0; y < INPUT; y++) {
    const sy = framing.sourceY(y)
    for (let x = 0; x < INPUT; x++) {
      if (!framing.content(x, y)) { input[o++] = 114; input[o++] = 114; input[o++] = 114; continue }
      const sx = framing.sourceX(x)
      const x0 = Math.trunc(sx), x1 = Math.min(width - 1, x0 + 1), y0 = Math.trunc(sy), y1 = Math.min(height - 1, y0 + 1)
      const fx = sx - x0, fy = sy - y0
      const p00 = (y0 * width + x0) * 3, p01 = (y0 * width + x1) * 3, p10 = (y1 * width + x0) * 3, p11 = (y1 * width + x1) * 3
      for (let c = 0; c < 3; c++) {
        const top = pixels[p00 + c] * (1 - fx) + pixels[p01 + c] * fx
        const bottom = pixels[p10 + c] * (1 - fx) + pixels[p11 + c] * fx
        input[o++] = Math.round(top * (1 - fy) + bottom * fy)
      }
    }
  }
  const outputs = await model.run({ [model.inputNames[0]]: new ort.Tensor('uint8', input, [1, INPUT, INPUT, 3]) })
  const boxes = outputs.detection_boxes.data as Float32Array
  const classes = outputs.detection_classes.data as Float32Array
  const scores = outputs.detection_scores.data as Float32Array
  const count = Math.min(scores.length, Math.max(0, Math.trunc((outputs.num_detections.data as Float32Array)[0])))
  const accepted: Box[] = []
  let peak = 0, rejected = 0, validation = 'No person candidate'
  for (let i = 0; i < count; i++) {
    const score = scores[i], label = classes[i]
    if (!Number.isFinite(score) || !Number.isFinite(label) || Math.round(label) !== PERSON_CLASS) continue
    const pct = Math.max(0, Math.min(100, Math.round(score * 100)))
    peak = Math.max(peak, pct)
    if (score < threshold) { if (!accepted.length && rejected === 0) validation = 'Below confidence threshold'; continue }
    // Model boxes are [ymin, xmin, ymax, xmax] normalized to the square input.
    const candidate = framing.map(boxes[i * 4 + 1], boxes[i * 4], boxes[i * 4 + 3], boxes[i * 4 + 2], pct)
    const reason = candidate === null ? 'Rejected padding or oversized analysis region' : reject(candidate, request.zone)
    if (reason !== null || candidate === null) { rejected++; validation = reason ?? validation; continue }
    accepted.push({ left: clip(candidate.left) * width, top: clip(candidate.top) * height, right: clip(candidate.right) * width, bottom: clip(candidate.bottom) * height, confidence: pct })
  }
  if (accepted.length) validation = 'Valid shape' + (rejected > 0 ? ` · ${rejected} other box(es) rejected` : '')
  return {
    boxes: accepted, peak, rejected, validation, elapsed: Math.round(performance.now() - started),
    nightState: enhanced.applied ? 'Night enhancement on' : request.night ? 'Standard color input' : 'Night enhancement off'
  }
}

port.on('message', ({ data }) => {
  if (data.modelPath) modelPath = data.modelPath
  infer(data).then(result => port.postMessage({ id: data.id, result }), error => {
    session = null
    port.postMessage({ id: data.id, error: 'Interpreter: ' + (error instanceof Error ? error.message : 'Error').slice(0, 120) })
  })
})
