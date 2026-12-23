// Interactive detection zone editor (Active zone / Masked zone) on a real camera frame.
// Draw a box, then reshape it into any polygon: drag corners, pull "+" edge handles to add bends,
// double-click a corner to remove it, or drag the fill to move the whole shape.
import { Fragment, useCallback, useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { api, message } from '../../api'
import { Button, Dialog, Hint, Spinner } from '../../components/ui'
import { getStill } from '../../media/LiveVideo'
import {
  MAX_POLYGON_POINTS, MAX_ZONE_SHAPES, normalizePolygon, normalizeRect, parseZone, rectToPolygon, serializeZone, zoneShapes,
  type CameraZone, type ZonePoint, type ZonePolygon
} from '../../../../shared/zones'
import { clampPan, clampZoom, MAX_ZOOM, MIN_ZOOM, type Pan } from '../../../../shared/zoom'

interface Props {
  cameraKey: string
  cameraName: string
  initialRaw: string
  onSave(serialized: string): void
  onClose(): void
}

type Mode = CameraZone['mode']
interface Snapshot { mode: Mode; shapes: ZonePolygon[] }

type DragState =
  | { kind: 'draw'; startX: number; startY: number }
  | {
    kind: 'vertex' | 'move'
    index: number
    vertex: number
    startX: number
    startY: number
    origin: ZonePolygon
    /** Shapes before this gesture, so a degenerate result can be rolled back. */
    before: ZonePolygon[]
    /** Whether an Undo snapshot has already been pushed for this gesture. */
    pushed: boolean
  }

interface PanDrag { pointerId: number; clientX: number; clientY: number; origin: Pan }
interface View { zoom: number; pan: Pan }

const clip = (x: number): number => Math.max(0, Math.min(1, x))
const ZOOM_STEP = 1.25
/** SVG user space matches the 16:9 stage. */
const VB_W = 1000
const VB_H = 562.5
/** Minimum on-screen edge length (px) before an edge gets a "+" bend handle. */
const MIDPOINT_MIN_EDGE_PX = 34
/** On-screen distance (px) the delete button sits inward from its anchor corner. */
const DEL_OFFSET_PX = 24
const isTyping = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
const isInteractive = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && t.closest('button, a, [role="button"], [role="radio"], [role="checkbox"], summary') !== null

const clonePoly = (poly: ZonePolygon): ZonePolygon => poly.map(p => ({ x: p.x, y: p.y }))
const cloneShapes = (shapes: ZonePolygon[]): ZonePolygon[] => shapes.map(clonePoly)
const svgPoints = (poly: ZonePolygon): string => poly.map(p => `${p.x * VB_W},${p.y * VB_H}`).join(' ')

export function ZoneEditor(props: Props): React.JSX.Element {
  const [initial] = useState(() => {
    const parsed = parseZone(props.initialRaw)
    return { mode: parsed.mode, shapes: zoneShapes(parsed) }
  })
  const [mode, setModeState] = useState<Mode>(initial.mode)
  const [shapes, setShapesState] = useState<ZonePolygon[]>(initial.shapes)
  const [history, setHistory] = useState<Snapshot[]>([])
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [frame, setFrame] = useState<{ width: number; height: number; pixels: Uint8Array } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraftState] = useState<ZonePolygon | null>(null)
  const [activeVertex, setActiveVertex] = useState<{ index: number; vertex: number } | null>(null)
  const modeRef = useRef<Mode>(initial.mode)
  const shapesRef = useRef<ZonePolygon[]>(initial.shapes)
  const draftRef = useRef<ZonePolygon | null>(null)
  const spaceHeldRef = useRef(false)
  const setModeLive = (next: Mode): void => { modeRef.current = next; setModeState(next) }
  const setShapes = (next: ZonePolygon[] | ((prev: ZonePolygon[]) => ZonePolygon[])): void => {
    const resolved = typeof next === 'function' ? next(shapesRef.current) : next
    shapesRef.current = resolved
    setShapesState(resolved)
  }
  const setDraft = (next: ZonePolygon | null): void => {
    draftRef.current = next
    setDraftState(next)
  }
  const bgCanvas = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const panDragRef = useRef<PanDrag | null>(null)
  const [view, setViewState] = useState<View>({ zoom: MIN_ZOOM, pan: { x: 0, y: 0 } })
  const viewRef = useRef(view)
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 })
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [panning, setPanning] = useState(false)
  const maskId = `zone-mask-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const { zoom, pan } = view
  const zoomed = zoom > MIN_ZOOM
  const drawable = mode !== 'full'

  const setView = useCallback((next: View): void => {
    const r = stageRef.current?.getBoundingClientRect()
    const z = clampZoom(next.zoom)
    const clean = { zoom: z, pan: r ? clampPan(next.pan, z, r.width, r.height) : { x: 0, y: 0 } }
    viewRef.current = clean
    setViewState(clean)
  }, [])

  /** Zoom to `target`, keeping the picture point under (clientX, clientY) fixed — or the stage centre when omitted. */
  const zoomTo = useCallback((target: number, clientX?: number, clientY?: number): void => {
    const r = stageRef.current?.getBoundingClientRect()
    if (!r) return
    const cur = viewRef.current
    const nz = clampZoom(target)
    const cx = clientX === undefined ? 0 : clientX - (r.left + r.width / 2)
    const cy = clientY === undefined ? 0 : clientY - (r.top + r.height / 2)
    const qx = (cx - cur.pan.x) / cur.zoom, qy = (cy - cur.pan.y) / cur.zoom
    setView({ zoom: nz, pan: { x: cx - nz * qx, y: cy - nz * qy } })
  }, [setView])
  const zoomIn = useCallback(() => zoomTo(viewRef.current.zoom * ZOOM_STEP), [zoomTo])
  const zoomOut = useCallback(() => zoomTo(viewRef.current.zoom / ZOOM_STEP), [zoomTo])
  const resetZoom = useCallback(() => setView({ zoom: MIN_ZOOM, pan: { x: 0, y: 0 } }), [setView])

  // Non-passive wheel listener so zooming the picture never scrolls the dialog.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (ev: WheelEvent): void => {
      ev.preventDefault()
      const factor = Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.05 : 0.0018))
      zoomTo(viewRef.current.zoom * factor, ev.clientX, ev.clientY)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [zoomTo])

  // Keep pan within bounds if the dialog/stage resizes, and track stage size for handle density.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = (): void => {
      const r = stage.getBoundingClientRect()
      setStageSize(s => (s.w === r.width && s.h === r.height ? s : { w: r.width, h: r.height }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { setView(viewRef.current); measure() })
    ro.observe(stage)
    return () => ro.disconnect()
  }, [setView])

  const pushHistory = useCallback((snapshot: Snapshot): void => {
    setHistory(h => [...h.slice(-24), { mode: snapshot.mode, shapes: cloneShapes(snapshot.shapes) }])
  }, [])
  const undo = (): void => {
    const prev = history[history.length - 1]
    if (!prev) return
    setHistory(history.slice(0, -1))
    setModeLive(prev.mode)
    setShapes(prev.shapes)
    setSelectedIndex(i => (i !== null && i < prev.shapes.length ? i : null))
  }

  const removeShape = (index: number): void => {
    const cur = shapesRef.current
    pushHistory({ mode: modeRef.current, shapes: cur })
    setShapes(cur.filter((_, j) => j !== index))
    setSelectedIndex(null)
  }
  const removeSelectedRef = useRef<() => void>(() => undefined)
  removeSelectedRef.current = () => {
    if (selectedIndex !== null && modeRef.current !== 'full' && shapesRef.current[selectedIndex] && !dragRef.current) removeShape(selectedIndex)
  }

  // Keyboard: + / = zoom in, - zoom out, 0 reset, hold Space to pan, Delete removes the selected area.
  useEffect(() => {
    const down = (ev: KeyboardEvent): void => {
      if (ev.ctrlKey || ev.metaKey || ev.altKey || isTyping(ev.target)) return
      if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); zoomIn() }
      else if (ev.key === '-' || ev.key === '_') { ev.preventDefault(); zoomOut() }
      else if (ev.key === '0') { ev.preventDefault(); resetZoom() }
      else if (ev.key === ' ' && viewRef.current.zoom > MIN_ZOOM && !isInteractive(ev.target)) {
        ev.preventDefault()
        spaceHeldRef.current = true
        setSpaceHeld(true)
      }
      else if (ev.key === 'Delete' || ev.key === 'Backspace') { removeSelectedRef.current() }
    }
    const up = (ev: KeyboardEvent): void => {
      if (ev.key !== ' ') return
      if (spaceHeldRef.current) {
        ev.preventDefault()
        spaceHeldRef.current = false
        setSpaceHeld(false)
      }
    }
    const blur = (): void => { spaceHeldRef.current = false; setSpaceHeld(false) }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur) }
  }, [zoomIn, zoomOut, resetZoom])
  const grabGen = useRef(0)
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  const grab = useCallback(() => {
    const gen = ++grabGen.current
    setLoading(true); setError('')
    api.grabMotionFrame(props.cameraKey)
      .then(result => {
        if (!aliveRef.current || gen !== grabGen.current) return
        if (!result) setError('Could not capture a camera frame. You can still draw zones or try Refresh.')
        setFrame(result)
      }, e => { if (aliveRef.current && gen === grabGen.current) setError(message(e)) })
      .finally(() => { if (aliveRef.current && gen === grabGen.current) setLoading(false) })
  }, [props.cameraKey])

  useEffect(() => { grab() }, [grab])

  const cachedStill = getStill(props.cameraKey)
  useEffect(() => {
    const c = bgCanvas.current
    if (!c) return
    if (frame) {
      c.width = frame.width; c.height = frame.height
      const ctx = c.getContext('2d')!
      const img = ctx.createImageData(frame.width, frame.height)
      for (let i = 0, j = 0; i < frame.pixels.length; i += 3, j += 4) {
        img.data[j] = frame.pixels[i]; img.data[j + 1] = frame.pixels[i + 1]; img.data[j + 2] = frame.pixels[i + 2]; img.data[j + 3] = 255
      }
      ctx.putImageData(img, 0, 0)
      return
    }
    if (cachedStill) {
      let cancelled = false
      const img = new Image()
      img.onload = () => {
        if (cancelled || !bgCanvas.current) return
        bgCanvas.current.width = 640; bgCanvas.current.height = 360
        const ctx = bgCanvas.current.getContext('2d')
        if (!ctx) return
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, 640, 360)
        const iw = img.naturalWidth || 640
        const ih = img.naturalHeight || 360
        const scale = Math.min(640 / iw, 360 / ih)
        const dw = Math.round(iw * scale), dh = Math.round(ih * scale)
        ctx.drawImage(img, Math.round((640 - dw) / 2), Math.round((360 - dh) / 2), dw, dh)
      }
      img.src = cachedStill
      return () => { cancelled = true }
    }
    return undefined
  }, [frame, cachedStill])

  const pointOf = (e: PointerEvent): ZonePoint | null => {
    // The transformed wrapper's client rect already reflects zoom + pan, so this maps straight to [0..1] picture space.
    const r = wrapRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0 || r.height <= 0) return null
    return { x: clip((e.clientX - r.left) / r.width), y: clip((e.clientY - r.top) / r.height) }
  }

  const wantsPan = (e: PointerEvent): boolean =>
    viewRef.current.zoom > MIN_ZOOM && (e.button === 1 || e.button === 2 || (e.button === 0 && spaceHeldRef.current))

  const capture = (el: Element | null | undefined, pointerId: number): void => {
    try { el?.setPointerCapture(pointerId) } catch { /* ignore */ }
  }
  const release = (e: PointerEvent): void => {
    for (const el of [e.target, stageRef.current]) {
      try { if (el instanceof Element && el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    }
  }

  const startPan = (e: PointerEvent): void => {
    e.preventDefault()
    capture(stageRef.current, e.pointerId)
    panDragRef.current = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY, origin: { ...viewRef.current.pan } }
    setPanning(true)
  }

  /** Begin dragging a single vertex (or the whole shape) of polygon `index`. */
  const beginEdit = (
    e: PointerEvent, kind: 'vertex' | 'move', index: number, vertex: number,
    poly: ZonePolygon, before: ZonePolygon[], pushed: boolean, captureEl: Element | null
  ): void => {
    const p = pointOf(e)
    if (!p) return
    capture(captureEl, e.pointerId)
    dragRef.current = { kind, index, vertex, startX: p.x, startY: p.y, origin: clonePoly(poly), before, pushed }
    setSelectedIndex(index)
    if (kind === 'vertex') setActiveVertex({ index, vertex })
  }

  const onShapeDown = (e: PointerEvent, index: number): void => {
    // Let pan gestures bubble up to the stage instead of grabbing the shape.
    if (e.button !== 0 || wantsPan(e)) return
    e.stopPropagation()
    const cur = shapesRef.current
    const poly = cur[index]
    if (!poly) return
    beginEdit(e, 'move', index, -1, poly, cur, false, stageRef.current)
  }

  const onVertexDown = (e: PointerEvent<HTMLElement>, index: number, vertex: number): void => {
    if (e.button !== 0 || wantsPan(e)) return
    e.stopPropagation()
    const cur = shapesRef.current
    const poly = cur[index]
    if (!poly) return
    // Capture on the dot itself so a double-click still lands on it.
    beginEdit(e, 'vertex', index, vertex, poly, cur, false, e.currentTarget)
  }

  const onMidpointDown = (e: PointerEvent, index: number, edge: number): void => {
    if (e.button !== 0 || wantsPan(e)) return
    e.stopPropagation()
    e.preventDefault()
    const cur = shapesRef.current
    const poly = cur[index]
    if (!poly || poly.length >= MAX_POLYGON_POINTS) return
    const a = poly[edge], b = poly[(edge + 1) % poly.length]
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const inserted = [...poly.slice(0, edge + 1), mid, ...poly.slice(edge + 1)]
    const next = cur.map((s, i) => (i === index ? inserted : s))
    pushHistory({ mode: modeRef.current, shapes: cur })
    setShapes(next)
    // Same gesture: keep dragging the freshly inserted point to bend the edge.
    beginEdit(e, 'vertex', index, edge + 1, inserted, cur, true, stageRef.current)
  }

  const onVertexDoubleClick = (e: React.MouseEvent, index: number, vertex: number): void => {
    e.stopPropagation()
    const cur = shapesRef.current
    const poly = cur[index]
    if (!poly || poly.length <= 3) return
    const trimmed = poly.filter((_, j) => j !== vertex)
    if (!normalizePolygon(trimmed)) return // would collapse the area
    pushHistory({ mode: modeRef.current, shapes: cur })
    setShapes(cur.map((s, i) => (i === index ? trimmed : s)))
    setSelectedIndex(index)
  }

  const onDown = (e: PointerEvent): void => {
    if (wantsPan(e)) { startPan(e); return }
    if (e.button === 1) e.preventDefault() // no autoscroll widget
    if (e.button !== 0) return
    setSelectedIndex(null)
    if (!drawable || shapesRef.current.length >= MAX_ZONE_SHAPES) return
    const p = pointOf(e)
    if (!p) return
    capture(stageRef.current, e.pointerId)
    dragRef.current = { kind: 'draw', startX: p.x, startY: p.y }
    setDraft(rectToPolygon({ left: p.x, top: p.y, right: p.x, bottom: p.y }))
  }

  const onMove = (e: PointerEvent): void => {
    const pd = panDragRef.current
    if (pd && pd.pointerId === e.pointerId) {
      setView({ zoom: viewRef.current.zoom, pan: { x: pd.origin.x + e.clientX - pd.clientX, y: pd.origin.y + e.clientY - pd.clientY } })
      return
    }
    const drag = dragRef.current
    if (!drag) return
    const p = pointOf(e)
    if (!p) return
    if (drag.kind === 'draw') {
      setDraft(rectToPolygon({
        left: Math.min(drag.startX, p.x),
        top: Math.min(drag.startY, p.y),
        right: Math.max(drag.startX, p.x),
        bottom: Math.max(drag.startY, p.y)
      }))
      return
    }
    const dx = p.x - drag.startX
    const dy = p.y - drag.startY
    if (!drag.pushed) {
      if (dx === 0 && dy === 0) return
      drag.pushed = true
      pushHistory({ mode: modeRef.current, shapes: drag.before })
    }
    const o = drag.origin
    let next: ZonePolygon
    if (drag.kind === 'move') {
      let minX = 1, maxX = 0, minY = 1, maxY = 0
      for (const v of o) { minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y) }
      const mx = Math.max(-minX, Math.min(1 - maxX, dx))
      const my = Math.max(-minY, Math.min(1 - maxY, dy))
      next = o.map(v => ({ x: v.x + mx, y: v.y + my }))
    } else {
      next = o.map((v, j) => (j === drag.vertex ? { x: clip(v.x + dx), y: clip(v.y + dy) } : v))
    }
    setShapes(s => s.map((poly, i) => (i === drag.index ? next : poly)))
  }

  const onUp = (e: PointerEvent): void => {
    const pd = panDragRef.current
    if (pd && pd.pointerId === e.pointerId) {
      panDragRef.current = null
      setPanning(false)
      release(e)
      return
    }
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    setActiveVertex(null)
    release(e)
    if (drag.kind === 'draw') {
      const curDraft = draftRef.current
      const curShapes = shapesRef.current
      const rect = curDraft ? normalizeRect({ left: curDraft[0].x, top: curDraft[0].y, right: curDraft[2].x, bottom: curDraft[2].y }) : null
      if (rect && curShapes.length < MAX_ZONE_SHAPES) {
        pushHistory({ mode: modeRef.current, shapes: curShapes })
        setShapes([...curShapes, rectToPolygon(rect)])
        setSelectedIndex(curShapes.length)
      }
      setDraft(null)
      return
    }
    if (!drag.pushed) return
    const curShapes = shapesRef.current
    const clean = curShapes[drag.index] ? normalizePolygon(curShapes[drag.index]) : null
    if (clean) {
      setShapes(s => s.map((poly, i) => (i === drag.index ? clean : poly)))
    } else {
      // The gesture squashed the area flat — roll it back rather than silently dropping it on save.
      setShapes(drag.before)
      setHistory(h => h.slice(0, -1))
    }
  }

  const setMode = (next: Mode): void => {
    if (next === modeRef.current) return
    pushHistory({ mode: modeRef.current, shapes: shapesRef.current })
    // Preserve drawn areas in state when toggling to 'full' so an accidental click is reversible before saving.
    setModeLive(next)
    if (next === 'full') setSelectedIndex(null)
  }

  const clearAreas = (): void => {
    pushHistory({ mode: modeRef.current, shapes: shapesRef.current })
    setShapes([])
    setSelectedIndex(null)
  }

  const save = (): void => {
    props.onSave(serializeZone({ mode: modeRef.current, rects: [], polygons: shapesRef.current }))
    props.onClose()
  }

  const allShapes = draft ? [...shapes, draft] : shapes
  const editing = activeVertex !== null

  /** Delete button anchor: the top-right-most corner, nudged inward toward the shape centre. */
  const deletePlacement = (poly: ZonePolygon): { at: ZonePoint; dx: number; dy: number } => {
    const w = stageSize.w || 16, h = stageSize.h || 9
    let best = 0, bestScore = -Infinity, cx = 0, cy = 0
    poly.forEach((v, j) => {
      cx += v.x; cy += v.y
      const score = v.x * w - v.y * h
      if (score > bestScore) { bestScore = score; best = j }
    })
    cx /= poly.length; cy /= poly.length
    const at = poly[best]
    let ux = (cx - at.x) * w, uy = (cy - at.y) * h
    const len = Math.hypot(ux, uy)
    if (len < 1) { ux = -Math.SQRT1_2; uy = Math.SQRT1_2 } else { ux /= len; uy /= len }
    return { at, dx: ux * DEL_OFFSET_PX, dy: uy * DEL_OFFSET_PX }
  }

  const edgeLongEnough = (a: ZonePoint, b: ZonePoint): boolean => {
    const sx = (b.x - a.x) * stageSize.w * zoom, sy = (b.y - a.y) * stageSize.h * zoom
    return sx * sx + sy * sy > MIDPOINT_MIN_EDGE_PX * MIDPOINT_MIN_EDGE_PX
  }

  return (
    <Dialog title={`Detection area · ${props.cameraName}`} onClose={props.onClose} wide actions={<>
      <div className="zone-tools">
        <Button className="small" onClick={grab} disabled={loading}>Refresh picture</Button>
        {history.length > 0 && <Button className="small" onClick={undo}>Undo</Button>}
        {drawable && shapes.length > 0 && <Button className="small" onClick={clearAreas}>Clear areas</Button>}
      </div>
      <Button onClick={props.onClose}>Cancel</Button>
      <Button primary onClick={save}>Save</Button>
    </>}>
      <div className="zone-toolbar">
        <div className="zone-modes">
          <Button className={`small${mode === 'full' ? ' primary' : ''}`} onClick={() => setMode('full')}>Watch whole picture</Button>
          <Button className={`small${mode === 'include' ? ' primary' : ''}`} onClick={() => setMode('include')}>Only watch areas I draw</Button>
          <Button className={`small${mode === 'exclude' ? ' primary' : ''}`} onClick={() => setMode('exclude')}>Ignore areas I draw</Button>
        </div>
        <div className="zone-zoom" role="group" aria-label="Picture zoom">
          <button type="button" className="zone-zoom-btn" onClick={zoomOut} disabled={!zoomed} title="Zoom out (−)" aria-label="Zoom out">−</button>
          <span className={`zone-zoom-level${zoomed ? ' on' : ''}`} aria-live="polite">{zoom.toFixed(1)}×</span>
          <button type="button" className="zone-zoom-btn" onClick={zoomIn} disabled={zoom >= MAX_ZOOM} title="Zoom in (+)" aria-label="Zoom in">+</button>
          <button type="button" className="zone-zoom-reset" onClick={resetZoom} disabled={!zoomed} title="Reset zoom (0)">Reset</button>
        </div>
      </div>
      <div ref={stageRef}
        className={`zone-stage${drawable ? ' drawable' : ''}${zoomed ? ' zoomed' : ''}${zoomed && spaceHeld ? ' pan-ready' : ''}${panning ? ' panning' : ''}`}
        style={{ touchAction: 'none' }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onAuxClick={e => e.preventDefault()}
        onContextMenu={zoomed ? e => e.preventDefault() : undefined}>
        <div ref={wrapRef} className="zone-canvas-wrap"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, ['--zone-zoom' as string]: zoom } as React.CSSProperties}>
          <canvas ref={bgCanvas} width={640} height={360} />
          {drawable && (
            <svg className="zone-svg" viewBox={`0 0 ${VB_W} ${VB_H}`} preserveAspectRatio="none" aria-hidden="true">
              {mode === 'include' && allShapes.length > 0 && <>
                <defs>
                  <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={VB_W} height={VB_H}>
                    <rect x={0} y={0} width={VB_W} height={VB_H} fill="#fff" />
                    {allShapes.map((poly, i) => <polygon key={i} points={svgPoints(poly)} fill="#000" />)}
                  </mask>
                </defs>
                <rect className="zone-dim" x={0} y={0} width={VB_W} height={VB_H} mask={`url(#${maskId})`} />
              </>}
              {allShapes.map((poly, i) => {
                const isDraft = i >= shapes.length
                return (
                  <polygon key={i} points={svgPoints(poly)} vectorEffect="non-scaling-stroke"
                    className={`zone-poly ${mode}${isDraft ? ' draft' : ' editable'}${selectedIndex === i ? ' active' : ''}`}
                    onPointerDown={isDraft ? undefined : e => onShapeDown(e, i)} />
                )
              })}
            </svg>
          )}
          {drawable && shapes.map((poly, i) => {
            const active = selectedIndex === i
            const dim = selectedIndex !== null && !active ? ' dim' : ''
            const canAdd = poly.length < MAX_POLYGON_POINTS
            const del = deletePlacement(poly)
            return (
              <Fragment key={i}>
                {canAdd && !editing && poly.map((a, j) => {
                  const b = poly[(j + 1) % poly.length]
                  if (!edgeLongEnough(a, b)) return null
                  return (
                    <span key={`m${j}`} className={`zone-midpoint ${mode}${dim}`} title="Drag to add point and bend edge"
                      style={{ left: `${((a.x + b.x) / 2) * 100}%`, top: `${((a.y + b.y) / 2) * 100}%` }}
                      onPointerDown={e => onMidpointDown(e, i, j)}>+</span>
                  )
                })}
                {poly.map((v, j) => (
                  <span key={`v${j}`}
                    className={`zone-vertex ${mode}${dim}${activeVertex?.index === i && activeVertex.vertex === j ? ' dragging' : ''}`}
                    title={poly.length > 3 ? 'Drag to shape · Double-click to remove point' : 'Drag to shape'}
                    style={{ left: `${v.x * 100}%`, top: `${v.y * 100}%` }}
                    onPointerDown={e => onVertexDown(e, i, j)}
                    onDoubleClick={e => onVertexDoubleClick(e, i, j)} />
                ))}
                {!editing && (
                  <button type="button" className="zone-del" title="Remove area" aria-label={`Remove area ${i + 1}`}
                    style={{ left: `${del.at.x * 100}%`, top: `${del.at.y * 100}%`, ['--dx' as string]: `${del.dx}px`, ['--dy' as string]: `${del.dy}px` } as React.CSSProperties}
                    onPointerDown={e => { if (e.button === 0 && !wantsPan(e)) e.stopPropagation() }}
                    onClick={e => { e.stopPropagation(); removeShape(i) }}>×</button>
                )}
              </Fragment>
            )
          })}
        </div>
        <div className={`zone-zoom-hint${zoomed ? ' on' : ''}`} aria-hidden={!zoomed}>
          Right-drag or hold Space to pan · Scroll to zoom · 0 to reset
        </div>
        {loading && <div className="zone-loading"><Spinner /></div>}
      </div>
      {error && <div className="hint" style={{ color: 'var(--danger)' }}>{error}</div>}
      <Hint>
        {mode === 'full'
          ? 'ArgusView is watching the entire picture. To focus on your porch or driveway, pick “Only watch areas I draw”. To skip a busy street, swaying trees or a TV, pick “Ignore areas I draw”.'
          : mode === 'include'
            ? 'Drag on the picture to draw a box (up to 6). Pull any white dot to reshape corners, drag a + dot on an edge to add a bend, or double-click a dot to remove it.'
            : 'Drag on the picture to mask an area (up to 6). Pull any white dot to reshape corners, drag a + dot on an edge to add a bend, or double-click a dot to remove it.'}
      </Hint>
    </Dialog>
  )
}
