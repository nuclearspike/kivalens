import { createContext, useContext, useId, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { DEFAULT_LAYOUT, RequestedCriterion, orderedFields, readLayout, saveLayout, type CriteriaGroup, type Layout, type LayoutPreference } from '../lib/criteriaLayout'
import { useUtilsStore } from '../stores'
import { Button } from '../ui'
import LayoutEditor, { type LayoutField } from './LayoutEditor'

const Context = createContext<{
  saved: Layout
  draft: Layout | null
  change: (group: CriteriaGroup, tab: LayoutPreference) => void
} | null>(null)

// The editor spans tab changes. Neither a draft nor Save writes a search.
export function CriteriaLayout({ tab, children }: { tab: string; children: (editing: boolean) => ReactNode }) {
  const { t } = useI18n()
  const [saved, setSaved] = useState(readLayout)
  const [draft, setDraft] = useState<Layout | null>(null)
  const [failed, setFailed] = useState(false)
  const open = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const close = () => {
    setFailed(false)
    setDraft(null)
    requestAnimationFrame(() => open.current?.focus())
  }
  const change = (group: CriteriaGroup, layout: LayoutPreference) =>
    setDraft(prev => prev && { ...prev, [group]: layout })
  return <Context.Provider value={{ saved, draft, change }}>
    <div className={draft ? 'kl-layout-shell is-editing' : 'kl-layout-shell'}
      onKeyDown={e => {
        if (draft && e.key === 'Escape') { e.preventDefault(); close() }
      }}>
      {draft ? <h3 className="kl-layout-title" ref={heading} tabIndex={-1}>{t('layout_title')}</h3> :
        tab !== 'rss' && <button type="button" className="kl-customize kl-link-button" ref={open}
          onClick={() => {
            setDraft(saved)
            requestAnimationFrame(() => heading.current?.focus())
          }}>
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M1 4h3m4 0h7M1 12h7m4 0h3" /><circle cx="6" cy="4" r="2" /><circle cx="10" cy="12" r="2" />
          </svg>
          {t('layout_customize')}
        </button>}
      {children(!!draft)}
      {draft && <div className="kl-layout-actions">
        {failed && <p role="alert">{t('layout_save_failed')}</p>}
        <button type="button" className="kl-link-button" onClick={() => setDraft({})}>{t('layout_defaults')}</button>
        <Button size="sm" variant="outline-secondary" onClick={close}>{t('cancel')}</Button>
        <Button size="sm" variant="primary" onClick={() => {
          if (!saveLayout(draft)) { setFailed(true); return }
          setSaved(draft)
          close()
        }}>{t('layout_save')}</Button>
      </div>}
    </div>
  </Context.Provider>
}

export interface CriterionRow extends LayoutField {
  control: ReactNode
}

export function CriteriaRows({ group, rows, renderRows = items => items.map(item => item.control) }: {
  group: CriteriaGroup
  rows: CriterionRow[]
  renderRows?: (rows: CriterionRow[], extra: boolean) => ReactNode
}) {
  const { t, number } = useI18n()
  const context = useContext(Context)
  const requested = useContext(RequestedCriterion)
  const id = useId()
  const [focus, setFocus] = useState<string>()
  const [extra, setExtra] = useState<{ layout: LayoutPreference; keys: string[] }>()
  const callout = useUtilsStore(s => s.aiCallout)
  const saved = context?.saved[group] ?? DEFAULT_LAYOUT
  const draft = context?.draft?.[group] ?? DEFAULT_LAYOUT
  const ordered = orderedFields(rows, saved.order)
  const hidden = ordered.filter(f => saved.hidden.includes(f.key) && !f.active && !f.required &&
    focus !== f.key && requested !== f.key && callout?.target !== 'crit-' + f.key)
  // Keep an expanded list stable as someone changes a value. On collapse,
  // every filter now in use returns to its place in the main list.
  const additional = extra?.layout === saved ? ordered.filter(f => extra.keys.includes(f.key)) : []
  const expanded = additional.length > 0
  const main = ordered.filter(f => !(expanded ? additional : hidden).includes(f))
  const focusedKey = (target: EventTarget | null) => target instanceof Element
    ? target.closest('[data-aikl^="crit-"]')?.getAttribute('data-aikl')?.slice(5) : undefined

  return <>
    {context?.draft && <LayoutEditor fields={orderedFields(rows, draft.order)} layout={draft}
      onChange={layout => context.change(group, layout)} />}
    {/* Keep text drafts and portfolio reads alive while the editor is open. */}
    <div hidden={!!context?.draft} className="kl-criterion-rows"
      onFocusCapture={e => setFocus(focusedKey(e.target))}
      onBlurCapture={e => setFocus(focusedKey(e.relatedTarget))}>
      {renderRows(main, false)}
      {(expanded || hidden.length > 0) && <button type="button" className="kl-layout-more kl-link-button"
        aria-expanded={expanded} aria-controls={id}
        onClick={() => setExtra(expanded ? undefined : { layout: saved, keys: hidden.map(f => f.key) })}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M4 2l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
        {expanded ? t('layout_less') : t('layout_more', { count: number(hidden.length) })}
      </button>}
      <div id={id} hidden={!expanded}>{expanded && renderRows(additional, true)}</div>
    </div>
  </>
}
