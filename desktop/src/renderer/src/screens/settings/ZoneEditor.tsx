// Interactive draw-a-box detection zone editor (Active zone / Masked zone) on a real camera frame.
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

export function ZoneEditor(props: Props): React.JSX.Element {
  const [zone, setZone] = useState<CameraZone>(() => parseZone(props.initialRaw))
  const [frame, setFrame] = useState<{ width: number; height: number; pixels: Uint8Array } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<ZoneRect | null>(null)
  const bgCanvas = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const startPt = useRef<{ x: number; y: number } | null>(null)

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
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
    }
  }

  const onDown = (e: MouseEvent): void => {
    if (e.button !== 0 || zone.mode === 'full' || zone.rects.length >= 6) return
    const p = pointOf(e)
    if (!p) return
    startPt.current = p
    setDraft({ left: p.x, top: p.y, right: p.x, bottom: p.y })
  }
  const onMove = (e: MouseEvent): void => {
    if (!startPt.current) return
    const p = pointOf(e)
    if (!p) return
    setDraft({
      left: Math.min(startPt.current.x, p.x),
      top: Math.min(startPt.current.y, p.y),
      right: Math.max(startPt.current.x, p.x),
      bottom: Math.max(startPt.current.y, p.y)
    })
  }
  const onUp = (): void => {
    if (!startPt.current) return
    startPt.current = null
    if (draft) {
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
    <Dialog title={`Local AI zone (this PC only) · ${props.cameraName}`} onClose={props.onClose} wide>
      <div className="zone-modes">
        <Button className={`small${zone.mode === 'full' ? ' primary' : ''}`} onClick={() => setMode('full')}>Full frame</Button>
        <Button className={`small${zone.mode === 'include' ? ' primary' : ''}`} onClick={() => setMode('include')}>Active zone (alert inside)</Button>
        <Button className={`small${zone.mode === 'exclude' ? ' primary' : ''}`} onClick={() => setMode('exclude')}>Masked zone (ignore inside)</Button>
      </div>
      <div ref={stageRef} className={`zone-stage${zone.mode !== 'full' ? ' drawable' : ''}`}
        onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp}>
        <canvas ref={bgCanvas} width={640} height={360} />
        {loading && <div className="zone-loading"><Spinner /></div>}
        {zone.mode !== 'full' && allRects.map((r, i) => (
          <div key={i} className={`zone-box ${zone.mode}`}
            style={{ left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${(r.right - r.left) * 100}%`, height: `${(r.bottom - r.top) * 100}%` }}>
            {i < zone.rects.length && (
              <button type="button" className="zone-del" title="Remove box"
                onMouseDown={e => e.stopPropagation()}
                onClick={e => { e.stopPropagation(); setZone(z => ({ ...z, rects: z.rects.filter((_, j) => j !== i) })) }}>×</button>
            )}
          </div>
        ))}
      </div>
      {error && <div className="hint" style={{ color: 'var(--danger)' }}>{error}</div>}
      <Hint>
        {zone.mode === 'full'
          ? 'Full frame monitors the entire camera view. Choose Active zone to alert only inside boxes you draw, or Masked zone to ignore areas like the street or trees.'
          : zone.mode === 'include'
            ? 'Click and drag on the picture to draw up to 6 active boxes (green). YOLOX-s will only alert when a person, vehicle or animal is inside a box.'
            : 'Click and drag on the picture to draw up to 6 masked boxes (red). YOLOX-s will ignore anything inside those boxes.'}
      </Hint>
      <div className="action-row" style={{ justifyContent: 'space-between' }}>
        <div className="action-row">
          <Button className="small" onClick={grab} disabled={loading}>Refresh picture</Button>
          {zone.rects.length > 0 && <Button className="small" onClick={() => setZone(z => ({ ...z, rects: z.rects.slice(0, -1) }))}>Undo</Button>}
          {zone.rects.length > 0 && <Button className="small" onClick={() => setZone(z => ({ ...z, rects: [] }))}>Clear boxes</Button>}
        </div>
        <Button primary onClick={() => { props.onSave(serializeZone(zone)); props.onClose() }}>Save zone</Button>
      </div>
    </Dialog>
  )
}
