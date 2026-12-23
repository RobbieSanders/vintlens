// Soft ambient glow that trails the pointer. Only for calm, non-video screens (settings, PIN/auth, setup
// wizards) — never mount it on live camera views. One passive listener, rAF-throttled, and skipped
// entirely for reduced-motion users.
//
// Usage: give the screen root `glow-host` and render `<div ref={glow} className="cursor-glow" aria-hidden="true" />`
// as its first child; `.glow-host > *` is lifted above the glow layer.
import { useEffect, useRef } from 'react'

export function useCursorGlow(): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0
    let x = 0
    let y = 0
    const paint = (): void => {
      frame = 0
      const el = ref.current
      if (!el) return
      el.style.setProperty('--cursor-x', `${x}px`)
      el.style.setProperty('--cursor-y', `${y}px`)
      el.classList.add('on')
    }
    const move = (e: PointerEvent): void => {
      x = e.clientX
      y = e.clientY
      if (!frame) frame = requestAnimationFrame(paint)
    }
    const leave = (): void => {
      if (frame) { cancelAnimationFrame(frame); frame = 0 }
      ref.current?.classList.remove('on')
    }
    const root = document.documentElement
    window.addEventListener('pointermove', move, { passive: true })
    root.addEventListener('pointerleave', leave, { passive: true })
    return () => {
      window.removeEventListener('pointermove', move)
      root.removeEventListener('pointerleave', leave)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
  return ref
}
