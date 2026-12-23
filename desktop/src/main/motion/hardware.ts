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

  if (input.hasAccurateModel && cpuThreads >= 8 && totalRamGb >= 8) {
    recommendedModel = 'accurate'
    recommendedGpu = gpu.capable && totalRamGb >= 6
    reason = gpu.capable
      ? `Your computer can run the most accurate D-FINE-M detector smoothly on its ${cpuThreads}-thread processor (with ${gpu.name} available for ultra-fast YOLOX mode).`
      : 'Your computer is powerful enough to run the most accurate detection on its own, no graphics card needed.'
  } else if (gpu.capable && totalRamGb >= 6) {
    recommendedModel = 'fast'
    recommendedGpu = true
    reason = `Using your ${gpu.name} graphics card with the fast YOLOX detector for instant ~5 ms alerts without slowing down your processor.`
  } else if (!input.hasAccurateModel) {
    recommendedModel = 'fast'
    recommendedGpu = false
    reason = 'The high-accuracy detector isn’t installed, so ArgusView is using the lighter one. Reinstalling ArgusView restores it.'
  } else {
    recommendedModel = 'fast'
    recommendedGpu = false
    reason = 'To keep your computer cool and responsive, ArgusView is using the lighter detector, which still works great for most homes.'
  }

  const summary = `${gpu.capable ? gpu.name : cpuModel} · ${Math.round(totalRamGb)} GB memory`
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
  let gpuInfoResolved = !gpuInfoProvider
  if (gpuInfoProvider) {
    try {
      const info = (await gpuInfoProvider()) as { gpuDevice?: GpuDeviceHint[]; auxAttributes?: { glRenderer?: string } } | null
      if (Array.isArray(info?.gpuDevice)) gpuDevices = info.gpuDevice
      if (typeof info?.auxAttributes?.glRenderer === 'string') glRenderer = info.auxAttributes.glRenderer
      if (gpuDevices.length > 0 || glRenderer.length > 0) gpuInfoResolved = true
    } catch { /* fall back to CPU-only classification without caching permanently */ }
  }
  const profile = classifyAiHardware({ cpuModel, cpuThreads, totalRamGb, gpuDevices, glRenderer, hasAccurateModel })
  // Only cache once GPU info actually succeeded (don't lock in hasCapableGpu: false if early startup getGPUInfo failed/was empty).
  if (gpuInfoResolved) cachedProfile = profile
  return profile
}
