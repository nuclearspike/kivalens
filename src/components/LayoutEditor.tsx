import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { useI18n } from '../i18n'
import { moveField, type CriteriaGroup, type LayoutPreference } from '../lib/criteriaLayout'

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
  startX: number
  startY: number
  x: number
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

// The handle owns pointer capture even over a different column. Hit-test the
// visible element under the pointer, including on phones where lists stack.
function overList(list: HTMLOListElement, x: number, y: number) {
  return list.contains(document.elementFromPoint(x, y))
}

export default function LayoutEditor({ group, title, hint, fields, layout, onChange }: {
  group: CriteriaGroup
  title: string
  hint: string
  fields: LayoutField[]
  layout: LayoutPreference
  onChange: (next: LayoutPreference) => void
}) {
  const { t, number } = useI18n()
  const list = useRef<HTMLOListElement>(null)
  const drag = useRef<Drag | null>(null)
  const movedHandle = useRef<HTMLElement | null>(null)
  const skipClick = useRef(false)
  const [drop, setDrop] = useState<{ from: number; to: number }>()
  const [tools, setTools] = useState<string>()
  const [message, setMessage] = useState('')
  const titleId = useId()
  const countId = useId()
  const checked = fields.filter(f => !layout.hidden.includes(f.key)).length
  const allChecked = checked === fields.length

  const setAll = (show: boolean) => {
    // Preserve the saved choices for conditional fields absent from this column.
    const hidden = new Set(layout.hidden)
    for (const { key } of fields) {
      if (show) hidden.delete(key)
      else hidden.add(key)
    }
    onChange({ ...layout, hidden: [...hidden] })
  }

  useEffect(() => () => {
    if (drag.current?.frame) cancelAnimationFrame(drag.current.frame)
  }, [])

  // Restore focus as soon as React commits the new order. A later animation
  // frame could steal the next keystroke from a different section.
  useLayoutEffect(() => {
    const handle = movedHandle.current
    movedHandle.current = null
    handle?.focus({ preventScroll: true })
    handle?.scrollIntoView?.({ block: 'nearest' })
  }, [layout.order])

  const move = (from: number, to: number) => {
    const next = moveField(layout, fields.map(f => f.key), from, to)
    if (next === layout) return
    movedHandle.current = list.current?.children[from]?.querySelector<HTMLElement>('.kl-layout-grip') ?? null
    onChange(next)
    setMessage(t('layout_position', { name: fields[from].label, position: number(to + 1), total: number(fields.length) }))
  }

  // Only the handle captures a pointer. The rest of the row scrolls normally
  // on touch screens. Keep the actual order stable until the pointer lifts.
  const start = (event: PointerEvent<HTMLButtonElement>, key: string) => {
    if (!event.isPrimary || event.button !== 0) return
    skipClick.current = false
    event.currentTarget.setPointerCapture(event.pointerId)
    const { clientX: x, clientY: y } = event
    drag.current = { key, pointer: event.pointerId, startX: x, startY: y, x, y, frame: 0 }
  }
  const track = (event: PointerEvent<HTMLButtonElement>, from: number) => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    d.x = event.clientX
    d.y = event.clientY
    if (d.frame || Math.hypot(d.x - d.startX, d.y - d.startY) < 4) return
    const update = () => {
      if (drag.current !== d || !list.current) return
      const source = list.current
      d.frame = requestAnimationFrame(update)
      if (!overList(source, d.x, d.y)) {
        setDrop(old => old?.to === -1 ? old : { from, to: -1 })
        return
      }
      const scroller = [source, source.closest('.kl-layout-columns'), source.closest('.kl-layout-workspace')]
        .find(el => el && el.scrollHeight > el.clientHeight)
      if (scroller) {
        const box = scroller.getBoundingClientRect()
        const speed = d.y < box.top + 36 ? -9 : d.y > box.bottom - 36 ? 9 : 0
        if (speed) scroller.scrollBy(0, speed)
      }
      const to = dropIndex(source, from, d.y)
      setDrop(old => old?.from === from && old.to === to ? old : { from, to })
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
      if (commit && list.current && overList(list.current, event.clientX, event.clientY)) {
        const from = fields.findIndex(f => f.key === d.key)
        move(from, dropIndex(list.current, from, event.clientY))
      }
    }
  }

  return <section className="kl-layout-editor" data-group={group} aria-labelledby={titleId}>
    <div className="kl-layout-heading">
      <div>
        <h3 id={titleId}>{title}</h3>
        <span id={countId}>{t('layout_always')} <strong>{number(checked)} / {number(fields.length)}</strong></span>
      </div>
      <label>
        <input type="checkbox" aria-describedby={`${titleId} ${countId}`} checked={allChecked}
          ref={input => { if (input) input.indeterminate = checked > 0 && !allChecked }}
          onChange={event => setAll(event.currentTarget.checked)} />
        {t('select_all')}
      </label>
    </div>
    <ol ref={list} className="kl-layout-list" data-outside={drop?.to === -1} aria-labelledby={titleId}>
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
              if (e.key === 'Escape' && (tools === key || drag.current)) {
                e.preventDefault()
                e.stopPropagation()
                if (drag.current) cancelAnimationFrame(drag.current.frame)
                drag.current = null
                setDrop(undefined)
                setTools(undefined)
              }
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
  </section>
}
