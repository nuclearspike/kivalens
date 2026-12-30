import { createContext, Fragment, useContext, useId, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import {
  defaultLayoutChoice, LayoutContext, RequestedCriterion, orderedFields, setFieldChecks, tabLayout, useSearchLayout,
  type CriteriaGroup, type Layout, type LayoutChoice, type LayoutController, type LayoutPreference, type LayoutSettings,
} from '../lib/criteriaLayout'
import { useUtilsStore } from '../stores'
import { Button, Fields, Form, Popover } from '../ui'
import LayoutEditor, { type LayoutField } from './LayoutEditor'

const Editor = createContext<{
  title: string
  hint: string
  draft: Layout
  change: (group: CriteriaGroup, layout: LayoutPreference) => void
  register: (column: Column) => void
} | null>(null)

interface Panel {
  key: string
  title: string
  content: ReactNode
}

function Sliders() {
  return <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d="M1 4h3m4 0h7M1 12h7m4 0h3" /><circle cx="6" cy="4" r="2" /><circle cx="10" cy="12" r="2" />
  </svg>
}

export function FilterTextSize() {
  const { t } = useI18n()
  const { textSize, resize } = useSearchLayout()
  const [temporary, setTemporary] = useState(false)
  return <>
    <label className="kl-filter-size">
      <span>{t('filter_text_size')}</span>
      <Form.Select size="sm" value={textSize} onChange={e => setTemporary(!resize(e.target.value))}>
        <option value="auto">{t('filter_size_auto')}</option>
        <option value="standard">{t('filter_size_standard')}</option>
        <option value="large">{t('filter_size_large')}</option>
        <option value="extra-large">{t('filter_size_extra_large')}</option>
      </Form.Select>
    </label>
    {temporary && <p role="status">{t('filter_size_temporary')}</p>}
  </>
}

export function LayoutChoices() {
  const { t } = useI18n()
  const { settings, apply, open } = useSearchLayout()
  const [failed, setFailed] = useState(false)
  const name = useId()
  const choices: { id: LayoutChoice; label: string; detail: string }[] = [
    { id: 'all', label: t('layout_all'), detail: t('layout_all_detail') },
    { id: 'simple', label: t('layout_simple'), detail: t('layout_simple_detail') },
    { id: 'repayment', label: t('layout_repayment'), detail: t('layout_repayment_detail') },
    { id: 'purpose', label: t('layout_purpose'), detail: t('layout_purpose_detail') },
    { id: 'custom', label: t('layout_custom'), detail: t('layout_custom_detail') },
  ]
  return <div className="kl-layout-choices">
    <p className="kl-home-note">{t('layout_panel_hint')}</p>
    <div className="kl-layout-options" role="radiogroup" aria-label={t('layout_panel_title')}>
      {choices.map(({ id, label, detail }) => {
        if (id === 'custom' && !settings.custom) return null
        return <label key={id}>
          <input type="radio" name={name} value={id} checked={settings.choice === id}
            aria-label={label} aria-describedby={name + id}
            onChange={() => setFailed(!apply({ ...settings, choice: id }))} />
          <span><strong>{label}</strong><span id={name + id} className="kl-home-note">{detail}</span></span>
        </label>
      })}
    </div>
    {failed && <p role="alert">{t('layout_choice_failed')}</p>}
    <button type="button" className="kl-link-button" aria-haspopup="dialog"
      onClick={e => { setFailed(false); open(e.currentTarget) }}>
      <Sliders />{t('layout_edit')}
    </button>
  </div>
}

interface Column {
  group: CriteriaGroup
  title: string
  fields: LayoutField[]
}

interface DraftColumn extends Column {
  layout: LayoutPreference
}

function selectFields(draft: Layout, columns: DraftColumn[], checked: (field: LayoutField) => boolean) {
  let next = draft
  for (const { group, layout, fields } of columns) {
    const updated = setFieldChecks(layout, fields, checked)
    if (updated !== layout) next = { ...next, [group]: updated }
  }
  return next
}

// Both previews stay inside the native dialog's top layer.
function LayoutPreview({ id, message, children }: { id: string; message: string; children: ReactNode }) {
  const { t } = useI18n()
  return <Popover className="kl-layout-preview" role="tooltip" id={id}>
    <strong>{message}</strong>
    {children}
    <p>{t('layout_active_save', { save: t('layout_save') })}</p>
  </Popover>
}

// Prefer the space below all the topics so moving to the next row still works.
// In a tall, scrolling grid, use the roomier side of the individual button.
function positionTopicTip(tip: HTMLElement) {
  const button = tip.previousElementSibling!.getBoundingClientRect()
  const grid = tip.parentElement!.getBoundingClientRect()
  const edge = 8
  const center = button.left + button.width / 2
  // On phones the workspace ends above the fixed action buttons.
  const bottom = tip.closest('.kl-layout-workspace')!.getBoundingClientRect().bottom || window.innerHeight
  const fitsBelow = grid.bottom + tip.offsetHeight + edge <= bottom
  const above = !fitsBelow && button.top > bottom - button.bottom
  const anchor = above ? button.top : fitsBelow ? grid.bottom : button.bottom
  const space = above ? anchor : bottom - anchor
  tip.style.left = Math.max(edge, Math.min(center - tip.offsetWidth / 2, window.innerWidth - tip.offsetWidth - edge)) + 'px'
  tip.style.top = anchor + 'px'
  tip.style.setProperty('--topic-space', space - edge + 'px')
  tip.classList.toggle('kl-topic-above', above)
}

// Unlike the full layouts on the welcome panel, topics can be combined.
// Each field belongs to one topic, so clearing it leaves the others intact.
function LayoutTopics({ columns, onSelect, preview, onPreview }: {
  columns: DraftColumn[]
  onSelect: (members: DraftColumn[], checked: boolean) => void
  preview?: string
  onPreview: (id?: string) => void
}) {
  const { t, locale, number } = useI18n()
  const prefix = useId()
  const tip = useRef<HTMLDivElement>(null)
  const hovered = useRef<string | null>(null)
  useLayoutEffect(() => {
    const el = tip.current
    if (!el) return
    el.firstElementChild!.scrollTop = 0
    const place = (event?: Event) => {
      if (event?.target === el.firstElementChild) return
      positionTopicTip(el)
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [preview])

  const list = new Intl.ListFormat(locale, { type: 'unit' })
  const topics = [
    { label: t('layout_repayment'), keys: ['repayment_interval', 'currency_exchange_loss_liability', 'repaid_in',
      'partner_risk_rating', 'partner_arrears', 'loans_at_risk_rate', 'partner_default', 'currency_exchange_loss_rate'] },
    { label: t('layout_purpose'), keys: ['use', 'sector', 'activity', 'themes', 'tags', 'pb_sector', 'pb_activity'] },
    { label: t('religion'), keys: ['religion', 'secular_rating'] },
    { label: t('layout_social'), keys: ['social_performance', 'social_rating'] },
    { label: t('borrowers'), keys: ['name', 'borrower_count', 'percent_female', 'age', 'pb_gender'] },
    { label: t('location'), keys: ['region', 'country_code', 'pb_country', 'pb_region'] },
    { label: t('layout_funding'), keys: ['bonus_credit_eligibility', 'still_needed', 'loan_amount',
      'dollars_per_hour', 'percent_funded', 'expiring_in_days', 'disbursal_in_days'] },
    { label: t('layout_partner_profile'), keys: ['direct', 'partners', 'years_on_kiva', 'loans_posted',
      'fundraising_loan_count', 'pb_partner'] },
    { label: t('layout_partner_finances'), keys: ['charges_fees_and_interest', 'portfolio_yield', 'profit'] },
    { label: t('layout_results'), keys: ['sort', 'limit_to', 'limit_results', 'exclude_portfolio_loans'] },
  ]

  return <div className="kl-layout-topics" role="group" aria-label={t('layout_topics')} onMouseLeave={() => onPreview()}>
    {topics.map(({ label, keys }) => {
      const members = columns.map(column => ({
        ...column, fields: column.fields.filter(f => keys.includes(f.key)),
      })).filter(column => column.fields.length)
      if (!members.length) return null
      const id = prefix + keys[0]
      const byState = (hidden: boolean) => members.map(({ group, title, fields, layout }) => ({
        group, title, labels: orderedFields(fields.filter(f => layout.hidden.includes(f.key) === hidden), layout.order)
          .map(f => f.label),
      })).filter(row => row.labels.length)
      const checked = byState(false)
      const unchecked = byState(true)
      const all = !unchecked.length
      const pressed = all || (checked.length ? 'mixed' : false)
      const action = all ? t('layout_clear_topic') : t('layout_select_topic')
      const details = (heading: string, rows: typeof checked) => (
        <div className="kl-topic-fields">
          <dl><dt>{heading}</dt><dd>{number(rows.reduce((sum, row) => sum + row.labels.length, 0))}</dd></dl>
          {rows.map(({ group, title, labels }) => (
            <div key={group}>
              <b>{title}</b> · {list.formatToParts(labels).map(({ type, value }, index) =>
                type === 'element' ? <span key={index}>{value}</span> : value)}
            </div>
          ))}
        </div>
      )
      return <Fragment key={id}>
        <button type="button" aria-pressed={pressed} aria-describedby={id}
          onMouseMove={() => {
            // Keyboard scrolling can fire mouseenter under a stationary pointer.
            // Wait for an actual move and keep Escape effective until the pointer leaves.
            if (hovered.current === id) return
            hovered.current = id
            onPreview(id)
          }}
          onMouseLeave={() => { hovered.current = null }}
          onFocus={() => onPreview(id)} onBlur={() => onPreview()}
          onKeyDown={event => {
            // Read long translations without leaving the button or changing the draft.
            const card = tip.current?.firstElementChild
            if (preview !== id || !card || card.scrollHeight <= card.clientHeight) return
            if (event.key !== 'PageDown' && event.key !== 'PageUp') return
            event.preventDefault()
            card.scrollTop += (event.key === 'PageDown' ? 1 : -1) * card.clientHeight * 0.8
          }}
          onClick={() => { onPreview(); onSelect(members, !all) }}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {all ? <path d="M2 8l4 4 8-9" /> : <>
              <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="2" strokeWidth="1.4" />
              {pressed === 'mixed' && <path d="M5 8h6" />}
            </>}
          </svg>
          {label}
        </button>
        <div className="kl-topic-tip" hidden={preview !== id} ref={preview === id ? tip : undefined}>
          <LayoutPreview id={id} message={action}>
            {all ? details(t('layout_active_uncheck'), checked) : details(t('layout_active_check'), unchecked)}
            {pressed === 'mixed' && details(t('layout_topic_checked'), checked)}
          </LayoutPreview>
        </div>
      </Fragment>
    })}
  </div>
}

function ActivePreview({ columns, matched, id }: { columns: DraftColumn[]; matched: boolean; id: string }) {
  const { t, number } = useI18n()
  let check = 0, uncheck = 0, total = 0
  for (const { fields, layout } of columns) {
    for (const field of fields) {
      const hidden = layout.hidden.includes(field.key)
      if (field.active) {
        total++
        if (hidden) check++
      } else if (!hidden) uncheck++
    }
  }
  const message = matched
    ? (total ? t('layout_active_matched') : t('layout_active_cleared'))
    : (total ? t('layout_active_preview') : t('layout_active_empty'))
  return <LayoutPreview id={id} message={message}>
    {!matched && <dl>
      <dt>{t('layout_active_check')}</dt><dd>{number(check)}</dd>
      <dt>{t('layout_active_uncheck')}</dt><dd>{number(uncheck)}</dd>
      <dt>{t('layout_active_total')}</dt><dd>{number(total)}</dd>
    </dl>}
  </LayoutPreview>
}

// The native dialog puts the whole search behind the editor and confines focus.
// Keep the original tab mounted, including its text drafts and portfolio reads.
function LayoutDialog({ panels, layout }: { panels: Panel[]; layout: LayoutController }) {
  const { saved, settings, apply, close: onClose } = layout
  const { t } = useI18n()
  const [draft, setDraft] = useState(saved)
  const [preview, setPreview] = useState<string>()
  const previewId = useId()
  // Sections report which rows exist. The draft is the only source of check states.
  const [sections, register] = useReducer(
    (prev: Partial<Record<CriteriaGroup, Column>>, column: Column) => ({ ...prev, [column.group]: column }), {},
  )
  const [failed, setFailed] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const hint = useId()
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => el.close()
  }, [])

  const columns = Object.values(sections).map(column => ({
    ...column, layout: tabLayout(draft, column.group, column.fields),
  }))
  const activeOnly = selectFields(draft, columns, field => !!field.active)
  const matchesActive = activeOnly === draft
  const change = (group: CriteriaGroup, layout: LayoutPreference) =>
    setDraft(prev => ({ ...prev, [group]: layout }))
  return createPortal(
    <dialog className="kl-layout-dialog" ref={dialog} aria-labelledby={titleId} aria-describedby={hint}
      aria-modal="true" onCancel={e => { e.preventDefault(); onClose() }}
      onKeyDown={e => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        if (preview) setPreview(undefined)
        else onClose()
      }}>
      <div className="kl-layout-workspace">
        <header className="kl-layout-intro">
          <h2 id={titleId} ref={heading} tabIndex={-1}><Sliders />{t('layout_title')}</h2>
          <p id={hint}>{t('layout_hint')}</p>
        </header>
        <div className="kl-layout-columns">
          <LayoutTopics columns={columns} preview={preview} onPreview={setPreview}
            onSelect={(members, checked) => setDraft(selectFields(draft, members, () => checked))} />
          {panels.map(panel => (
            <Editor.Provider key={panel.key} value={{ title: panel.title, hint, draft, change, register }}>
              {panel.content}
            </Editor.Provider>
          ))}
        </div>
      </div>
      <div className="kl-layout-actions">
        {failed && <p role="alert">{t('layout_save_failed')}</p>}
        <div className="kl-active-only" onMouseEnter={() => setPreview(previewId)} onMouseLeave={() => setPreview(undefined)}
          onFocus={() => setPreview(previewId)} onBlur={() => setPreview(undefined)}
          tabIndex={matchesActive ? 0 : undefined} role={matchesActive ? 'group' : undefined}
          aria-label={matchesActive ? t('layout_active_only') : undefined} aria-describedby={matchesActive ? previewId : undefined}>
          <Button variant="outline-success" disabled={matchesActive} aria-current={matchesActive} aria-describedby={previewId}
            onClick={() => { setPreview(undefined); setDraft(activeOnly) }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d={matchesActive ? 'M2 8l4 4 8-9' : 'M2 3h12L9 9v4l-2 1V9z'} />
            </svg>
            {t('layout_active_only')}
          </Button>
          <div className="kl-active-tip" hidden={preview !== previewId}>
            <ActivePreview columns={columns} matched={matchesActive} id={previewId} />
          </div>
        </div>
        <button type="button" className="kl-link-button" onClick={() => setDraft(defaultLayoutChoice() === 'all' ? {} : { base: 'simple' })}>{t('layout_defaults')}</button>
        <Button variant="outline-secondary" onClick={() => onClose()}>{t('cancel')}</Button>
        <Button variant="primary" onClick={() => {
          if (draft !== saved) {
            const next: LayoutSettings = draft.loan || draft.partner || draft.portfolio
              ? { choice: 'custom', custom: draft }
              : { ...settings, choice: draft.base ?? 'all' }
            if (!apply(next)) { setFailed(true); return }
          }
          onClose()
        }}>{t('layout_save')}</Button>
      </div>
    </dialog>,
    document.body,
  )
}

export function CriteriaLayout({ tab, panels, children }: { tab: string; panels: Panel[]; children: ReactNode }) {
  const { t } = useI18n()
  const layout = useSearchLayout()
  return <LayoutContext.Provider value={layout}>
    <div className="kl-layout-shell">
      {/* Keep the tab strip in place when RSS has no fields to customize. */}
      <button type="button" className="kl-customize kl-link-button" style={{ visibility: tab === 'rss' ? 'hidden' : undefined }}
        aria-haspopup="dialog" onClick={e => layout.open(e.currentTarget)}>
        <Sliders />{t('layout_customize')}
      </button>
      {children}
    </div>
    {layout.editing && <LayoutDialog panels={panels} layout={layout} />}
  </LayoutContext.Provider>
}

export interface CriterionRow extends LayoutField {
  control: ReactNode
}

interface RowProps {
  group: CriteriaGroup
  rows: CriterionRow[]
  renderRows?: (rows: CriterionRow[], extra: boolean) => ReactNode
}

// Reuse the same row definitions in both places. The editor only mounts labels
// and layout controls, never a second set of search inputs.
export function CriteriaRows(props: RowProps) {
  const editor = useContext(Editor)
  const { group, rows } = props
  const layout = editor && tabLayout(editor.draft, group, rows)
  const register = editor?.register
  const title = editor?.title
  useLayoutEffect(() => {
    if (register && title) register({ group, title, fields: rows })
  }, [register, title, group, rows])
  if (!editor || !layout) return <SearchRows {...props} />
  return <LayoutEditor group={group} title={editor.title} hint={editor.hint}
    fields={orderedFields(rows, layout.order)} layout={layout}
    onChange={next => editor.change(group, next)} />
}

const allCriteria: Layout = {}

function SearchRows({ group, rows, renderRows = items => items.map(item => item.control) }: RowProps) {
  const { t, number } = useI18n()
  const requested = useContext(RequestedCriterion)
  const id = useId()
  const [focus, setFocus] = useState<string>()
  const [extra, setExtra] = useState<{ layout: Layout; keys: string[] }>()
  const callout = useUtilsStore(s => s.aiCallout)
  const controller = useContext(LayoutContext)
  const layout = controller?.saved ?? allCriteria
  const saved = tabLayout(layout, group, rows)
  const ordered = orderedFields(rows, saved.order)
  const hidden = ordered.filter(f => saved.hidden.includes(f.key) && !f.active && !f.required &&
    focus !== f.key && requested !== f.key && callout?.target !== 'crit-' + f.key)
  // Keep an expanded list stable as someone changes a value. On collapse,
  // every filter now in use returns to its place in the main list.
  const additional = extra?.layout === layout ? ordered.filter(f => extra.keys.includes(f.key)) : []
  const expanded = additional.length > 0
  const main = ordered.filter(f => !(expanded ? additional : hidden).includes(f))
  // Count what the lender sees, including active filters and expanded rows.
  const shortList = main.length + additional.length <= 12
  const focusedKey = (target: EventTarget | null) => target instanceof Element
    ? target.closest('[data-aikl^="crit-"]')?.getAttribute('data-aikl')?.slice(5) : undefined

  return (
    <Fields className="kl-criterion-rows" data-filter-size={controller?.textSize} data-short-list={shortList || undefined}
      onFocusCapture={e => setFocus(focusedKey(e.target))}
      onBlurCapture={e => setFocus(focusedKey(e.relatedTarget))}>
      {renderRows(main, false)}
      {(expanded || hidden.length > 0) && <button type="button" className="kl-layout-more"
        aria-expanded={expanded} aria-controls={id}
        onClick={() => setExtra(expanded ? undefined : { layout, keys: hidden.map(f => f.key) })}>
        <span>{expanded ? t('layout_less') : t('layout_more', { count: number(hidden.length) })}</span>
        <svg width="24" height="14" viewBox="0 0 24 14" aria-hidden="true">
          <path d="M3 2.5 12 11.5 21 2.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>}
      <div id={id} className={expanded ? 'kl-field-group' : undefined} hidden={!expanded}>
        {expanded && renderRows(additional, true)}
      </div>
    </Fields>
  )
}
