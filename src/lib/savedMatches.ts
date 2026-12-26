import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { balancersInUse } from '../../server/loanFilter.mjs'
import { getKivaLoans } from '../api/kiva'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { asLoaded } from '../stores/criteriaStore'
import type { Criteria, KivaLoan } from '../types'
import { sameSearch } from './arrival'
import { shouldRunSearch } from './freshCriteria'
import { getPendingFilterReasons } from './filterReadiness'
import { reasonOf, reportProblem } from './reportProblem'
import { currentVisit, type VisitRecord } from './visits'

export const MATCH_STORAGE = 'kl_saved_matches_v1'
export type MatchGroup = 'new_posts' | 'newly_qualified'
export interface SavedMatches {
  /** null means no search. Zero means a search ran and found nothing. */
  total: number | null
  new_posts: number[] | null
  newly_qualified: number[] | null
}

interface Snapshot {
  catalog: number[]
  searches: Array<{ criteria: Criteria; ids: number[] }>
}
interface History {
  lender: string
  start: number
  previous: Snapshot | null
  latest: Snapshot
}

export function postedAt(loan: KivaLoan): number {
  return loan.kl_posted_date?.getTime?.() ?? Date.parse(loan.posted_date)
}

// A reload, another tab and a background refresh all update only the current
// visit. Never use a partial catalog or a different lender as the baseline.
function readMatches(): History | null {
  try {
    const saved = JSON.parse(localStorage.getItem(MATCH_STORAGE) || 'null') as History | null
    return saved && Number.isFinite(saved.start) ? saved : null
  } catch (error) {
    reportProblem('Read saved search matches: ' + reasonOf(error))
    return null
  }
}

function previousVisit(saved: History | null, visit: VisitRecord, lender: string): Snapshot | null {
  if (!saved || saved.lender !== lender || visit.previousEnd === null || saved.start > visit.start) return null
  const prior = saved.start === visit.start ? saved.previous : saved.latest
  return prior && Array.isArray(prior.searches) && Array.isArray(prior.catalog) ? prior : null
}

export function countVisitMatches(
  saved: Record<string, Criteria>, catalog: KivaLoan[], lender: string, visit: VisitRecord,
  pending: string[], showAll = false, kl = getKivaLoans(), searches = saved,
): Map<string, SavedMatches> {
  const priorRecord = readMatches()
  const previous = previousVisit(priorRecord, visit, lender)
  const known = new Set(previous?.catalog)
  const latest: Snapshot = { catalog: catalog.map(l => l.id), searches: [] }
  const counts = new Map<string, SavedMatches>()
  // Count a ready-made shortcut like a saved search, but only save visit history
  // for searches the lender actually has in Saved.
  for (const [name, raw] of Object.entries(searches)) {
    try {
      const criteria = asLoaded(raw)
      if (!shouldRunSearch(criteria, showAll)) {
        counts.set(name, { total: null, new_posts: null, newly_qualified: null })
        continue
      }
      const found = kl.filter(criteria, false)
      const dependencies = balancersInUse(criteria)
      if (getPendingFilterReasons(criteria, pending, lender).length ||
          dependencies.some(([key, scope]) => kl.balancerPending(key, scope))) continue
      const since = visit.previousEnd
      const posts = since === null ? null : found.filter(l => postedAt(l) > since).map(l => l.id)
      // On failure the site can still display the current results, but the
      // incomplete portfolio must not become evidence of a change.
      const complete = !lender || dependencies.every(([key, scope]) => Array.isArray(kl.balancerSlices(key, scope)))
      const prior = complete && previous?.searches.find(s => Array.isArray(s?.ids) && sameSearch(s.criteria, criteria))
      const before = prior ? new Set(prior.ids) : null
      const qualified = before && since !== null
        ? found.filter(l => known.has(l.id) && !before.has(l.id) && postedAt(l) <= since).map(l => l.id)
        : null
      counts.set(name, { total: found.length, new_posts: posts, newly_qualified: qualified })
      if (complete && saved[name]) latest.searches.push({ criteria, ids: found.map(l => l.id) })
    } catch (error) {
      reportProblem('Count saved search matches: ' + reasonOf(error))
    }
  }
  // An older, hidden tab can still receive loan updates. It can show totals
  // but must not replace the data from the more recent visit in another tab.
  if (priorRecord && priorRecord.start > visit.start && priorRecord.start <= Date.now()) return counts
  try {
    const history: History = { start: visit.start, lender, previous, latest }
    if (catalog.length && latest.searches.length) localStorage.setItem(MATCH_STORAGE, JSON.stringify(history))
    else if (!Object.keys(saved).length) localStorage.removeItem(MATCH_STORAGE)
  } catch (error) {
    reportProblem('Save search matches for next visit: ' + reasonOf(error))
  }
  return counts
}

export function useSavedMatches(preview?: { name: string; criteria: Criteria }) {
  const showAll = useUtilsStore(s => s.showAllLoans)
  const saved = useCriteriaStore(s => s.savedSearches)
  const lender = useUtilsStore(s => s.lenderId)
  const catalog = useLoanStore(s => s.loans)
  const version = useLoanStore(s => s.catalogVersion)
  const loading = useLoanStore(s => s.downloading)
  const pending = useLoanStore(s => s.pendingFilterDependencies)
  const balance = useLoanStore(s => s.balancerDataVersion)
  const searches = useMemo(() => preview && !saved[preview.name]
    ? { ...saved, [preview.name]: preview.criteria } : saved, [saved, preview])
  const job = useMemo(() => ({ saved, searches, catalog, lender, loading, pending, version, balance, showAll }),
    [saved, searches, catalog, lender, loading, pending, version, balance, showAll])
  const [done, setDone] = useState<{
    job: typeof job
    counts: Map<string, SavedMatches>
    totals: Map<string, number | null>
  }>()

  // Keep the last confirmed labels (including hidden zeroes) through a refresh.
  // Only the current count can supply loan IDs for "new since" actions.
  const totals = useMemo(() => {
    const kept = new Map<string, number | null>()
    if (!done || done.job.lender !== lender) return kept
    if (done.job.searches === searches && done.job.showAll === showAll) return done.totals
    for (const [name, total] of done.totals) {
      if (done.job.searches[name] !== searches[name]) continue
      // Show all changes the meaning of a search with no active filters.
      if (done.job.showAll !== showAll && !shouldRunSearch(asLoaded(searches[name]), false)) continue
      kept.set(name, total)
    }
    return kept
  }, [done, lender, searches, showAll])

  useEffect(() => {
    // The engine can have loans before the catalog and its pending filters
    // reach the store. A zero in that interval would hide the search.
    if (job.loading || done?.job === job) return
    const timer = setTimeout(() => {
      const kl = getKivaLoans()
      if (!kl?.isReady()) return
      const counts = countVisitMatches(job.saved, job.catalog, job.lender, currentVisit(), job.pending, job.showAll, kl, job.searches)
      // A filter can still await descriptions or portfolio data after this pass.
      let changed: Map<string, number | null> | undefined
      for (const [name, { total }] of counts) {
        if (totals.get(name) === total) continue
        changed ??= new Map(totals)
        changed.set(name, total)
      }
      setDone({ job, counts, totals: changed ?? totals })
    }, 50)
    return () => clearTimeout(timer)
  }, [job, done, totals])
  return { counts: done?.job === job ? done.counts : undefined, totals }
}

export type SavedSearchResults = ReturnType<typeof useSavedMatches>

// A local subset is never a change to the saved search, its URL or RSS feed.
// The results still pass through the live search, including its sort and caps.
interface Subset {
  criteria: Criteria
  name: string
  lender: string
  group: MatchGroup
  ids: Set<number>
}
export const useMatchView = create<{ subset: Subset | null }>(() => ({ subset: null }))
export function showMatches(name: string, group?: MatchGroup, ids?: number[]) {
  useCriteriaStore.getState().loadSearch(name)
  useMatchView.setState({ subset: group && ids ? {
    name, group, ids: new Set(ids), criteria: useCriteriaStore.getState().lastKnown, lender: useUtilsStore.getState().lenderId,
  } : null })
}
function activeSubset(subset: Subset | null, criteria: Criteria, lender: string, name: string | null | undefined) {
  return subset && subset.lender === lender && name === subset.name && sameSearch(subset.criteria, criteria) ? subset : null
}

export function currentSubset() {
  const { lastKnown, lastSwitch } = useCriteriaStore.getState()
  return activeSubset(useMatchView.getState().subset, lastKnown, useUtilsStore.getState().lenderId, lastSwitch)
}

export function visibleLoans(loans: KivaLoan[], subset: Subset | null) {
  return subset ? loans.filter(loan => subset.ids.has(loan.id)) : loans
}

export function useResultSubset(criteria: Criteria) {
  const subset = useMatchView(s => s.subset)
  const lender = useUtilsStore(s => s.lenderId)
  const name = useCriteriaStore(s => s.lastSwitch)
  const active = activeSubset(subset, criteria, lender, name)
  useEffect(() => {
    if (subset && !active && useMatchView.getState().subset === subset) useMatchView.setState({ subset: null })
  }, [subset, active])
  return active ? subset : null
}
