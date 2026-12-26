import { reasonOf, reportProblem } from '../lib/reportProblem'
import { isReturning } from '../lib/searchStages'
import type { VisitRecord } from '../lib/visits'
import { useCriteriaHistory } from './criteriaHistoryStore'
import { DEFAULT_SAVED_SEARCH_NAMES, useCriteriaStore } from './criteriaStore'
import { useLoanStore } from './loanStore'
import { useUtilsStore } from './utilsStore'

// Take the same signals as the welcome panel, once before the first render.
// A lender who saves a search or adds a loan must not change layout mid-visit.
export function initializeSearchDefaults(visit: VisitRecord) {
  const { lenderId, showAllLoansChosen, showAllLoans } = useUtilsStore.getState()
  const { savedSearches } = useCriteriaStore.getState()
  const returning = isReturning({
    previousVisitEnd: visit.previousEnd,
    historyBeforeVisit: useCriteriaHistory.getState().history.entries.some(e => e.at < visit.start),
    ownSavedSearchCount: Object.keys(savedSearches).filter(name => !DEFAULT_SAVED_SEARCH_NAMES.has(name)).length,
    basketCount: useLoanStore.getState().basket.length,
    lenderId,
  })
  if (!returning) return

  try {
    useUtilsStore.setState({
      defaultLayout: 'all',
      defaultResultMode: 'detailed',
      showAllLoans: showAllLoansChosen ? showAllLoans : true,
    })
  } catch (error) {
    // Zustand applies the in-memory defaults before it writes the Options store.
    reportProblem('Save search defaults: ' + reasonOf(error))
  }
}
