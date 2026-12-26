import { reasonOf, reportProblem } from '../lib/reportProblem'
import { isReturning } from '../lib/searchStages'
import { visitBeforeLoad, type VisitRecord } from '../lib/visits'
import { useCriteriaHistory } from './criteriaHistoryStore'
import { DEFAULT_SAVED_SEARCH_NAMES, useCriteriaStore } from './criteriaStore'
import { useLoanStore } from './loanStore'
import { useUtilsStore } from './utilsStore'

// The first production release of each simplified view (Heroku, UTC).
// Older browsers stored explicit choices but not the defaults they saw.
const SIMPLE_CRITERIA = Date.parse('2026-12-26T03:43:36Z') // v734
const BASIC_CARDS = Date.parse('2026-12-26T11:10:20Z') // v737
const BASIC_DRAWER = Date.parse('2026-12-26T22:51:54Z') // v739

function initialLayouts(at: number) {
  return {
    defaultLayout: at < SIMPLE_CRITERIA ? 'all' : 'simple',
    defaultLoanViews: {
      cards: at < BASIC_CARDS ? 'detailed' : 'basic',
      drawer: at < BASIC_DRAWER ? 'detailed' : 'basic',
    },
  } as const
}

const fullLayouts = initialLayouts(0)
const newLayouts = initialLayouts(BASIC_DRAWER)

// v740 recorded a single browser default. It assigned Simple on every
// first return, including after a first visit that predated Basic.
function migrateLayouts(visit: VisitRecord, returning: boolean, layout: 'simple' | 'all' | undefined) {
  const prior = visitBeforeLoad()
  if (layout === 'all') return fullLayouts
  if (layout === 'simple') {
    return prior?.firstReturn && prior.previousEnd !== null ? initialLayouts(prior.previousEnd) : newLayouts
  }
  if (returning && !visit.firstReturn) return fullLayouts
  // A first visit can cross a release. Prefer its start to the last time
  // the tab was visible. Ignore clock changes that put it in the future.
  if (prior && prior.seen <= visit.seen) return initialLayouts(prior.start)
  return visit.previousEnd === null ? newLayouts : initialLayouts(visit.previousEnd)
}

export function initializeSearchDefaults(visit: VisitRecord) {
  const { lenderId, defaultLayout, defaultLoanViews, showAllLoansChosen, showAllLoans } = useUtilsStore.getState()
  const { savedSearches } = useCriteriaStore.getState()
  const returning = isReturning({
    previousVisitEnd: visit.previousEnd,
    historyBeforeVisit: useCriteriaHistory.getState().history.entries.some(e => e.at < visit.start),
    ownSavedSearchCount: Object.keys(savedSearches).filter(name => !DEFAULT_SAVED_SEARCH_NAMES.has(name)).length,
    basketCount: useLoanStore.getState().basket.length,
    lenderId,
  })
  const showAll = showAllLoansChosen ? showAllLoans : returning
  if (defaultLoanViews && showAll === showAllLoans) return

  try {
    const defaults = defaultLoanViews ? {} : migrateLayouts(visit, returning, defaultLayout)
    useUtilsStore.setState({ ...defaults, showAllLoans: showAll })
  } catch (error) {
    // Zustand applies the in-memory defaults before it writes the Options store.
    reportProblem('Save search defaults: ' + reasonOf(error))
  }
}
