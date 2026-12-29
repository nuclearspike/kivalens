import { useEffect, useState } from 'react'
import { useUtilsStore } from '../stores/utilsStore'
import { useI18n } from '../i18n'
import './AICallout.scss'

// A general AI "spotlight": a bouncing arrow + callout bubble that points at any
// element tagged with data-aikl="<target>". Driven by utilsStore.aiCallout.
// Fades after 30s or when clicked.
export default function AICallout() {
  const { t } = useI18n()
  const callout = useUtilsStore((s) => s.aiCallout)
  const clear = useUtilsStore((s) => s.clearCallout)
  const [pos, setPos] = useState<{
    callout: typeof callout; top: number; left: number; place: 'below' | 'above'
  } | null>(null)

  useEffect(() => {
    if (!callout) return
    const { target } = callout
    let el: HTMLElement | undefined

    const compute = () => {
      if (!el) return
      if (!el.isConnected || !el.getClientRects().length) {
        clear()
        return
      }
      const r = el.getBoundingClientRect()
      // Keep the hint clear of the floating chat on narrow screens.
      const panel = document.querySelector('.ask-kl-panel')?.getBoundingClientRect()
      const bottom = panel && r.right > panel.left ? panel.top : window.innerHeight
      const below = r.bottom + 96 < bottom && !(target === 'rss-copy' && r.top > 120)
      setPos({
        callout,
        top: below ? r.bottom + 8 : r.top - 8,
        left: Math.min(Math.max(r.left + r.width / 2, 130), window.innerWidth - 130),
        place: below ? 'below' : 'above',
      })
    }

    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(compute)
    // Search and its tab can mount after the chat events. Skip hidden
    // copies of the same field, including those on inactive tabs.
    const pointWhenReady = () => {
      el = Array.from(document.querySelectorAll<HTMLElement>('[data-aikl]'))
        .find(row => row.dataset.aikl === target && row.getClientRects().length > 0)
      if (!el) return
      observer.disconnect()
      resize?.observe(el)
      el.scrollIntoView?.(target.startsWith('crit-')
        ? { block: 'center', behavior: 'instant' }
        : { block: 'nearest', behavior: 'smooth' })
      compute()
      window.addEventListener('scroll', compute, true)
      window.addEventListener('resize', compute)
    }
    const observer = new MutationObserver(pointWhenReady)
    pointWhenReady()
    if (!el) observer.observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'data-aikl'],
    })
    const timer = window.setTimeout(clear, 30000)
    return () => {
      observer.disconnect()
      resize?.disconnect()
      window.removeEventListener('scroll', compute, true)
      window.removeEventListener('resize', compute)
      window.clearTimeout(timer)
    }
  }, [callout, clear])

  if (!callout || pos?.callout !== callout) return null
  return (
    <div
      className="ai-callout"
      data-place={pos.place}
      data-target={callout.target}
      style={{ top: pos.top, left: pos.left }}
      onClick={clear}
      role="button"
      tabIndex={0}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
          e.preventDefault()
          clear()
        }
      }}
      aria-label={t('dismiss_hint')}
    >
      <div className="ai-callout-arrow" aria-hidden="true">
        {pos.place === 'below' ? '▲' : '▼'}
      </div>
      <div className="ai-callout-bubble">{callout.message}</div>
    </div>
  )
}
