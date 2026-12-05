import type { Loans } from '../api/kiva'
import { useLoanStore } from '../stores/loanStore'
import { useCriteriaStore } from '../stores/criteriaStore'
import { balancersCounted } from '../../server/loanFilter.mjs'

/**
 * The lender's portfolio distribution arrived, or could not be read
 * (balancer_data_event): record which parts Kiva would not return, for the note
 * under the result count (BalancingNote), filter the search again, so a
 * balancer that was waiting on the portfolio applies, and move
 * balancerDataVersion on, so saved-search counts that waited count again.
 */
/**
 * What the catalog holds of the lender's portfolio, published to the store when the app
 * starts listening and whenever the lender changes: the slices Kiva would not return for
 * the current lender (a lender switched back to keeps its own), and the reads under way,
 * since those the catalog took over at startup (Loans.adoptBalancerReads) started before
 * anyone listened.
 */
export function publishBalancerState(kl: Pick<Loans, 'balancerFailures' | 'balancerReadsUnderWay'>): void {
  const store = useLoanStore.getState()
  for (const key of kl.balancerReadsUnderWay()) store.setFilterDependencyLoading(key, true)
  useLoanStore.setState({ balancerFailures: kl.balancerFailures() })
}

export function applyBalancerData(kl: Pick<Loans, 'balancerFailures'>, arrived?: { sliceBy: string; include: string }): void {
  useLoanStore.setState((s) => ({ balancerFailures: kl.balancerFailures(), balancerDataVersion: s.balancerDataVersion + 1 }))
  // A slice what the search shows does not depend on (Stats reads all six) cannot change it,
  // so it is not filtered again for it (balancersCounted).
  if (arrived && !balancersCounted(useCriteriaStore.getState().getLastCriteria()).some(([s, i]) => s === arrived.sliceBy && i === arrived.include)) return
  useLoanStore.getState().filterLoans()
}
