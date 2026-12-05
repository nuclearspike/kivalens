import type { Loans } from '../api/kiva'
import { useLoanStore } from '../stores/loanStore'
import { useCriteriaStore } from '../stores/criteriaStore'
import { balancersInUse } from '../../server/loanFilter.mjs'

/**
 * The lender's portfolio distribution arrived, or could not be read
 * (balancer_data_event): record which parts Kiva would not return, for the note
 * under the result count (BalancingNote), filter the search again, so a
 * balancer that was waiting on the portfolio applies, and move
 * balancerDataVersion on, so saved-search counts that waited count again.
 */
export function applyBalancerData(kl: Pick<Loans, 'balancerFailures'>, arrived?: { sliceBy: string; include: string }): void {
  useLoanStore.setState((s) => ({ balancerFailures: kl.balancerFailures(), balancerDataVersion: s.balancerDataVersion + 1 }))
  // A slice the search does not balance by (Stats reads all six) cannot change its results,
  // so it is not filtered again for it.
  if (arrived && !balancersInUse(useCriteriaStore.getState().getLastCriteria()).some(([s, i]) => s === arrived.sliceBy && i === arrived.include)) return
  useLoanStore.getState().filterLoans()
}
