// Pure digital zoom and pan clamping helpers shared by renderer views and unit tests.

export const MIN_ZOOM = 1
export const MAX_ZOOM = 4

export interface Pan { x: number; y: number }

export function clampZoom(value: number): number {
  if (!Number.isFinite(value) || value < 1.04) return MIN_ZOOM
  return Math.min(MAX_ZOOM, Math.round(value * 100) / 100)
}

export function clampPan(pan: Pan, zoom: number, width: number, height: number): Pan {
  if (!Number.isFinite(zoom) || !Number.isFinite(width) || !Number.isFinite(height) || zoom <= MIN_ZOOM || width <= 0 || height <= 0) return { x: 0, y: 0 }
  const maxX = ((zoom - 1) * width) / 2
  const maxY = ((zoom - 1) * height) / 2
  const x = Number.isFinite(pan.x) ? pan.x : 0
  const y = Number.isFinite(pan.y) ? pan.y : 0
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y))
  }
}
