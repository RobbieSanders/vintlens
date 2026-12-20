// Downloads the offline AI object-detection models at install time:
// - Megvii YOLOX-s (Fast · Apache-2.0, COCO 80-class, 640x640, 40.5 mAP, ~34 MiB)
// - Megvii YOLOX-m (Accurate · Apache-2.0, COCO 80-class, 640x640, 46.9 mAP, ~97 MiB)
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const modelsDir = join(root, 'resources', 'models')
const legacy = join(modelsDir, 'ssd_mobilenet_v1_12.onnx')

const MODELS = [
  {
    name: 'YOLOX-s (Fast)',
    file: join(modelsDir, 'yolox_s.onnx'),
    url: 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx',
    minBytes: 20_000_000,
    maxBytes: 60_000_000,
    shaEnv: 'VINTLENS_MODEL_SHA256',
    required: true
  },
  {
    name: 'YOLOX-m (Accurate)',
    file: join(modelsDir, 'yolox_m.onnx'),
    url: 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_m.onnx',
    minBytes: 70_000_000,
    maxBytes: 140_000_000,
    shaEnv: 'VINTLENS_MODEL_M_SHA256',
    required: false
  }
]

function valid(bytes, spec) {
  if (bytes.length < spec.minBytes || bytes.length > spec.maxBytes) return 'Unexpected AI model size'
  // ONNX ModelProto starts with field 1 (ir_version, varint) => tag byte 0x08.
  if (bytes[0] !== 0x08) return 'Invalid ONNX model header'
  const expectedSha = process.env[spec.shaEnv] || ''
  if (expectedSha && createHash('sha256').update(bytes).digest('hex') !== expectedSha) return 'AI model checksum mismatch'
  return null
}

// Clean up legacy SSD MobileNet v1 model so packaged installers only bundle YOLOX.
if (existsSync(legacy)) rmSync(legacy, { force: true })
mkdirSync(modelsDir, { recursive: true })

for (const spec of MODELS) {
  if (existsSync(spec.file) && !valid(readFileSync(spec.file), spec)) {
    console.log(`[vintlens] ${spec.name} AI model already present`)
    continue
  }
  try {
    const response = await fetch(spec.url, { signal: AbortSignal.timeout(240_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    const problem = valid(bytes, spec)
    if (problem) throw new Error(problem)
    const temp = spec.file + '.tmp'
    writeFileSync(temp, bytes)
    renameSync(temp, spec.file)
    console.log(`[vintlens] ${spec.name} downloaded (${(bytes.length / 1048576).toFixed(1)} MiB, sha256 ${createHash('sha256').update(bytes).digest('hex')})`)
  } catch (error) {
    rmSync(spec.file + '.tmp', { force: true })
    console.warn(`[vintlens] ${spec.name} unavailable (${error.message}).`)
  }
}
