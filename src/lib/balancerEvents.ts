import type { Loans } from '../api/kiva'
import { useLoanStore } from '../stores/loanStore'
import { useCriteriaStore } from '../stores/criteriaStore'
import { BALANCER_SLICES } from '../../server/loanFilter.mjs'
import type { Criteria } from '../types'

/**
 * Every balancer the search has on, as [slice, all-or-active], in every partner mode: the
 * count bar's figure for MFI Only from Direct Only (partnerModeGaps) applies balance by
 * partner even while the search itself does not, so its arrival must filter again too.
 */
function balancersOn(criteria: Criteria): Array<[string, string]> {
  const portfolio = (criteria.portfolio ?? {}) as Record<string, { enabled?: boolean; allactive?: string } | undefined>
  return BALANCER_SLICES.filter((slice) => portfolio[`pb_${slice}`]?.enabled).map((slice) => [slice, portfolio[`pb_${slice}`]?.allactive ?? 'all'])
}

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
  // A slice the search does not balance by (Stats reads all six) cannot change its results,
  // so it is not filtered again for it.
  if (arrived && !balancersOn(useCriteriaStore.getState().getLastCriteria()).some(([s, i]) => s === arrived.sliceBy && i === arrived.include)) return
  useLoanStore.getState().filterLoans()
}
