import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import {
  LayoutContext, RequestedCriterion, orderedFields, tabLayout, useSearchLayout,
  type CriteriaGroup, type Layout, type LayoutChoice, type LayoutController, type LayoutPreference, type LayoutSettings,
} from '../lib/criteriaLayout'
import { useUtilsStore } from '../stores'
import { Button } from '../ui'
import LayoutEditor, { type LayoutField } from './LayoutEditor'

const Editor = createContext<{
  title: string
  hint: string
  draft: Layout
  change: (group: CriteriaGroup, layout: LayoutPreference) => void
  trackActive: (group: CriteriaGroup, layout: LayoutPreference, fields: LayoutField[]) => void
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

// The native dialog puts the whole search behind the editor and confines focus.
// Keep the original tab mounted, including its text drafts and portfolio reads.
function LayoutDialog({ panels, layout }: { panels: Panel[]; layout: LayoutController }) {
  const { saved, settings, apply, close: onClose } = layout
  const { t } = useI18n()
  const [draft, setDraft] = useState(saved)
  const activeChanges = useRef<Layout>({})
  const [matchesActive, setMatchesActive] = useState(false)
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

  // Each section knows which fields actually apply, including fields that
  // depend on the partner mode or on portfolio data. Only change checkboxes.
  const trackActive = (group: CriteriaGroup, current: LayoutPreference, fields: LayoutField[]) => {
    const changes = activeChanges.current
    const hidden = new Set(current.hidden)
    let changed = false
    for (const { key, active } of fields) {
      const visible = !hidden.has(key)
      if (visible === !!active) continue
      changed = true
      if (active) hidden.delete(key)
      else hidden.add(key)
    }
    if (changed) changes[group] = { order: current.order, hidden: [...hidden] }
    else delete changes[group]
    setMatchesActive(Object.keys(changes).length === 0)
  }
  const change = (group: CriteriaGroup, layout: LayoutPreference) =>
    setDraft(prev => ({ ...prev, [group]: layout }))
  return createPortal(
    <dialog className="kl-layout-dialog" ref={dialog} aria-labelledby={titleId} aria-describedby={hint}
      aria-modal="true" onCancel={e => { e.preventDefault(); onClose() }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); onClose() }
      }}>
      <div className="kl-layout-workspace">
        <header className="kl-layout-intro">
          <h2 id={titleId} ref={heading} tabIndex={-1}><Sliders />{t('layout_title')}</h2>
          <p id={hint}>{t('layout_hint')}</p>
        </header>
        <div className="kl-layout-columns">
          {panels.map(panel => (
            <Editor.Provider key={panel.key} value={{ title: panel.title, hint, draft, change, trackActive }}>
              {panel.content}
            </Editor.Provider>
          ))}
        </div>
      </div>
      <div className="kl-layout-actions">
        {failed && <p role="alert">{t('layout_save_failed')}</p>}
        <Button variant="outline-success" disabled={matchesActive} aria-current={matchesActive}
          onClick={() => setDraft({ ...draft, ...activeChanges.current })}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d={matchesActive ? 'M2 8l4 4 8-9' : 'M2 3h12L9 9v4l-2 1V9z'} />
          </svg>
          {t('layout_active_only')}
        </Button>
        <button type="button" className="kl-link-button" onClick={() => setDraft({})}>{t('layout_defaults')}</button>
        <Button variant="outline-secondary" onClick={() => onClose()}>{t('cancel')}</Button>
        <Button variant="primary" onClick={() => {
          if (draft !== saved) {
            const next: LayoutSettings = Object.keys(draft).length
              ? { choice: 'custom', custom: draft }
              : { ...settings, choice: 'all' }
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
      {tab !== 'rss' && <button type="button" className="kl-customize kl-link-button"
        aria-haspopup="dialog" onClick={e => layout.open(e.currentTarget)}>
        <Sliders />{t('layout_customize')}
      </button>}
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
  useLayoutEffect(() => {
    if (editor && layout) editor.trackActive(group, layout, rows)
  }, [editor, group, layout, rows])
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
  const layout = useContext(LayoutContext)?.saved ?? allCriteria
  const saved = tabLayout(layout, group, rows)
  const ordered = orderedFields(rows, saved.order)
  const hidden = ordered.filter(f => saved.hidden.includes(f.key) && !f.active && !f.required &&
    focus !== f.key && requested !== f.key && callout?.target !== 'crit-' + f.key)
  // Keep an expanded list stable as someone changes a value. On collapse,
  // every filter now in use returns to its place in the main list.
  const additional = extra?.layout === layout ? ordered.filter(f => extra.keys.includes(f.key)) : []
  const expanded = additional.length > 0
  const main = ordered.filter(f => !(expanded ? additional : hidden).includes(f))
  const focusedKey = (target: EventTarget | null) => target instanceof Element
    ? target.closest('[data-aikl^="crit-"]')?.getAttribute('data-aikl')?.slice(5) : undefined

  return (
    <div className="kl-criterion-rows"
      onFocusCapture={e => setFocus(focusedKey(e.target))}
      onBlurCapture={e => setFocus(focusedKey(e.relatedTarget))}>
      {renderRows(main, false)}
      {(expanded || hidden.length > 0) && <button type="button" className="kl-layout-more kl-link-button"
        aria-expanded={expanded} aria-controls={id}
        onClick={() => setExtra(expanded ? undefined : { layout, keys: hidden.map(f => f.key) })}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M4 2l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
        {expanded ? t('layout_less') : t('layout_more', { count: number(hidden.length) })}
      </button>}
      <div id={id} hidden={!expanded}>{expanded && renderRows(additional, true)}</div>
    </div>
  )
}
