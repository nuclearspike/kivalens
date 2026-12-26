import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { useUtilsStore } from '../stores/utilsStore'
import { cardHeight, deleteDesign, hasDesign, readResultLayout, resultLayoutKey, saveDesign, saveResultLayout,
  type NamedLayout, type ResultLayout, type ResultMode } from '../lib/resultLayout'
import { showConfirm } from '../lib/dialog'
import ResultLayoutMenu from './ResultLayoutMenu'
import type { KivaLoan } from '../types'
import InfiniteList from './InfiniteList'
import LoanListItem from './LoanListItem'
import CardDesigner from './CardDesigner'

const modes = ['basic', 'detailed', 'custom'] as const

function ViewIcon({ mode }: { mode: ResultMode }) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="currentColor">
    {mode === 'basic' ? <path d="M2 2h7v7H2zm9 0h7v7h-7zM2 11h7v7H2zm9 0h7v7h-7z" />
      : mode === 'detailed' ? <path d="M1 3h5v6H1zm7 0h11v2H8zm0 4h8v2H8zM1 11h5v6H1zm7 0h11v2H8zm0 4h8v2H8z" />
      : <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <path d="M2 6h3m5 0h8M2 14h8m5 0h3" /><circle cx="7.5" cy="6" r="2.5" /><circle cx="12.5" cy="14" r="2.5" />
      </g>}
  </svg>
}

export default function LoanResults({ loans, compare }: { loans: KivaLoan[]; compare: boolean }) {
  const { t } = useI18n()
  const defaultMode = useUtilsStore(s => s.defaultResultMode)
  const firstName = t('layout_custom')
  const [layout, setLayout] = useState(() => readResultLayout(defaultMode, firstName))
  useEffect(() => {
    // A layout saved in another tab must survive our next change of view.
    function sync(event: StorageEvent) {
      if (event.key === resultLayoutKey || event.key === null) setLayout(readResultLayout(defaultMode, firstName))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [defaultMode, firstName])
  const [failed, setFailed] = useState(false)
  const [preview, setPreview] = useState<{ loans: KivaLoan[]; width: number; initial?: NamedLayout }>()
  const bar = useRef<HTMLDivElement>(null)
  const selected = layout.layouts.find(item => item.name === layout.selected)
  const active = layout.mode === 'custom' ? selected : undefined
  const card = layout.mode === 'basic' ? 'basic' : active?.card
  const edit = !selected || !!active
  const labels = { basic: t('result_basic'), detailed: t('result_detailed'), custom: t('result_custom') }

  function apply(next: ResultLayout) {
    if (!saveResultLayout(next)) return false
    setLayout(next)
    setFailed(false)
    return true
  }

  function design(initial?: NamedLayout) {
    setFailed(false)
    setPreview({ loans: loans.slice(0, 2), width: bar.current?.clientWidth || 320, initial })
  }

  async function remove(name: string) {
    const ok = await showConfirm(t('result_delete_confirm', { name }), {
      title: t('result_delete'), confirmLabel: t('delete'), danger: true,
    })
    if (!ok || !active) return
    const current = readResultLayout(defaultMode, firstName)
    setFailed(!hasDesign(current.layouts, active) || !apply(deleteDesign(current, name)))
  }

  function choose(mode: ResultMode) {
    if (mode === 'custom' && edit) {
      design(selected)
    } else {
      // Even a click on the current visit default is an explicit choice for future visits.
      setFailed(!apply({ ...layout, mode }))
    }
  }

  return <>
    {!!loans.length && <div ref={bar} role="group" aria-label={t('result_layout')} className="kl-result-modes">
      {modes.map(mode => {
        const opensEditor = mode === 'custom' && edit
        const button = <button key={mode} type="button" aria-pressed={layout.mode === mode}
          aria-label={labels[mode]} title={opensEditor ? [t('result_design'), active?.name].filter(Boolean).join(' · ') : labels[mode]}
          aria-haspopup={opensEditor ? 'dialog' : undefined} onClick={() => choose(mode)}>
          {mode === 'custom' && layout.mode === mode
            ? <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="currentColor">
              <path d="m2 14 10-10 4 4L6 18H2zm11.4-11.4 1.2-1.2a1.5 1.5 0 0 1 2.1 0l1.9 1.9a1.5 1.5 0 0 1 0 2.1l-1.2 1.2z" />
            </svg> : <ViewIcon mode={mode} />}
          <span>{labels[mode]}</span>
        </button>
        if (mode !== 'custom') return button
        return <div key={mode} className="kl-result-split" data-active={!!active}>
          {button}
          <ResultLayoutMenu layouts={layout.layouts} active={active?.name}
            onSelect={name => setFailed(!apply({ ...layout, mode: 'custom', selected: name }))}
            onNew={() => design()} onDelete={remove} />
        </div>
      })}
    </div>}
    {failed && <p role="alert">{t('layout_choice_failed')}</p>}
    {preview && <CardDesigner compare={compare} loans={preview.loans} layouts={layout.layouts} initial={preview.initial}
      resultWidth={preview.width}
      onSave={(design, replace) => apply(saveDesign(layout.layouts, design, replace))}
      onClose={() => setPreview(undefined)} />}
    <InfiniteList
      className={card ? 'loan_list_container kl-card-grid' : 'loan_list_container'}
      items={loans}
      columns={card === 'basic' ? 2 : card?.columns}
      gap={card ? 8 : 0}
      itemHeight={card === 'basic' ? 'square' : card ? cardHeight(card, compare) : 82}
      renderItem={loan => <LoanListItem key={loan.id} loan={loan} compare={compare} card={card} />}
    />
  </>
}
