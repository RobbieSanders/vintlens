import type { DetectionBox } from '../../../shared/types'

const COLORS: Record<string, string> = {
  person: '#77ccff',
  vehicle: '#ffd166',
  animal: '#7ce38b'
}

const LABELS: Record<string, string> = {
  person: 'Person',
  vehicle: 'Vehicle',
  animal: 'Animal'
}

/** Draws color-coded detection boxes and confidence labels. */
export function drawBoxes(ctx: CanvasRenderingContext2D, boxes: DetectionBox[]): void {
  const scale = Math.max(1, ctx.canvas.width / 320)
  ctx.lineWidth = Math.round(2 * scale)
  const fontSize = Math.round(11 * scale)
  const padY = Math.round(14 * scale)
  ctx.font = `600 ${fontSize}px Segoe UI, sans-serif`
  for (const b of boxes) {
    const x = Math.max(0, b.left), y = Math.max(0, b.top), w = Math.min(ctx.canvas.width, b.right) - x, h = Math.min(ctx.canvas.height, b.bottom) - y
    if (w <= 0 || h <= 0) continue
    const key = b.label ?? 'person'
    const color = COLORS[key] ?? '#77ccff'
    ctx.strokeStyle = color
    ctx.strokeRect(x, y, w, h)
    const label = `${LABELS[key] ?? 'Person'} ${b.confidence}%`, tw = ctx.measureText(label).width + Math.round(6 * scale)
    const lx = Math.min(Math.max(0, x), Math.max(0, ctx.canvas.width - tw)), ly = Math.max(padY, y)
    ctx.fillStyle = color; ctx.fillRect(lx, ly - padY, tw, padY)
    ctx.fillStyle = '#0a121b'; ctx.fillText(label, lx + Math.round(3 * scale), ly - Math.round(3 * scale))
  }
}
