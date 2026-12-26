import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { cardHeight, defaultCard, detailLabels, maxCardHeight, minimumHeight,
  visibleDetails, type CardTemplate, type Detail } from '../lib/resultLayout'
import { listGrid } from '../lib/listGrid'
import type { KivaLoan } from '../types'
import { Button, Form } from '../ui'
import LayoutEditor from './LayoutEditor'
import ResultCard from './ResultCard'

interface Props {
  compare: boolean
  loans: KivaLoan[]
  resultWidth: number
  initial?: CardTemplate
  onSave: (card: CardTemplate) => boolean
  onClose: () => void
}

export default function CardDesigner({ compare, loans, resultWidth, initial, onSave, onClose }: Props) {
  const { t, number } = useI18n()
  const [draft, setDraft] = useState(initial ?? defaultCard)
  const [failed, setFailed] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(resultWidth)
  const drag = useRef<{ y: number; height: number } | null>(null)
  const title = useId()
  const hint = useId()
  const fields = draft.order.map(key => ({ key, label: t(detailLabels[key as Detail]), active: false }))
  const empty = !visibleDetails(draft).length
  const height = cardHeight(draft, compare)
  const heightText = t('result_height_value', { height: number(height) })
  const min = minimumHeight(draft, compare)
  const { columns } = listGrid(width, draft.columns, height, 8)

  useLayoutEffect(() => {
    const el = dialog.current!
    const area = frame.current!
    el.showModal()
    heading.current?.focus({ preventScroll: true })
    const measure = () => setWidth(area.clientWidth)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(area)
    return () => { observer.disconnect(); el.close() }
  }, [])

  function resize(px: number) {
    setDraft({ ...draft, height: Math.min(maxCardHeight, Math.max(min, Math.round(px / 4) * 4)) })
  }

  return createPortal(
    <dialog className="kl-card-designer" ref={dialog} aria-labelledby={title}
      onCancel={event => { event.preventDefault(); onClose() }}>
      <header>
        <h2 id={title} ref={heading} tabIndex={-1}>{t('result_design')}</h2>
        <p id={hint}>{t('result_hint')}</p>
      </header>
      <div className="kl-design-body">
        <div className="kl-design-preview">
          <div className="kl-design-settings">
            <label>{t('result_columns')}
              <Form.Select size="sm" value={draft.columns}
                onChange={e => setDraft({ ...draft, columns: e.target.value === '2' ? 2 : 1 })}>
                <option value="1">{number(1)}</option>
                <option value="2">{number(2)}</option>
              </Form.Select>
            </label>
            <label>{t('result_photo')}
              <Form.Select size="sm" value={draft.photo}
                onChange={e => setDraft({ ...draft, photo: e.target.value as CardTemplate['photo'] })}>
                <option value="left">{t('result_left')}</option>
                <option value="top">{t('result_top')}</option>
                <option value="cover">{t('result_cover')}</option>
                <option value="none">{t('result_no_photo')}</option>
              </Form.Select>
            </label>
          </div>
          <label className="kl-card-height">
            <span>{t('result_height')}</span><output>{heightText}</output>
            <input type="range" min={min} max={maxCardHeight} step={4} value={height}
              aria-label={t('result_height')} aria-valuetext={heightText} onChange={e => resize(e.target.valueAsNumber)} />
          </label>
          <div className="kl-design-canvas">
            <h3>{t('result_preview')}</h3>
            <div className="kl-design-frame" ref={frame} style={{ maxWidth: resultWidth,
              gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))' }}>
              {loans.slice(0, columns).map(loan =>
                <div className="kl-card-preview" key={loan.id} data-compare={compare} style={{ height }}>
                  <ResultCard loan={loan} card={draft} />
                </div>)}
            </div>
            {/* Direct manipulation of the same height as the keyboard-accessible range. */}
            <div className="kl-resize-edge" aria-hidden="true"
              onPointerDown={e => {
                if (!e.isPrimary || e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { y: e.clientY, height }
              }}
              onPointerMove={e => {
                if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
                  resize(drag.current.height + e.clientY - drag.current.y)
                }
              }}
              onLostPointerCapture={() => { drag.current = null }} />
          </div>
        </div>
        <LayoutEditor group="results" title={t('result_fields')} hint={hint}
          fields={fields} layout={draft} onChange={next => setDraft({ ...draft, ...next })} />
      </div>
      <footer>
        {(empty || failed) && <p role="alert">{t(empty ? 'result_empty' : 'layout_save_failed')}</p>}
        <button type="button" className="kl-link-button" onClick={() => setDraft(defaultCard)}>{t('layout_defaults')}</button>
        <Button variant="outline-secondary" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" disabled={empty} onClick={() => {
          if (onSave(draft)) onClose()
          else setFailed(true)
        }}>{t('layout_save')}</Button>
      </footer>
    </dialog>,
    document.body,
  )
}
