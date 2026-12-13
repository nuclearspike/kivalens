import type { Criteria } from '../types'
import { balancersCounted, loanSearchTerms } from '../../server/loanFilter.mjs'

export const LENDER_LOANS_FILTER_DEPENDENCY = 'lender-loans'
export const LOAN_DESCRIPTIONS_FILTER_DEPENDENCY = 'loan-descriptions'
export const PORTFOLIO_BALANCER_FILTER_DEPENDENCY_PREFIX = 'portfolio-balancer:'

/**
 * What a read of one lender's portfolio slice is waited on as (filter_dependency_event,
 * KivaLoans.loadBalancerData). Per lender, so one lender's read finishing never ends the
 * wait for another's; readiness below counts only the reads of the lender and slices the
 * search uses. Lender IDs are letters and numbers only, so the colons part it cleanly.
 */
export function balancerDependency(lenderId: string, sliceBy: string, include: string): string {
  return `${PORTFOLIO_BALANCER_FILTER_DEPENDENCY_PREFIX}read:${lenderId}:${sliceBy}:${include}`
}

export type FilterReadinessReason =
  | 'existing-loans'
  | 'loan-descriptions'
  | 'portfolio-balancing'

/**
 * Return only dependencies that can still change the CURRENT filtered list.
 * Background work that is unrelated to an active criterion stays out of the
 * warning so the list is not presented as incomplete when it is already stable.
 */
export function getPendingFilterReasons(
  criteria: Criteria,
  pendingDependencies: string[],
  lenderId?: string,
): FilterReadinessReason[] {
  const pending = new Set(pendingDependencies)
  const reasons: FilterReadinessReason[] = []

  if (
    pending.has(LENDER_LOANS_FILTER_DEPENDENCY) &&
    criteria.portfolio?.exclude_portfolio_loans === 'true'
  ) {
    reasons.push('existing-loans')
  }

  if (
    pending.has(LOAN_DESCRIPTIONS_FILTER_DEPENDENCY) &&
    loanSearchTerms(criteria.loan?.use).length > 0
  ) {
    reasons.push('loan-descriptions')
  }

  // A read of the lender's portfolio (balancerDependency: read:<lender>:<slice>:<include>)
  // counts only when what this search shows depends on that slice (balancersCounted: its
  // balancers, and balance by partner for Direct Only's count of MFI loans), for that lender:
  // Stats reads all six, and another lender's read finishing late changes nothing here. A
  // Portfolio-tab row's own wait (portfolio-balancer:pb_<slice>) counts for a slice in the
  // same set; any other portfolio wait counts.
  const used = balancersCounted(criteria)
  const readPrefix = `${PORTFOLIO_BALANCER_FILTER_DEPENDENCY_PREFIX}read:`
  if (
    pendingDependencies.some((key) => {
      if (!key.startsWith(PORTFOLIO_BALANCER_FILTER_DEPENDENCY_PREFIX)) return false
      if (!key.startsWith(readPrefix)) {
        // A Portfolio-tab row (portfolio-balancer:pb_<slice>) counts only for a slice the
        // results use: balance by partner kept on in Both waits on nothing here.
        const row = /^pb_(\w+)$/.exec(key.slice(PORTFOLIO_BALANCER_FILTER_DEPENDENCY_PREFIX.length))
        return !row || used.some(([s]) => s === row[1])
      }
      const [readFor, sliceBy, include] = key.slice(readPrefix.length).split(':')
      return (lenderId === undefined || readFor === lenderId) && used.some(([s, i]) => s === sliceBy && i === include)
    })
  ) {
    reasons.push('portfolio-balancing')
  }

  return reasons
}
