import type { Criteria, KivaLoan } from '../types'
import { amountNeeded } from './basketPlan'
import { sameSearch } from './arrival'

export interface SourceLoan {
  id: number
  name: string
  country: string
  activity: string
  sector: string
  partner: number | null
  months?: number
  removed?: boolean
}

// Store one search per group, not a copy for every loan in a large Bulk Add.
export interface BasketSource {
  criteria: Criteria
  loans: SourceLoan[]
}

export function rememberLoans(
  groups: BasketSource[], criteria: Criteria, loans: KivaLoan[],
) {
  if (!loans.length) return
  const added = new Set(loans.map(l => l.id))
  forgetLoans(groups, added)
  let source = groups.find(g => sameSearch(g.criteria, criteria))
  if (!source) {
    source = { criteria, loans: [] }
    groups.push(source)
  }
  for (const l of loans) {
    source.loans.push({
      id: l.id, name: l.name, country: l.location?.country, sector: l.sector,
      activity: l.activity, partner: l.partner_id, months: l.kls_repaid_in,
    })
  }
}

export function forgetLoans(groups: BasketSource[], ids: Set<number>) {
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i]
    group.loans = group.loans.filter(l => !ids.has(l.id))
    if (!group.loans.length) groups.splice(i, 1)
  }
}

// Only a service-confirmed removal creates an offer. A checkout may have
// completed this very loan, so never suggest another loan for that removal.
export function markUnavailable(groups: BasketSource[], ids: Set<number>, pending: readonly number[] = []) {
  const checkout = new Set(pending.filter(id => ids.has(id)))
  if (checkout.size) forgetLoans(groups, checkout)
  for (const source of groups) {
    for (const loan of source.loans) if (ids.has(loan.id)) loan.removed = true
  }
}

// All candidates have already passed the original filter and its caps.
// Prefer the same activity, then country, sector and partner. Term distance
// breaks ties, then the original search order does.
export function closestLoans(original: SourceLoan, matches: KivaLoan[], excluded: Set<number>) {
  function score(l: KivaLoan) {
    return (l.activity === original.activity ? 8 : 0) + (l.location.country === original.country ? 4 : 0) +
      (l.sector === original.sector ? 2 : 0) + (l.partner_id === original.partner ? 1 : 0)
  }
  const distance = (l: KivaLoan) => original.months == null ? 0 :
    l.kls_repaid_in == null ? Infinity : Math.abs(l.kls_repaid_in - original.months)
  return matches.filter(l => l.id !== original.id && !excluded.has(l.id) && amountNeeded(l) > 0)
    .sort((a, b) => score(b) - score(a) || distance(a) - distance(b))
}
