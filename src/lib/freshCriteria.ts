import type { Criteria } from '../types'
import { activeFilterIds, balancersInUse } from '../../server/loanFilter.mjs'
import { freshCriteria as fresh } from '../../server/criteriaFields.mjs'

// Sorting and the preference to exclude loans already funded do not start a
// search. Use the engine's rules for blank values, result caps and held fields.
export function shouldRunSearch(criteria: Criteria, showAll: boolean): boolean {
  return showAll || activeFilterIds(criteria).length > 0 || balancersInUse(criteria).length > 0
}

/** What Reset sets (see freshCriteria in criteriaFields.mjs, which the assistant's reset shares). */
export function freshCriteria(): Criteria {
  return fresh() as Criteria
}

/**
 * Reset, then `then` on top of it: the search a caller starts when it means "only
 * this, and nothing left over from the search before". One function, so what a
 * page counts before starting such a search is what the search then finds.
 */
export function freshThen(then?: Criteria): Criteria {
  const fresh = freshCriteria()
  if (!then) return fresh
  return {
    loan: { ...fresh.loan, ...then.loan },
    partner: { ...fresh.partner, ...then.partner },
    portfolio: { ...fresh.portfolio, ...then.portfolio },
  }
}
