import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { useI18n } from '../i18n'
import { moveField, type LayoutPreference } from '../lib/criteriaLayout'

export interface LayoutField {
  key: string
  label: string
  active?: boolean
  // Keep configured rows accessible while a dependency loads or a mode holds a value.
  required?: boolean
}

interface Drag {
  pointer: number
  key: string
  start: number
  y: number
  frame: number
}

function dropIndex(list: HTMLOListElement, from: number, y: number) {
  const rows = Array.from(list.children)
  const below = rows.findIndex(el => {
    const rect = el.getBoundingClientRect()
    return y < rect.top + rect.height / 2
  })
  const slot = below < 0 ? rows.length : below
  return slot > from ? slot - 1 : slot
}

export default function LayoutEditor({ fields, layout, onChange }: {
  fields: LayoutField[]
  layout: LayoutPreference
  onChange: (next: LayoutPreference) => void
}) {
  const { t, number } = useI18n()
  const list = useRef<HTMLOListElement>(null)
  const drag = useRef<Drag | null>(null)
  const skipClick = useRef(false)
  const [drop, setDrop] = useState<{ from: number; to: number }>()
  const [tools, setTools] = useState<string>()
  const [message, setMessage] = useState('')
  const hint = useId()

  useEffect(() => () => {
    if (drag.current?.frame) cancelAnimationFrame(drag.current.frame)
  }, [])

  const move = (from: number, to: number) => {
    const next = moveField(layout, fields.map(f => f.key), from, to)
    if (next === layout) return
    onChange(next)
    setMessage(t('layout_position', { name: fields[from].label, position: number(to + 1), total: number(fields.length) }))
    requestAnimationFrame(() => {
      const handle = list.current?.children[to]?.querySelector<HTMLElement>('.kl-layout-grip')
      handle?.focus({ preventScroll: true })
      handle?.scrollIntoView?.({ block: 'nearest' })
    })
  }

  // Only the handle captures a pointer. The rest of the row scrolls normally
  // on touch screens. Keep the actual order stable until the pointer lifts.
  const start = (event: PointerEvent<HTMLButtonElement>, key: string) => {
    if (!event.isPrimary || event.button !== 0) return
    skipClick.current = false
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { key, pointer: event.pointerId, start: event.clientY, y: event.clientY, frame: 0 }
  }
  const track = (event: PointerEvent<HTMLButtonElement>, from: number) => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    d.y = event.clientY
    if (d.frame || Math.abs(d.y - d.start) < 4) return
    const scroller = list.current?.closest('.kl-search-criteria-col')
    const update = () => {
      if (drag.current !== d || !list.current) return
      const box = scroller?.getBoundingClientRect()
      const top = Math.max(box?.top ?? 0, 0)
      const bottom = Math.min(box?.bottom ?? innerHeight, innerHeight)
      const speed = d.y < top + 36 ? -9 : d.y > bottom - 64 ? 9 : 0
      if (speed) {
        const before = scroller?.scrollTop
        scroller?.scrollBy(0, speed)
        if (scroller?.scrollTop === before) window.scrollBy(0, speed)
      }
      const to = dropIndex(list.current, from, d.y)
      setDrop(old => old?.from === from && old.to === to ? old : { from, to })
      d.frame = requestAnimationFrame(update)
    }
    update()
  }
  const finish = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    drag.current = null
    if (d.frame) {
      cancelAnimationFrame(d.frame)
      setDrop(undefined)
      skipClick.current = true
      if (commit && list.current) {
        const from = fields.findIndex(f => f.key === d.key)
        move(from, dropIndex(list.current, from, event.clientY))
      }
    }
  }

  return <div className="kl-layout-editor">
    <p id={hint}>{t('layout_hint')}</p>
    <div className="kl-layout-heading">{t('layout_always')}</div>
    <ol ref={list} className="kl-layout-list">
      {fields.map(({ key, label, active }, i) => {
        const hidden = layout.hidden.includes(key)
        const line = drop?.to === i && drop.from !== i ? drop.from > i ? 'before' : 'after' : undefined
        return <li key={key} data-field={key} data-active={active} data-drag={drop?.from === i} data-drop={line}>
          <button type="button" className="kl-layout-grip" aria-label={t('layout_move', { name: label })}
            aria-describedby={hint} aria-expanded={tools === key} aria-keyshortcuts="ArrowUp ArrowDown Home End"
            onPointerDown={e => start(e, key)} onPointerMove={e => track(e, i)}
            onPointerUp={e => finish(e, true)} onPointerCancel={e => finish(e, false)}
            onLostPointerCapture={e => finish(e, false)}
            onClick={e => {
              if (e.detail && skipClick.current) { skipClick.current = false; return }
              setTools(tools === key ? undefined : key)
            }}
            onKeyDown={e => {
              const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 :
                e.key === 'Home' ? 0 : e.key === 'End' ? fields.length - 1 : undefined
              if (to !== undefined) { e.preventDefault(); move(i, to) }
              if (e.key === 'Escape' && tools === key) { e.stopPropagation(); setTools(undefined) }
            }}>
            <svg width="14" height="20" viewBox="0 0 14 20" fill="currentColor" aria-hidden="true">
              {[4, 10].map(x => [4, 10, 16].map(y => <circle key={x * 20 + y} cx={x} cy={y} r="1.6" />))}
            </svg>
          </button>
          <label>
            <input type="checkbox" checked={!hidden} onChange={() => onChange({ ...layout,
              hidden: hidden ? layout.hidden.filter(k => k !== key) : [...layout.hidden, key],
            })} />
            <span>{label}</span>
          </label>
          {active && <small>{t('active')}</small>}
          {tools === key && <div className="kl-layout-steps">
            <button type="button" aria-label={t('layout_up')} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
            <button type="button" aria-label={t('layout_down')} disabled={i === fields.length - 1} onClick={() => move(i, i + 1)}>↓</button>
          </div>}
        </li>
      })}
    </ol>
    <span className="visually-hidden" role="status">{message}</span>
  </div>
}
