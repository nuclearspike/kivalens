import { useEffect, useMemo, useState } from 'react'
import { getKivaLoans } from '../api/kiva'
import { useI18n } from '../i18n'
import { shouldRunSearch } from '../lib/freshCriteria'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { sameSearch } from '../lib/arrival'
import { describeCriteria, lineText, removalTitle, type CriteriaLine, type DescribeDeps } from '../lib/describeCriteria'
import { getPendingFilterReasons } from '../lib/filterReadiness'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { searchChanges, withoutLine, type Change } from '../lib/searchChanges'
import { FEW_RESULTS } from '../lib/searchStages'
import type { Criteria } from '../types'
import { CriteriaSummary } from './CriteriaSummary'

interface Props {
  lines: CriteriaLine[]
  kept: CriteriaLine[]
  deps: DescribeDeps
  edit?: (id: string) => void
}

export function SearchActions({ lines, kept, deps, edit }: Props) {
  const i18n = useI18n()
  const { t, number } = i18n
  const criteria = useCriteriaStore(s => s.lastKnown)
  const setCriteria = useCriteriaStore(s => s.setCriteria)
  const showAll = useUtilsStore(s => s.showAllLoans)
  const hasQuery = shouldRunSearch(criteria, showAll)
  const results = useLoanStore(s => s.filteredLoans)
  const maxima = useLoanStore(s => s.sliderMaxima)
  const pending = useLoanStore(s => s.pendingFilterDependencies)
  const loading = useLoanStore(s => s.downloading)
  const lender = useUtilsStore(s => s.lenderId)
  const version = useLoanStore(s => s.catalogVersion)
  const balance = useLoanStore(s => s.balancerDataVersion)
  const [undo, setUndo] = useState<{ before: Criteria; after: Criteria }>()
  const ids = [...lines, ...kept].map(l => l.id).join(',')
  const request = useMemo(() => ({ criteria, results, maxima, pending, lender, ids, loading, version, balance, showAll }),
    [criteria, results, maxima, pending, lender, ids, loading, version, balance, showAll])
  const [answer, setAnswer] = useState<{ request: typeof request; remove: Change[]; adjust: Change[] }>()
  useEffect(() => {
    const kl = getKivaLoans()
    if (!hasQuery || !request.ids || request.loading || !kl?.isReady() ||
        getPendingFilterReasons(request.criteria, request.pending, request.lender).length) return
    const iter = searchChanges(request.criteria, request.ids.split(','), request.results.length, request.maxima,
      next => kl.filter(next, false).length, request.results.length <= FEW_RESULTS, request.showAll)
    const remove: Change[] = [], adjust: Change[] = []
    let timer: ReturnType<typeof setTimeout>
    const compute = () => {
      const end = performance.now() + 10
      try {
        do {
          const step = iter.next()
          if (step.done) {
            setAnswer({ request, remove, adjust })
            return
          }
          if (step.value) (step.value.kind === 'adjust' ? adjust : remove).push(step.value.change)
        } while (performance.now() < end)
        timer = setTimeout(compute, 0)
      } catch (error) {
        reportProblem('Preview search changes: ' + reasonOf(error))
      }
    }
    timer = setTimeout(compute, 40)
    return () => clearTimeout(timer)
  }, [request, hasQuery])
  const changes = answer?.request === request ? answer : null
  const apply = (next: Criteria) => {
    setCriteria(next)
    setUndo({ before: criteria, after: useCriteriaStore.getState().lastKnown })
  }
  const renderLine = (line: CriteriaLine) => {
    const change = changes?.remove.find(r => r.id === line.id)
    const delta = change && change.count - results.length
    const title = lineText(line)
    return (
      <div className="kl-summary-action">
        <button type="button" className="kl-link-button" onClick={() => edit?.(line.id)}>{title}</button>
        <button type="button" className="kl-drop-filter"
          title={removalTitle(line, delta, i18n)} aria-label={t('drop_criterion', { criterion: title })}
          onClick={() => {
            const next = withoutLine(criteria, line.id)
            if (next) apply(next)
          }}>
          {delta !== undefined && <span className="kl-delta">{delta >= 0 ? '+' : ''}{number(delta)}</span>}
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path d="M3 3L11 11M3 11L11 3" stroke="currentColor" strokeWidth="1.7" />
          </svg>
        </button>
      </div>
    )
  }
  return <>
    {lines.length > 0 ? <CriteriaSummary lines={lines} level={4} renderLine={renderLine} /> : hasQuery && <p>{t('no_specific_criteria_set_matches')}</p>}
    {hasQuery && !lines.some(l => l.id === 'loan.sort') && <button type="button" className="kl-link-button kl-home-note"
      onClick={() => edit?.('loan.sort')}>{t('home_search_default_sort')}</button>}
    {kept.length > 0 && <div className="kl-home-not-applied">
      <p className="kl-home-note">{t('home_search_partner_not_applied')}</p>
      <ul className="kl-criteria-summary-lines">{kept.map(l => <li key={l.id}>{renderLine(l)}</li>)}</ul>
    </div>}
    {!!changes?.adjust.length && <div className="kl-nearest">
      <strong>{t('small_changes')}</strong>
      {changes.adjust.map(change => {
        const line = describeCriteria(change.criteria, deps).find(l => l.id === change.id)
        return line && <button type="button" className="kl-link-button" key={change.id} onClick={() => apply(change.criteria)}>
          {lineText(line)} <b>{t('match_total', { count: number(change.count) })}</b>
        </button>
      })}
    </div>}
    {undo && sameSearch(undo.after, criteria) && <button type="button" className="kl-link-button" onClick={() => {
      setCriteria(undo.before)
      setUndo(undefined)
    }}>{t('undo_change')}</button>}
  </>
}
