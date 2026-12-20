// System hardware detection for smart Auto AI model (D-FINE-M Transformer vs YOLOX-s) and DirectML GPU selection.
import { cpus, totalmem } from 'node:os'
import type { AiHardwareProfile } from '../../shared/types'

export interface GpuDeviceHint {
  active?: boolean
  vendorId?: number
  deviceId?: number
  description?: string
  deviceString?: string
  vendorString?: string
}

export interface HardwareInput {
  cpuModel: string
  cpuThreads: number
  totalRamGb: number
  gpuDevices: GpuDeviceHint[]
  glRenderer?: string
  hasAccurateModel: boolean
}

const VIRTUAL_GPU = /microsoft basic|llvmpipe|swiftshader|virtual|vmware|vbox|citrix|parsec|rdp|remote display|meta|basic render/i
const STRONG_GPU = /nvidia|geforce|rtx|gtx|quadro|radeon|amd|intel.*(arc|iris\s*xe|iris\s*plus)/i
const VIRTUAL_VENDORS = new Set([0x1414, 0x15ad, 0x80ee, 0x1af4, 0x1234])

function cleanRendererName(raw: string): string {
  const angle = /^ANGLE\s*\([^,]+,\s*([^,(]+?)(?:\s+Direct3D|\s+Vulkan|\s+OpenGL|\s*\(|,|\))/i.exec(raw)
  return (angle ? angle[1] : raw).replace(/\s+/g, ' ').trim().slice(0, 80)
}

function vendorLabel(vendorId?: number): string {
  if (vendorId === 0x10de) return 'NVIDIA GPU'
  if (vendorId === 0x1002 || vendorId === 0x1022) return 'AMD Radeon GPU'
  if (vendorId === 0x8086) return 'Intel Graphics'
  return ''
}

export function pickGpu(devices: GpuDeviceHint[], glRenderer = ''): { name: string; capable: boolean } {
  const candidates: { name: string; capable: boolean; priority: number }[] = []

  for (const d of devices) {
    if (d.vendorId && VIRTUAL_VENDORS.has(d.vendorId)) continue
    const rawName = (d.description || d.deviceString || vendorLabel(d.vendorId) || '').trim()
    if (!rawName || VIRTUAL_GPU.test(rawName)) continue
    const isDiscreteVendor = d.vendorId === 0x10de || d.vendorId === 0x1002 || d.vendorId === 0x1022
    const capable = isDiscreteVendor || STRONG_GPU.test(rawName)
    const priority = (isDiscreteVendor ? 4 : capable ? 3 : 1) + (d.active ? 1 : 0)
    candidates.push({ name: rawName.slice(0, 80), capable, priority })
  }

  if (glRenderer && !VIRTUAL_GPU.test(glRenderer)) {
    const cleaned = cleanRendererName(glRenderer)
    if (cleaned && !VIRTUAL_GPU.test(cleaned)) {
      const capable = STRONG_GPU.test(cleaned)
      // Prefer a detailed GL renderer string over generic vendor-only labels like "NVIDIA GPU".
      candidates.push({ name: cleaned, capable, priority: capable ? 6 : 2 })
    }
  }

  candidates.sort((a, b) => b.priority - a.priority)
  const best = candidates[0]
  if (!best) return { name: 'Standard display adapter (CPU mode)', capable: false }
  return { name: best.name, capable: best.capable }
}

/** Pure hardware classifier: selects Accurate (D-FINE-M Transformer) vs Fast (YOLOX-s) and DirectML GPU. */
export function classifyAiHardware(input: HardwareInput): AiHardwareProfile {
  const cpuModel = (input.cpuModel || 'CPU').replace(/\s+/g, ' ').trim().slice(0, 64)
  const cpuThreads = Math.max(1, Math.round(input.cpuThreads || 1))
  const totalRamGb = Math.max(1, Math.round((input.totalRamGb || 4) * 10) / 10)
  const gpu = pickGpu(input.gpuDevices, input.glRenderer)

  let recommendedModel: 'accurate' | 'fast' = 'fast'
  let recommendedGpu = false
  let reason = ''

  if (input.hasAccurateModel && gpu.capable && totalRamGb >= 6) {
    recommendedModel = 'accurate'
    recommendedGpu = true
    reason = `Capable GPU (${gpu.name}) detected — Accurate (D-FINE-M Transformer) with DirectML GPU gives the fewest false alerts and lowest CPU load.`
  } else if (input.hasAccurateModel && cpuThreads >= 8 && totalRamGb >= 8) {
    recommendedModel = 'accurate'
    recommendedGpu = false
    reason = `${cpuThreads}-thread CPU & ${Math.round(totalRamGb)} GB RAM detected — Accurate (D-FINE-M Transformer) runs smoothly with motion-gated AI.`
  } else if (!input.hasAccurateModel) {
    recommendedModel = 'fast'
    recommendedGpu = gpu.capable && totalRamGb >= 6
    reason = 'Accurate model not installed — using Fast (YOLOX-s).'
  } else {
    recommendedModel = 'fast'
    recommendedGpu = false
    reason = `Compact hardware (${cpuThreads} threads, ${Math.round(totalRamGb)} GB RAM) — Fast (YOLOX-s) keeps multi-camera detection responsive and cool.`
  }

  const summary = `${gpu.capable ? gpu.name : cpuModel} · ${cpuThreads} threads · ${Math.round(totalRamGb)} GB RAM`
  return {
    cpuModel,
    cpuThreads,
    totalRamGb: Math.round(totalRamGb),
    gpuName: gpu.name,
    hasCapableGpu: gpu.capable,
    hasAccurateModel: input.hasAccurateModel,
    recommendedModel,
    recommendedGpu,
    summary,
    reason
  }
}

let cachedProfile: AiHardwareProfile | null = null

export async function detectAiHardware(hasAccurateModel: boolean, gpuInfoProvider?: () => Promise<unknown>): Promise<AiHardwareProfile> {
  if (cachedProfile && cachedProfile.hasAccurateModel === hasAccurateModel) return cachedProfile
  const list = cpus()
  const cpuModel = list[0]?.model ?? 'CPU'
  const cpuThreads = list.length || 4
  const totalRamGb = totalmem() / 1073741824
  let gpuDevices: GpuDeviceHint[] = []
  let glRenderer = ''
  if (gpuInfoProvider) {
    try {
      const info = (await gpuInfoProvider()) as { gpuDevice?: GpuDeviceHint[]; auxAttributes?: { glRenderer?: string } } | null
      if (Array.isArray(info?.gpuDevice)) gpuDevices = info.gpuDevice
      if (typeof info?.auxAttributes?.glRenderer === 'string') glRenderer = info.auxAttributes.glRenderer
    } catch { /* fall back to CPU-only classification */ }
  }
  cachedProfile = classifyAiHardware({ cpuModel, cpuThreads, totalRamGb, gpuDevices, glRenderer, hasAccurateModel })
  return cachedProfile
}
