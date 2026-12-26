import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { Button } from '../ui'
import { orderedFields, type LayoutPreference } from '../lib/criteriaLayout'
import {
  allVisible, basicDesign, defaultDrawerMode, drawerKey, hasSelection, readDrawer, saveDrawer, visible,
  type DrawerDesign, type DrawerSettings, type DrawerTab,
} from '../lib/drawerLayout'
import LayoutEditor, { type LayoutField } from './LayoutEditor'
import ViewIcon from './ViewIcon'

export interface DrawerField extends LayoutField {
  content: ReactNode
  basic?: boolean
  duplicateOf?: string
}

export interface DrawerSection extends LayoutField {
  fields: DrawerField[]
  wrap?: (children: ReactNode) => ReactNode
  unavailable?: ReactNode
}

function DrawerDialog({ title, sections, initial, onSave, onClose }: {
  title: string
  sections: DrawerSection[]
  initial: DrawerDesign
  onSave: (design: DrawerDesign) => boolean
  onClose: () => void
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(initial)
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

  const empty = !hasSelection(sections, draft)
  const editor = (key: string, label: string, fields: LayoutField[]) => {
    const preference = draft[key] ?? allVisible
    const change = (next: LayoutPreference) => setDraft(prev => ({ ...prev, [key]: next }))
    return <LayoutEditor key={key} group={`drawer-${key}`} title={label} hint={hint}
      fields={orderedFields(fields, preference.order)} layout={preference} onChange={change} />
  }

  return createPortal(
    <dialog ref={dialog} className="kl-layout-dialog kl-drawer-dialog" aria-modal="true"
      aria-labelledby={titleId} aria-describedby={hint}
      onCancel={e => { e.preventDefault(); onClose() }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
      }}>
      <header className="kl-layout-intro">
        <h2 ref={heading} tabIndex={-1} id={titleId}><ViewIcon mode="custom" />{title}</h2>
        <button type="button" className="btn btn-light kl-drawer-close" aria-label={t('close')} title={t('close')} onClick={onClose}>
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M2 2l12 12M14 2L2 14" />
          </svg>
        </button>
      </header>
      <div className="kl-layout-workspace">
        <p id={hint}>{t('drawer_hint')}</p>
        <div className="kl-layout-columns">
          {editor('sections', t('drawer_sections'), sections)}
          {visible(sections, draft.sections).map(section =>
            section.fields.length > 1 && editor(section.key, section.label, section.fields))}
        </div>
      </div>
      <div className="kl-layout-actions">
        {(empty || failed) && <p role="alert">{t(empty ? 'result_empty' : 'layout_save_failed')}</p>}
        <button type="button" className="kl-link-button" onClick={() => setDraft(defaultDrawerMode() === 'basic' ? basicDesign(sections) : {})}>
          {t('layout_defaults')}
        </button>
        <Button variant="outline-secondary" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" disabled={empty} onClick={() => {
          if (onSave(draft)) onClose()
          else setFailed(true)
        }}>{t('layout_save')}</Button>
      </div>
    </dialog>,
    document.body,
  )
}

// The editor always lists conditional fields. The tab omits unavailable values,
// their headings and their space without changing any saved checks or order.
function Content({ sections, design }: { sections: DrawerSection[]; design: DrawerDesign }) {
  const { t } = useI18n()
  const shown = visible(sections, design.sections).flatMap(section => {
    const selected = visible(section.fields, design[section.key])
    if (!selected.length) return []
    const values = selected.filter(field => field.content != null && field.content !== false &&
      !selected.some(other => other.key === field.duplicateOf))
    if (!values.length && !section.unavailable) return []
    const nodes = values.map(field => <Fragment key={field.key}>{field.content}</Fragment>)
    return <div key={section.key} data-section={section.key}>
      {values.length ? (section.wrap ? section.wrap(nodes) : nodes) : section.unavailable}
    </div>
  })
  return <div className="kl-loan-summary kl-drawer-content">
    {shown.length ? shown : <p role="status">{t('drawer_no_values')}</p>}
  </div>
}

function ConfigurableTab({ tab, sections }: { tab: DrawerTab; sections: DrawerSection[] }) {
  const { t } = useI18n()
  const [settings, setSettings] = useState(() => readDrawer(tab))
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState(false)
  const customButton = useRef<HTMLButtonElement>(null)
  const title = t(tab === 'details' ? 'drawer_edit_details' : 'drawer_edit_partner')
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === drawerKey(tab) || e.key === null) setSettings(readDrawer(tab))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [tab])

  function apply(next: DrawerSettings) {
    if (!saveDrawer(tab, next)) return false
    setSettings(next)
    setFailed(false)
    return true
  }

  const design = settings.mode === 'basic' ? basicDesign(sections) : settings.mode === 'custom' ? settings.custom ?? {} : {}
  const labels = { basic: t('result_basic'), detailed: t('result_detailed'), custom: t('result_custom') }
  return <>
    <div role="group" aria-label={title} className="kl-drawer-modes">
      {(['basic', 'detailed', 'custom'] as const).map(mode => {
        const selected = settings.mode === mode
        const edit = mode === 'custom' && (!settings.custom || selected)
        return <button type="button" key={mode} aria-pressed={selected} aria-label={labels[mode]}
          ref={mode === 'custom' ? customButton : undefined} title={edit ? title : labels[mode]}
          aria-haspopup={edit ? 'dialog' : undefined} onClick={() => {
            if (edit) { setFailed(false); setEditing(true) }
            else {
              // Selecting the browser default also saves it for future visits.
              setFailed(!apply({ ...settings, mode }))
            }
          }}>
          <ViewIcon mode={mode} editing={selected && edit} />
          <span>{labels[mode]}</span>
        </button>
      })}
    </div>
    {failed && <p role="alert">{t('layout_choice_failed')}</p>}
    {editing && <DrawerDialog title={title} sections={sections} initial={design}
      onSave={custom => apply({ mode: 'custom', custom })}
      onClose={() => { setEditing(false); customButton.current?.focus({ preventScroll: true }) }} />}
    <Content sections={sections} design={design} />
  </>
}

// A standalone partner profile does not read the loan drawer's preferences.
export default function DrawerLayout({ tab, sections }: { tab?: DrawerTab; sections: DrawerSection[] }) {
  return tab ? <ConfigurableTab key={tab} tab={tab} sections={sections} /> : <Content sections={sections} design={{}} />
}
