// Interactive draw/move/resize detection zone editor (Active zone / Masked zone) on a real camera frame.
import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { api, message } from '../../api'
import { Button, Dialog, Hint, Spinner } from '../../components/ui'
import { getStill } from '../../media/LiveVideo'
import { normalizeRect, parseZone, serializeZone, type CameraZone, type ZoneRect } from '../../../../shared/zones'
import { clampPan, clampZoom, MAX_ZOOM, MIN_ZOOM, type Pan } from '../../../../shared/zoom'

interface Props {
  cameraKey: string
  cameraName: string
  initialRaw: string
  onSave(serialized: string): void
  onClose(): void
}

type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se'
interface DragState {
  kind: 'draw' | Handle
  index: number
  startX: number
  startY: number
  origin: ZoneRect
}

interface PanDrag { pointerId: number; clientX: number; clientY: number; origin: Pan }
interface View { zoom: number; pan: Pan }

const clip = (x: number): number => Math.max(0, Math.min(1, x))
const ZOOM_STEP = 1.25
const isTyping = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)

export function ZoneEditor(props: Props): React.JSX.Element {
  const [zone, setZone] = useState<CameraZone>(() => parseZone(props.initialRaw))
  const [history, setHistory] = useState<CameraZone[]>([])
  const [frame, setFrame] = useState<{ width: number; height: number; pixels: Uint8Array } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<ZoneRect | null>(null)
  const bgCanvas = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const panDragRef = useRef<PanDrag | null>(null)
  const [view, setViewState] = useState<View>({ zoom: MIN_ZOOM, pan: { x: 0, y: 0 } })
  const viewRef = useRef(view)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [panning, setPanning] = useState(false)
  const { zoom, pan } = view
  const zoomed = zoom > MIN_ZOOM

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

  // Keep pan within bounds if the dialog/stage resizes.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setView(viewRef.current))
    ro.observe(stage)
    return () => ro.disconnect()
  }, [setView])

  // Keyboard: + / = zoom in, - zoom out, 0 reset, hold Space to pan.
  useEffect(() => {
    const down = (ev: KeyboardEvent): void => {
      if (ev.ctrlKey || ev.metaKey || ev.altKey || isTyping(ev.target)) return
      if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); zoomIn() }
      else if (ev.key === '-' || ev.key === '_') { ev.preventDefault(); zoomOut() }
      else if (ev.key === '0') { ev.preventDefault(); resetZoom() }
      else if (ev.key === ' ' && viewRef.current.zoom > MIN_ZOOM) { ev.preventDefault(); setSpaceHeld(true) }
    }
    const up = (ev: KeyboardEvent): void => {
      if (ev.key !== ' ') return
      if (viewRef.current.zoom > MIN_ZOOM && !isTyping(ev.target)) ev.preventDefault()
      setSpaceHeld(false)
    }
    const blur = (): void => setSpaceHeld(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur) }
  }, [zoomIn, zoomOut, resetZoom])
  const grabGen = useRef(0)
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  const pushHistory = (snapshot: CameraZone): void => {
    setHistory(h => [...h.slice(-24), { mode: snapshot.mode, rects: snapshot.rects.map(r => ({ ...r })) }])
  }
  const undo = (): void => {
    setHistory(h => {
      if (!h.length) return h
      const prev = h[h.length - 1]
      setZone(prev)
      return h.slice(0, -1)
    })
  }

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

  const pointOf = (e: PointerEvent): { x: number; y: number } | null => {
    // The transformed wrapper's client rect already reflects zoom + pan, so this maps straight to [0..1] picture space.
    const r = wrapRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0 || r.height <= 0) return null
    return { x: clip((e.clientX - r.left) / r.width), y: clip((e.clientY - r.top) / r.height) }
  }

  const wantsPan = (e: PointerEvent): boolean =>
    viewRef.current.zoom > MIN_ZOOM && (e.button === 1 || e.button === 2 || (e.button === 0 && spaceHeld))

  const startPan = (e: PointerEvent): void => {
    e.preventDefault()
    try { stageRef.current?.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    panDragRef.current = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY, origin: { ...viewRef.current.pan } }
    setPanning(true)
  }

  const startModify = (e: PointerEvent, index: number, kind: Handle): void => {
    // Let pan gestures bubble up to the stage instead of grabbing the box.
    if (e.button !== 0 || wantsPan(e)) return
    e.stopPropagation()
    const p = pointOf(e)
    const origin = zone.rects[index]
    if (!p || !origin) return
    pushHistory(zone)
    try { stageRef.current?.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    dragRef.current = { kind, index, startX: p.x, startY: p.y, origin: { ...origin } }
  }

  const onDown = (e: PointerEvent): void => {
    if (wantsPan(e)) { startPan(e); return }
    if (e.button === 1) e.preventDefault() // no autoscroll widget
    if (e.button !== 0 || zone.mode === 'full' || zone.rects.length >= 6) return
    const p = pointOf(e)
    if (!p) return
    try { stageRef.current?.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    dragRef.current = { kind: 'draw', index: -1, startX: p.x, startY: p.y, origin: { left: p.x, top: p.y, right: p.x, bottom: p.y } }
    setDraft({ left: p.x, top: p.y, right: p.x, bottom: p.y })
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
      setDraft({
        left: Math.min(drag.startX, p.x),
        top: Math.min(drag.startY, p.y),
        right: Math.max(drag.startX, p.x),
        bottom: Math.max(drag.startY, p.y)
      })
      return
    }
    const dx = p.x - drag.startX
    const dy = p.y - drag.startY
    const o = drag.origin
    let next: ZoneRect = { ...o }
    if (drag.kind === 'move') {
      const w = o.right - o.left, h = o.bottom - o.top
      const left = Math.max(0, Math.min(1 - w, o.left + dx))
      const top = Math.max(0, Math.min(1 - h, o.top + dy))
      next = { left, top, right: left + w, bottom: top + h }
    } else {
      if (drag.kind === 'nw' || drag.kind === 'sw') next.left = Math.min(o.right - 0.03, clip(o.left + dx))
      if (drag.kind === 'ne' || drag.kind === 'se') next.right = Math.max(o.left + 0.03, clip(o.right + dx))
      if (drag.kind === 'nw' || drag.kind === 'ne') next.top = Math.min(o.bottom - 0.03, clip(o.top + dy))
      if (drag.kind === 'sw' || drag.kind === 'se') next.bottom = Math.max(o.top + 0.03, clip(o.bottom + dy))
    }
    const clean = normalizeRect(next)
    if (clean) {
      setZone(z => ({ ...z, rects: z.rects.map((r, i) => (i === drag.index ? clean : r)) }))
    }
  }

  const onUp = (e: PointerEvent): void => {
    const pd = panDragRef.current
    if (pd && pd.pointerId === e.pointerId) {
      panDragRef.current = null
      setPanning(false)
      try { if (stageRef.current?.hasPointerCapture(e.pointerId)) stageRef.current.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
      return
    }
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    try { if (stageRef.current?.hasPointerCapture(e.pointerId)) stageRef.current.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    if (drag.kind === 'draw' && draft) {
      const clean = normalizeRect(draft)
      if (clean) {
        pushHistory(zone)
        setZone(z => ({ ...z, rects: [...z.rects, clean].slice(0, 6) }))
      }
    }
    setDraft(null)
  }

  const setMode = (mode: CameraZone['mode']): void => {
    if (mode === zone.mode) return
    pushHistory(zone)
    // Preserve drawn boxes in state when toggling to 'full' so an accidental click is reversible before saving.
    setZone(z => ({ mode, rects: z.rects }))
  }
  const allRects = draft ? [...zone.rects, draft] : zone.rects

  return (
    <Dialog title={`Detection area · ${props.cameraName}`} onClose={props.onClose} wide actions={<>
      <div className="zone-tools">
        <Button className="small" onClick={grab} disabled={loading}>Refresh picture</Button>
        {history.length > 0 && <Button className="small" onClick={undo}>Undo</Button>}
        {zone.mode !== 'full' && zone.rects.length > 0 && <Button className="small" onClick={() => { pushHistory(zone); setZone(z => ({ ...z, rects: [] })) }}>Clear boxes</Button>}
      </div>
      <Button onClick={props.onClose}>Cancel</Button>
      <Button primary onClick={() => { props.onSave(serializeZone(zone)); props.onClose() }}>Save</Button>
    </>}>
      <div className="zone-toolbar">
        <div className="zone-modes">
          <Button className={`small${zone.mode === 'full' ? ' primary' : ''}`} onClick={() => setMode('full')}>Watch whole picture</Button>
          <Button className={`small${zone.mode === 'include' ? ' primary' : ''}`} onClick={() => setMode('include')}>Only watch areas I draw</Button>
          <Button className={`small${zone.mode === 'exclude' ? ' primary' : ''}`} onClick={() => setMode('exclude')}>Ignore areas I draw</Button>
        </div>
        <div className="zone-zoom" role="group" aria-label="Picture zoom">
          <button type="button" className="zone-zoom-btn" onClick={zoomOut} disabled={!zoomed} title="Zoom out (−)" aria-label="Zoom out">−</button>
          <span className={`zone-zoom-level${zoomed ? ' on' : ''}`} aria-live="polite">{zoom.toFixed(1)}×</span>
          <button type="button" className="zone-zoom-btn" onClick={zoomIn} disabled={zoom >= MAX_ZOOM} title="Zoom in (+)" aria-label="Zoom in">+</button>
          {zoomed && <button type="button" className="zone-zoom-reset" onClick={resetZoom} title="Reset zoom (0)">Reset</button>}
        </div>
      </div>
      <div ref={stageRef}
        className={`zone-stage${zone.mode !== 'full' ? ' drawable' : ''}${zoomed ? ' zoomed' : ''}${zoomed && spaceHeld ? ' pan-ready' : ''}${panning ? ' panning' : ''}`}
        style={{ touchAction: 'none' }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onAuxClick={e => e.preventDefault()}
        onContextMenu={zoomed ? e => e.preventDefault() : undefined}>
        <div ref={wrapRef} className="zone-canvas-wrap"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, ['--zone-zoom' as string]: zoom } as React.CSSProperties}>
        <canvas ref={bgCanvas} width={640} height={360} />
        {zone.mode !== 'full' && allRects.map((r, i) => {
          const editable = i < zone.rects.length
          return (
            <div key={i} className={`zone-box ${zone.mode}${editable ? ' editable' : ''}`}
              style={{ left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${(r.right - r.left) * 100}%`, height: `${(r.bottom - r.top) * 100}%` }}
              onPointerDown={editable ? e => startModify(e, i, 'move') : undefined}>
              {editable && <>
                <button type="button" className="zone-del" title="Remove box"
                  onPointerDown={e => { if (e.button === 0 && !wantsPan(e)) e.stopPropagation() }}
                  onClick={e => { e.stopPropagation(); pushHistory(zone); setZone(z => ({ ...z, rects: z.rects.filter((_, j) => j !== i) })) }}>×</button>
                <span className="zone-handle nw" onPointerDown={e => startModify(e, i, 'nw')} />
                <span className="zone-handle ne" onPointerDown={e => startModify(e, i, 'ne')} />
                <span className="zone-handle sw" onPointerDown={e => startModify(e, i, 'sw')} />
                <span className="zone-handle se" onPointerDown={e => startModify(e, i, 'se')} />
              </>}
            </div>
          )
        })}
        </div>
        {loading && <div className="zone-loading"><Spinner /></div>}
      </div>
      {zoomed && <div className="zone-zoom-hint">Zoomed {zoom.toFixed(1)}× · Right-drag or hold Space to pan · Scroll to zoom · 0 to reset</div>}
      {error && <div className="hint" style={{ color: 'var(--danger)' }}>{error}</div>}
      <Hint>
        {zone.mode === 'full'
          ? 'ArgusView is watching the entire picture. To focus on your porch or driveway, pick “Only watch areas I draw”. To skip a busy street, swaying trees or a TV, pick “Ignore areas I draw”.'
          : zone.mode === 'include'
            ? 'Click and drag on the picture to draw up to 6 green boxes. You’ll only get alerts for things inside them. Drag a box to move it, or pull a corner to resize.'
            : 'Click and drag on the picture to draw up to 6 red boxes. Anything inside them will be ignored. Drag a box to move it, or pull a corner to resize.'}
      </Hint>
    </Dialog>
  )
}
