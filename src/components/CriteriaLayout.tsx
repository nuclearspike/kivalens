import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { DEFAULT_LAYOUT, RequestedCriterion, orderedFields, readLayout, saveLayout, type CriteriaGroup, type Layout, type LayoutPreference } from '../lib/criteriaLayout'
import { useUtilsStore } from '../stores'
import { Button } from '../ui'
import LayoutEditor, { type LayoutField } from './LayoutEditor'

const SavedLayout = createContext<Layout>({})
const Editor = createContext<{
  title: string
  hint: string
  draft: Layout
  change: (group: CriteriaGroup, layout: LayoutPreference) => void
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

// The native dialog puts the whole search behind the editor and confines focus.
// Keep the original tab mounted, including its text drafts and portfolio reads.
function LayoutDialog({ panels, saved, onClose }: {
  panels: Panel[]
  saved: Layout
  onClose: (next?: Layout) => void
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(saved)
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
            <Editor.Provider key={panel.key} value={{ title: panel.title, hint, draft, change }}>
              {panel.content}
            </Editor.Provider>
          ))}
        </div>
      </div>
      <div className="kl-layout-actions">
        {failed && <p role="alert">{t('layout_save_failed')}</p>}
        <button type="button" className="kl-link-button" onClick={() => setDraft({})}>{t('layout_defaults')}</button>
        <Button variant="outline-secondary" onClick={() => onClose()}>{t('cancel')}</Button>
        <Button variant="primary" onClick={() => {
          if (!saveLayout(draft)) { setFailed(true); return }
          onClose(draft)
        }}>{t('layout_save')}</Button>
      </div>
    </dialog>,
    document.body,
  )
}

export function CriteriaLayout({ tab, panels, children }: { tab: string; panels: Panel[]; children: ReactNode }) {
  const { t } = useI18n()
  const [saved, setSaved] = useState(readLayout)
  const [editing, setEditing] = useState(false)
  const open = useRef<HTMLButtonElement>(null)
  const close = (next?: Layout) => {
    if (next) setSaved(next)
    setEditing(false)
    requestAnimationFrame(() => open.current?.focus({ preventScroll: true }))
  }
  return <SavedLayout.Provider value={saved}>
    <div className="kl-layout-shell">
      {tab !== 'rss' && <button type="button" className="kl-customize kl-link-button" ref={open}
        aria-haspopup="dialog" onClick={() => setEditing(true)}>
        <Sliders />{t('layout_customize')}
      </button>}
      {children}
    </div>
    {editing && <LayoutDialog panels={panels} saved={saved} onClose={close} />}
  </SavedLayout.Provider>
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
  if (!editor) return <SearchRows {...props} />
  const { group, rows } = props
  const layout = editor.draft[group] ?? DEFAULT_LAYOUT
  return <LayoutEditor group={group} title={editor.title} hint={editor.hint}
    fields={orderedFields(rows, layout.order)} layout={layout}
    onChange={next => editor.change(group, next)} />
}

function SearchRows({ group, rows, renderRows = items => items.map(item => item.control) }: RowProps) {
  const { t, number } = useI18n()
  const requested = useContext(RequestedCriterion)
  const id = useId()
  const [focus, setFocus] = useState<string>()
  const [extra, setExtra] = useState<{ layout: LayoutPreference; keys: string[] }>()
  const callout = useUtilsStore(s => s.aiCallout)
  const saved = useContext(SavedLayout)[group] ?? DEFAULT_LAYOUT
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

  return (
    <div className="kl-criterion-rows"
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
  )
}
