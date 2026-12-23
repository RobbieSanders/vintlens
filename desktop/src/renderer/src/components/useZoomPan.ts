// Smooth digital zoom (1x–4x) and click-drag pan for live and recorded video stages.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject, type WheelEvent } from 'react'
import { clampPan, clampZoom, MIN_ZOOM, type Pan } from '../../../shared/zoom'

export interface ZoomPan {
  zoom: number
  pan: Pan
  dragging: boolean
  style: CSSProperties
  zoomIn(): void
  zoomOut(): void
  reset(): void
  onWheel(e: WheelEvent): boolean
  onMouseDown(e: MouseEvent): void
  consumeDrag(): boolean
}

export function useZoomPan(stage: RefObject<HTMLElement | null>, resetKey: string): ZoomPan {
  const [zoom, setZoom] = useState(MIN_ZOOM)
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const zoomRef = useRef(zoom)
  const panRef = useRef(pan)
  const dragged = useRef(false)
  const dragCleanup = useRef<(() => void) | null>(null)
  zoomRef.current = zoom
  panRef.current = pan

  const stopDrag = useCallback(() => {
    dragCleanup.current?.()
    dragCleanup.current = null
  }, [])

  const reset = useCallback(() => {
    stopDrag()
    zoomRef.current = MIN_ZOOM
    panRef.current = { x: 0, y: 0 }
    setZoom(MIN_ZOOM)
    setPan({ x: 0, y: 0 })
    setDragging(false)
  }, [stopDrag])

  useEffect(() => { reset() }, [resetKey, reset])
  useEffect(() => () => stopDrag(), [stopDrag])

  // Re-clamp pan when the stage resizes (window resize, entering/exiting fullscreen) so video never slips off-screen.
  useEffect(() => {
    const el = stage.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      const z = zoomRef.current
      if (z <= MIN_ZOOM) return
      const r = el.getBoundingClientRect()
      const clamped = clampPan(panRef.current, z, r.width, r.height)
      if (clamped.x !== panRef.current.x || clamped.y !== panRef.current.y) {
        panRef.current = clamped
        setPan(clamped)
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [stage, resetKey])

  const applyZoom = useCallback((nextZoom: number, focal?: { cx: number; cy: number; width: number; height: number }) => {
    const z = clampZoom(nextZoom)
    const oldZoom = zoomRef.current
    const oldPan = panRef.current
    const rect = focal ?? (() => {
      const r = stage.current?.getBoundingClientRect()
      return { cx: 0, cy: 0, width: r?.width ?? 0, height: r?.height ?? 0 }
    })()
    if (z <= MIN_ZOOM) {
      stopDrag()
      zoomRef.current = MIN_ZOOM
      panRef.current = { x: 0, y: 0 }
      setZoom(MIN_ZOOM)
      setPan({ x: 0, y: 0 })
      setDragging(false)
      return
    }
    const ratio = z / oldZoom
    const nextPan = clampPan(
      { x: rect.cx - (rect.cx - oldPan.x) * ratio, y: rect.cy - (rect.cy - oldPan.y) * ratio },
      z, rect.width, rect.height
    )
    zoomRef.current = z
    panRef.current = nextPan
    setZoom(z)
    setPan(nextPan)
  }, [stage, stopDrag])

  const zoomIn = useCallback(() => applyZoom(zoomRef.current * 1.3), [applyZoom])
  const zoomOut = useCallback(() => applyZoom(zoomRef.current / 1.3), [applyZoom])

  const onWheel = useCallback((e: WheelEvent): boolean => {
    if (Math.abs(e.deltaY) < 1) return false
    const el = stage.current
    if (!el) return false
    const r = el.getBoundingClientRect()
    const cx = e.clientX - r.left - r.width / 2
    const cy = e.clientY - r.top - r.height / 2
    const factor = e.deltaY < 0 ? 1.25 : 1 / 1.25
    applyZoom(zoomRef.current * factor, { cx, cy, width: r.width, height: r.height })
    return true
  }, [applyZoom, stage])

  const onMouseDown = useCallback((e: MouseEvent) => {
    if (e.button !== 0 || zoomRef.current <= MIN_ZOOM) return
    const target = e.target as HTMLElement
    if (target.closest('button, input, .plyr-dock, .popout-bar, .plyr-caption, .shift, .zoom-badge')) return
    e.preventDefault()
    stopDrag()
    const startX = e.clientX, startY = e.clientY
    const origin = { ...panRef.current }
    dragged.current = false
    setDragging(true)
    const onMove = (ev: globalThis.MouseEvent): void => {
      const dx = ev.clientX - startX, dy = ev.clientY - startY
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragged.current = true
      const r = stage.current?.getBoundingClientRect()
      const nextPan = clampPan({ x: origin.x + dx, y: origin.y + dy }, zoomRef.current, r?.width ?? 0, r?.height ?? 0)
      panRef.current = nextPan
      setPan(nextPan)
    }
    const onUp = (): void => {
      setDragging(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
      dragCleanup.current = null
    }
    dragCleanup.current = onUp
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onUp)
  }, [stage, stopDrag])

  const consumeDrag = useCallback((): boolean => {
    if (!dragged.current) return false
    dragged.current = false
    return true
  }, [])

  const style: CSSProperties = {
    transform: zoom > MIN_ZOOM ? `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` : undefined,
    cursor: zoom > MIN_ZOOM ? (dragging ? 'grabbing' : 'grab') : undefined
  }

  return { zoom, pan, dragging, style, zoomIn, zoomOut, reset, onWheel, onMouseDown, consumeDrag }
}
