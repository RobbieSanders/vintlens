// Interactive draw/move/resize detection zone editor (Active zone / Masked zone) on a real camera frame.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { api, message } from '../../api'
import { Button, Dialog, Hint, Spinner } from '../../components/ui'
import { getStill } from '../../media/LiveVideo'
import { normalizeRect, parseZone, serializeZone, type CameraZone, type ZoneRect } from '../../../../shared/zones'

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

const clip = (x: number): number => Math.max(0, Math.min(1, x))

export function ZoneEditor(props: Props): React.JSX.Element {
  const [zone, setZone] = useState<CameraZone>(() => parseZone(props.initialRaw))
  const [frame, setFrame] = useState<{ width: number; height: number; pixels: Uint8Array } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<ZoneRect | null>(null)
  const bgCanvas = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)

  const grab = useCallback(() => {
    setLoading(true); setError('')
    api.grabMotionFrame(props.cameraKey)
      .then(result => {
        if (!result) setError('Could not capture a camera frame. You can still draw zones or try Refresh.')
        setFrame(result)
      }, e => setError(message(e)))
      .finally(() => setLoading(false))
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
      const img = new Image()
      img.onload = () => {
        if (!bgCanvas.current) return
        bgCanvas.current.width = 640; bgCanvas.current.height = 360
        bgCanvas.current.getContext('2d')?.drawImage(img, 0, 0, 640, 360)
      }
      img.src = cachedStill
    }
  }, [frame, cachedStill])

  const pointOf = (e: MouseEvent): { x: number; y: number } | null => {
    const r = stageRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0 || r.height <= 0) return null
    return { x: clip((e.clientX - r.left) / r.width), y: clip((e.clientY - r.top) / r.height) }
  }

  const startModify = (e: MouseEvent, index: number, kind: Handle): void => {
    e.stopPropagation()
    if (e.button !== 0) return
    const p = pointOf(e)
    const origin = zone.rects[index]
    if (!p || !origin) return
    dragRef.current = { kind, index, startX: p.x, startY: p.y, origin: { ...origin } }
  }

  const onDown = (e: MouseEvent): void => {
    if (e.button !== 0 || zone.mode === 'full' || zone.rects.length >= 6) return
    const p = pointOf(e)
    if (!p) return
    dragRef.current = { kind: 'draw', index: -1, startX: p.x, startY: p.y, origin: { left: p.x, top: p.y, right: p.x, bottom: p.y } }
    setDraft({ left: p.x, top: p.y, right: p.x, bottom: p.y })
  }

  const onMove = (e: MouseEvent): void => {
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
      if (drag.kind === 'nw' || drag.kind === 'sw') next.left = Math.min(o.right - 0.04, clip(o.left + dx))
      if (drag.kind === 'ne' || drag.kind === 'se') next.right = Math.max(o.left + 0.04, clip(o.right + dx))
      if (drag.kind === 'nw' || drag.kind === 'ne') next.top = Math.min(o.bottom - 0.04, clip(o.top + dy))
      if (drag.kind === 'sw' || drag.kind === 'se') next.bottom = Math.max(o.top + 0.04, clip(o.bottom + dy))
    }
    const clean = normalizeRect(next)
    if (clean) {
      setZone(z => ({ ...z, rects: z.rects.map((r, i) => (i === drag.index ? clean : r)) }))
    }
  }

  const onUp = (): void => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (drag.kind === 'draw' && draft) {
      const clean = normalizeRect(draft)
      if (clean) setZone(z => ({ ...z, rects: [...z.rects, clean].slice(0, 6) }))
    }
    setDraft(null)
  }

  const setMode = (mode: CameraZone['mode']): void => {
    setZone(z => (mode === 'full' ? { mode: 'full', rects: [] } : { mode, rects: z.rects }))
  }
  const allRects = draft ? [...zone.rects, draft] : zone.rects

  return (
    <Dialog title={`Detection area · ${props.cameraName}`} onClose={props.onClose} wide>
      <div className="zone-modes">
        <Button className={`small${zone.mode === 'full' ? ' primary' : ''}`} onClick={() => setMode('full')}>Watch whole picture</Button>
        <Button className={`small${zone.mode === 'include' ? ' primary' : ''}`} onClick={() => setMode('include')}>Only watch areas I draw</Button>
        <Button className={`small${zone.mode === 'exclude' ? ' primary' : ''}`} onClick={() => setMode('exclude')}>Ignore areas I draw</Button>
      </div>
      <div ref={stageRef} className={`zone-stage${zone.mode !== 'full' ? ' drawable' : ''}`}
        onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp}>
        <canvas ref={bgCanvas} width={640} height={360} />
        {loading && <div className="zone-loading"><Spinner /></div>}
        {zone.mode !== 'full' && allRects.map((r, i) => {
          const editable = i < zone.rects.length
          return (
            <div key={i} className={`zone-box ${zone.mode}${editable ? ' editable' : ''}`}
              style={{ left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${(r.right - r.left) * 100}%`, height: `${(r.bottom - r.top) * 100}%` }}
              onMouseDown={editable ? e => startModify(e, i, 'move') : undefined}>
              {editable && <>
                <button type="button" className="zone-del" title="Remove box"
                  onMouseDown={e => e.stopPropagation()}
                  onClick={e => { e.stopPropagation(); setZone(z => ({ ...z, rects: z.rects.filter((_, j) => j !== i) })) }}>×</button>
                <span className="zone-handle nw" onMouseDown={e => startModify(e, i, 'nw')} />
                <span className="zone-handle ne" onMouseDown={e => startModify(e, i, 'ne')} />
                <span className="zone-handle sw" onMouseDown={e => startModify(e, i, 'sw')} />
                <span className="zone-handle se" onMouseDown={e => startModify(e, i, 'se')} />
              </>}
            </div>
          )
        })}
      </div>
      {error && <div className="hint" style={{ color: 'var(--danger)' }}>{error}</div>}
      <Hint>
        {zone.mode === 'full'
          ? 'ArgusView is watching the entire picture. To focus on your porch or driveway, pick “Only watch areas I draw”. To skip a busy street, swaying trees or a TV, pick “Ignore areas I draw”.'
          : zone.mode === 'include'
            ? 'Click and drag on the picture to draw up to 6 green boxes. You’ll only get alerts for things inside them. Drag a box to move it, or pull a corner to resize.'
            : 'Click and drag on the picture to draw up to 6 red boxes. Anything inside them will be ignored. Drag a box to move it, or pull a corner to resize.'}
      </Hint>
      <div className="action-row" style={{ justifyContent: 'space-between' }}>
        <div className="action-row">
          <Button className="small" onClick={grab} disabled={loading}>Refresh picture</Button>
          {zone.rects.length > 0 && <Button className="small" onClick={() => setZone(z => ({ ...z, rects: z.rects.slice(0, -1) }))}>Undo</Button>}
          {zone.rects.length > 0 && <Button className="small" onClick={() => setZone(z => ({ ...z, rects: [] }))}>Clear boxes</Button>}
        </div>
        <Button primary onClick={() => { props.onSave(serializeZone(zone)); props.onClose() }}>Save</Button>
      </div>
    </Dialog>
  )
}
