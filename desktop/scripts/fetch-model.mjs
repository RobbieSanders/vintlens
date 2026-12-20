// Downloads the offline AI object-detection model at install time:
// Megvii YOLOX-s (Apache-2.0, COCO 80-class, 640x640, 40.5 mAP).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const target = join(root, 'resources', 'models', 'yolox_s.onnx')
const legacy = join(root, 'resources', 'models', 'ssd_mobilenet_v1_12.onnx')
const sources = [
  'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx'
]
const EXPECTED_SHA256 = process.env.VINTLENS_MODEL_SHA256 || ''

function valid(bytes) {
  if (bytes.length < 20_000_000 || bytes.length > 60_000_000) return 'Unexpected AI model size'
  // ONNX ModelProto starts with field 1 (ir_version, varint) => tag byte 0x08.
  if (bytes[0] !== 0x08) return 'Invalid ONNX model header'
  if (EXPECTED_SHA256 && createHash('sha256').update(bytes).digest('hex') !== EXPECTED_SHA256) return 'AI model checksum mismatch'
  return null
}

// Clean up legacy SSD MobileNet v1 model so packaged installers only bundle YOLOX-s.
if (existsSync(legacy)) rmSync(legacy, { force: true })

if (existsSync(target) && !valid(readFileSync(target))) {
  console.log('[vintlens] YOLOX-s AI model already present')
  process.exit(0)
}
mkdirSync(dirname(target), { recursive: true })
let lastError = 'No source attempted'
for (const url of sources) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    const problem = valid(bytes)
    if (problem) throw new Error(problem)
    const temp = target + '.tmp'
    writeFileSync(temp, bytes)
    renameSync(temp, target)
    console.log(`[vintlens] YOLOX-s AI model downloaded (${(bytes.length / 1048576).toFixed(1)} MiB, sha256 ${createHash('sha256').update(bytes).digest('hex')})`)
    process.exit(0)
  } catch (error) {
    lastError = `${url}: ${error.message}`
    rmSync(target + '.tmp', { force: true })
  }
}
// AI detection is optional; basic motion still works without the model.
console.warn(`[vintlens] AI model unavailable (${lastError}). AI detection will fall back to basic motion.`)
