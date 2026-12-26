import { useCallback, useLayoutEffect, useRef, type PointerEvent } from 'react'

interface Swipe {
  panel: HTMLElement
  pointerId: number
  x: number
  y: number
  dragging: boolean
}

// The browser owns vertical scroll and pinch zoom. Take the pointer only
// after a clear rightward move, so a tap still reaches the original control.
export function useLoanSwipe(loanId: number | null, close: () => void) {
  const swipe = useRef<Swipe | null>(null)
  const reset = useCallback(() => {
    const current = swipe.current
    if (current?.dragging) {
      current.panel.style.removeProperty('transition')
      current.panel.style.removeProperty('transform')
    }
    swipe.current = null
  }, [])

  // A new loan, browser navigation or a switch to desktop ends a drag.
  useLayoutEffect(() => reset, [loanId, reset])
  if (!loanId) return

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.pointerType !== 'touch') return
      reset()
      const target = event.target as Element
      if (!event.isPrimary || !event.currentTarget.contains(target) ||
          target.closest('input, textarea, select, [contenteditable="true"], [role="slider"]') ||
          document.querySelector('[aria-modal="true"]')) return
      swipe.current = {
        panel: event.currentTarget, pointerId: event.pointerId,
        x: event.clientX, y: event.clientY, dragging: false,
      }
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const start = swipe.current
      if (!start || event.pointerId !== start.pointerId) return
      const dx = event.clientX - start.x
      const dy = Math.abs(event.clientY - start.y)
      if (!start.dragging) {
        if (Math.max(Math.abs(dx), dy) < 10) return
        if (dx <= dy * 1.5) return reset()
        start.dragging = true
        start.panel.setPointerCapture(event.pointerId)
        start.panel.style.transition = 'none'
      }
      start.panel.style.transform = `translateX(${Math.max(0, dx)}px)`
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const start = swipe.current
      if (!start || event.pointerId !== start.pointerId) return
      const dx = event.clientX - start.x
      const dy = Math.abs(event.clientY - start.y)
      // A phone in landscape should not require a much longer swipe.
      const threshold = Math.min(100, start.panel.clientWidth * 0.22)
      reset()
      if (start.dragging && dx >= threshold && dx > dy * 1.5) close()
    },
    onPointerCancel: reset,
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      // The original child loses its implicit capture when the panel takes it.
      if (event.target === event.currentTarget) reset()
    },
  }
}
