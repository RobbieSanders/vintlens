import type { DetectionBox } from '../../../shared/types'
import { zoneShapes, type CameraZone, type ZonePolygon } from '../../../shared/zones'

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

function tracePoly(ctx: CanvasRenderingContext2D, poly: ZonePolygon, W: number, H: number): void {
  if (poly.length < 3) return
  ctx.moveTo(poly[0].x * W, poly[0].y * H)
  for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x * W, poly[i].y * H)
  ctx.closePath()
}

let dimMaskCanvas: HTMLCanvasElement | null = null

function getDimMaskCanvas(W: number, H: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  if (!dimMaskCanvas) dimMaskCanvas = document.createElement('canvas')
  if (dimMaskCanvas.width !== W) dimMaskCanvas.width = W
  if (dimMaskCanvas.height !== H) dimMaskCanvas.height = H
  return dimMaskCanvas
}

/** Draws active (green) or masked (red) user-defined detection zones onto a camera canvas. */
export function drawZone(ctx: CanvasRenderingContext2D, zone: CameraZone): void {
  const shapes = zoneShapes(zone)
  if (zone.mode === 'full' || !shapes.length) return
  const W = ctx.canvas.width, H = ctx.canvas.height
  ctx.save()
  if (zone.mode === 'include') {
    // Dim everything outside the union of active polygons using an offscreen mask so overlapping
    // include zones stay undimmed (matching ZoneEditor's SVG <mask>).
    const mask = getDimMaskCanvas(W, H)
    const mctx = mask?.getContext('2d')
    if (mask && mctx) {
      mctx.globalCompositeOperation = 'copy'
      mctx.fillStyle = 'rgba(0, 0, 0, 0.45)'
      mctx.fillRect(0, 0, W, H)
      mctx.globalCompositeOperation = 'destination-out'
      mctx.fillStyle = '#000'
      for (const poly of shapes) {
        mctx.beginPath()
        tracePoly(mctx, poly, W, H)
        mctx.fill()
      }
      ctx.drawImage(mask, 0, 0)
    } else {
      ctx.beginPath()
      ctx.rect(0, 0, W, H)
      for (const poly of shapes) tracePoly(ctx, poly, W, H)
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)'
      ctx.fill('evenodd')
    }
    ctx.strokeStyle = '#6ee787'
    ctx.fillStyle = 'rgba(110, 231, 135, 0.14)'
    ctx.lineWidth = Math.max(2, W / 240)
    for (const poly of shapes) {
      ctx.beginPath()
      tracePoly(ctx, poly, W, H)
      ctx.fill()
      ctx.stroke()
    }
  } else {
    ctx.fillStyle = 'rgba(255, 92, 92, 0.28)'
    ctx.strokeStyle = '#ff7b7b'
    ctx.lineWidth = Math.max(2, W / 240)
    ctx.setLineDash([8, 5])
    for (const poly of shapes) {
      ctx.beginPath()
      tracePoly(ctx, poly, W, H)
      ctx.fill()
      ctx.stroke()
    }
  }
  ctx.restore()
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
