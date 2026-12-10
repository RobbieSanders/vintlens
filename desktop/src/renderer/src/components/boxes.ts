import type { DetectionBox } from '../../../shared/types'

/** Draws person boxes and confidence labels (PersonDetector.Result.annotate equivalent). */
export function drawBoxes(ctx: CanvasRenderingContext2D, boxes: DetectionBox[]): void {
  ctx.lineWidth = 2
  ctx.font = '12px Segoe UI, sans-serif'
  for (const b of boxes) {
    const x = Math.max(0, b.left), y = Math.max(0, b.top), w = Math.min(ctx.canvas.width, b.right) - x, h = Math.min(ctx.canvas.height, b.bottom) - y
    if (w <= 0 || h <= 0) continue
    ctx.strokeStyle = '#77ccff'
    ctx.strokeRect(x, y, w, h)
    const label = `Person ${b.confidence}%`, tw = ctx.measureText(label).width + 4
    const lx = Math.min(Math.max(0, x), Math.max(0, ctx.canvas.width - tw)), ly = Math.max(14, y)
    ctx.fillStyle = '#77ccff'; ctx.fillRect(lx, ly - 14, tw, 14)
    ctx.fillStyle = '#000'; ctx.fillText(label, lx + 2, ly - 3)
  }
}
