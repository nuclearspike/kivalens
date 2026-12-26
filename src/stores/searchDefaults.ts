import { reasonOf, reportProblem } from '../lib/reportProblem'
import { isReturning } from '../lib/searchStages'
import type { VisitRecord } from '../lib/visits'
import { useCriteriaHistory } from './criteriaHistoryStore'
import { DEFAULT_SAVED_SEARCH_NAMES, useCriteriaStore } from './criteriaStore'
import { useLoanStore } from './loanStore'
import { useUtilsStore } from './utilsStore'

// Visit signals affect the welcome panel and unfiltered results. Only use them
// to choose a layout once, before this browser has a default of its own.
export function initializeSearchDefaults(visit: VisitRecord) {
  const { lenderId, defaultLayout, showAllLoansChosen, showAllLoans } = useUtilsStore.getState()
  const { savedSearches } = useCriteriaStore.getState()
  const returning = isReturning({
    previousVisitEnd: visit.previousEnd,
    historyBeforeVisit: useCriteriaHistory.getState().history.entries.some(e => e.at < visit.start),
    ownSavedSearchCount: Object.keys(savedSearches).filter(name => !DEFAULT_SAVED_SEARCH_NAMES.has(name)).length,
    basketCount: useLoanStore.getState().basket.length,
    lenderId,
  })
  // Older versions did not record the initial layout. A browser with only
  // its first visit behind it should keep Simple too. Established lenders
  // without a saved default keep the full layout they already saw.
  const layout = defaultLayout ?? (returning && !visit.firstReturn ? 'all' : 'simple')
  const showAll = showAllLoansChosen ? showAllLoans : returning
  if (layout === defaultLayout && showAll === showAllLoans) return

  try {
    useUtilsStore.setState({ defaultLayout: layout, showAllLoans: showAll })
  } catch (error) {
    // Zustand applies the in-memory defaults before it writes the Options store.
    reportProblem('Save search defaults: ' + reasonOf(error))
  }
}
