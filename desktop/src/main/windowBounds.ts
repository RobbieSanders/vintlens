// Pure window-placement helpers (main window memory, cascaded pop-outs, multi-monitor alert popups).

export interface WorkArea {
  x: number
  y: number
  width: number
  height: number
}

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}

const overlap = (a: WorkArea, b: WorkArea): { width: number; height: number } => ({
  width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
  height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
})

const contains = (area: WorkArea, point: { x: number; y: number }): boolean =>
  point.x >= area.x && point.x < area.x + area.width && point.y >= area.y && point.y < area.y + area.height

/**
 * Restores saved main-window bounds if they are still visible on a connected display.
 * Unplugged monitors or off-screen positions fall back to centered sizing on the primary display.
 */
export function loadWindowBounds(
  raw: string,
  displays: WorkArea[],
  fallback = { width: 1280, height: 800 },
  min = { width: 960, height: 600 }
): WindowBounds {
  let parsed: Partial<WindowBounds> | null = null
  if (raw) {
    try {
      const value = JSON.parse(raw)
      if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Partial<WindowBounds>
    } catch { /* ignore corrupt saved bounds */ }
  }
  const maximized = parsed?.maximized === true
  const rawW = typeof parsed?.width === 'number' && Number.isFinite(parsed.width) ? Math.round(parsed.width) : fallback.width
  const rawH = typeof parsed?.height === 'number' && Number.isFinite(parsed.height) ? Math.round(parsed.height) : fallback.height
  let width = Math.max(min.width, rawW)
  let height = Math.max(min.height, rawH)

  const hasPos = typeof parsed?.x === 'number' && Number.isFinite(parsed.x) && typeof parsed?.y === 'number' && Number.isFinite(parsed.y)
  if (!hasPos || !displays.length) {
    if (displays[0]) {
      width = Math.min(width, Math.max(min.width, displays[0].width))
      height = Math.min(height, Math.max(min.height, displays[0].height))
    }
    return { width, height, maximized }
  }

  const saved: WorkArea = { x: Math.round(parsed!.x!), y: Math.round(parsed!.y!), width, height }
  let best: WorkArea | null = null
  let bestArea = 0
  for (const area of displays) {
    const o = overlap(saved, area)
    const visible = o.width * o.height
    if (o.width >= 160 && o.height >= 100 && visible > bestArea) { best = area; bestArea = visible }
  }
  if (!best) {
    width = Math.min(width, Math.max(min.width, displays[0].width))
    height = Math.min(height, Math.max(min.height, displays[0].height))
    return { width, height, maximized }
  }

  width = Math.min(width, Math.max(min.width, best.width))
  height = Math.min(height, Math.max(min.height, best.height))
  const maxX = Math.max(best.x, best.x + best.width - width)
  const maxY = Math.max(best.y, best.y + best.height - height)
  const x = Math.max(best.x, Math.min(maxX, saved.x))
  const y = Math.max(best.y, Math.min(maxY, saved.y))
  return { x, y, width, height, maximized }
}

/**
 * Picks a cascaded top-right position for a new pop-out camera window so multiple pop-outs
 * do not stack directly on top of each other.
 */
export function nextPopoutBounds(
  existing: Pick<WorkArea, 'x' | 'y'>[],
  area: WorkArea,
  size = { width: 520, height: 340 }
): WorkArea {
  const margin = 24
  const step = 36
  const width = Math.min(size.width, Math.max(320, area.width - margin * 2))
  const height = Math.min(size.height, Math.max(220, area.height - margin * 2))
  const baseX = Math.max(area.x + margin, area.x + area.width - width - margin)
  const baseY = area.y + margin
  const maxX = area.x + area.width - width
  const maxY = area.y + area.height - height

  for (let slot = 0; slot < 8; slot++) {
    const x = Math.max(area.x, Math.min(maxX, baseX - slot * step))
    const y = Math.max(area.y, Math.min(maxY, baseY + slot * step))
    if (!existing.some(b => Math.abs(b.x - x) < 20 && Math.abs(b.y - y) < 20)) {
      return { x, y, width, height }
    }
  }
  return { x: baseX, y: baseY, width, height }
}

/**
 * Selects which monitor's work area hosts an alert popup.
 * Falls back to `primary` whenever the requested display is unavailable.
 */
export function choosePopupDisplay(
  displays: WorkArea[],
  primary: WorkArea,
  cursor: { x: number; y: number },
  preference: string
): WorkArea {
  if (preference === 'Display with cursor') {
    return displays.find(area => contains(area, cursor)) ?? primary
  }
  if (preference === 'Secondary display') {
    return displays.find(area => area.x !== primary.x || area.y !== primary.y || area.width !== primary.width || area.height !== primary.height) ?? primary
  }
  return primary
}
