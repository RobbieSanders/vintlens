// Port of PersonDetector: talks to the isolated AI utility process.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, utilityProcess, type UtilityProcess } from 'electron'
import { Mutex } from '../core/mutex'
import type { Box } from './logic'
import type { DetectionLabel } from './yolox'

export interface DetectionResult {
  boxes: Box[]
  confidence: number
  elapsedMs: number
  rejected: number
  validation: string
  nightState: string
  provider?: 'cpu' | 'dml'
  model?: 'fast' | 'accurate'
}

export type AiModelTier = 'fast' | 'accurate'

export function modelPath(tier: AiModelTier = 'fast', preferQuantized = false): string {
  const base = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
  if (tier === 'accurate') {
    const int8 = join(base, 'models', 'dfine_m_int8.onnx')
    if (preferQuantized && existsSync(int8)) return int8
    return join(base, 'models', 'dfine_m.onnx')
  }
  return join(base, 'models', 'yolox_s.onnx')
}

let cachedAccurate: boolean | null = null
let cachedFast: boolean | null = null

export function hasAccurateModel(): boolean {
  if (cachedAccurate === null) cachedAccurate = existsSync(modelPath('accurate'))
  return cachedAccurate
}

export function hasFastModel(): boolean {
  if (cachedFast === null) cachedFast = existsSync(modelPath('fast'))
  return cachedFast
}

export class PersonDetector {
  private child: UtilityProcess | null
  private dead = false
  private closed = false
  private nextId = 1
  private sentModelPath = ''
  private stderrTail = ''
  private slowAccurateCount = 0
  private accurateSlowFallback = false
  private readonly mutex = new Mutex()
  private pending = new Map<number, { resolve: (r: DetectionResult) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

  constructor() {
    if (!hasFastModel() && !hasAccurateModel()) throw new Error('AI model not installed')
    this.child = utilityProcess.fork(join(__dirname, 'aiWorker.js'), [], { serviceName: 'ArgusView AI', stdio: 'pipe' })
    // Drain stdout so native DirectML / ONNX Runtime logs never fill the pipe buffer and deadlock the worker.
    this.child.stdout?.on('data', () => {})
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-800)
    })
    this.child.on('message', (message: { id: number; result?: { boxes: Box[]; peak: number; rejected: number; validation: string; elapsed: number; nightState: string; provider?: 'cpu' | 'dml'; model?: AiModelTier }; error?: string }) => {
      const waiter = this.pending.get(message.id)
      if (!waiter) return
      this.pending.delete(message.id)
      clearTimeout(waiter.timer)
      if (message.error || !message.result) { waiter.reject(new Error(message.error ?? 'Invalid AI response')); return }
      const r = message.result
      if (!Array.isArray(r.boxes) || r.boxes.length > 100) { waiter.reject(new Error('Invalid AI response')); return }
      waiter.resolve({ boxes: r.boxes, confidence: r.peak, elapsedMs: r.elapsed, rejected: r.rejected, validation: r.validation, nightState: r.nightState, provider: r.provider, model: r.model })
    })
    this.child.on('exit', () => {
      const detail = this.stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? ''
      this.failed(detail ? `AI process crashed: ${detail.slice(0, 140)}` : 'AI process crashed or disconnected')
    })
  }

  private failed(reason: string): void {
    this.dead = true
    this.child = null
    for (const [, waiter] of this.pending) { clearTimeout(waiter.timer); waiter.reject(new Error(reason)) }
    this.pending.clear()
  }

  isAlive(): boolean { return !this.dead && !this.closed && !!this.child }

  /** Shared slow-accurate step-down across all cameras so cameras never thrash model reloads. */
  isAccurateSlowFallback(): boolean { return this.accurateSlowFallback }
  recordAccurateTiming(elapsedMs: number): void {
    if (elapsedMs > 1100) {
      this.slowAccurateCount++
      if (this.slowAccurateCount >= 3) this.accurateSlowFallback = true
    } else {
      this.slowAccurateCount = 0
    }
  }
  resetSlowFallback(): void { this.slowAccurateCount = 0; this.accurateSlowFallback = false }

  detect(
    pixels: Uint8Array,
    width: number,
    height: number,
    threshold: number,
    night: boolean,
    zone: string,
    framing: string,
    classes: DetectionLabel[] = ['person'],
    gpu = false,
    tier: AiModelTier = 'fast',
    roi: { left: number; top: number; right: number; bottom: number } | null = null
  ): Promise<DetectionResult> {
    return this.mutex.run(() => {
      if (this.dead || this.closed || !this.child) return Promise.reject(new Error('AI process disconnected'))
      const effectiveTier: AiModelTier = tier === 'accurate' && hasAccurateModel()
        ? 'accurate'
        : hasFastModel() ? 'fast' : 'accurate'
      const target = modelPath(effectiveTier, !gpu)
      const id = this.nextId++
      const child = this.child
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id)
          // Kill hung worker so subsequent cameras don't pile up frames on an unresponsive DirectML/ONNX thread.
          this.failed('AI inference timed out')
          try { child.kill() } catch { /* already gone */ }
          reject(new Error('AI inference timed out'))
        }, 20000)
        this.pending.set(id, { resolve, reject, timer })
        child.postMessage({ id, modelPath: this.sentModelPath === target ? undefined : target, pixels, width, height, threshold, night, zone, framing, classes, gpu, roi })
        this.sentModelPath = target
      })
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    const child = this.child
    this.failed('AI process closed')
    child?.kill()
  }
}
