import type { BasketItem, KivaLoan } from '../types'
import type { BasketEntry } from '../stores/loanStore'
import { lendAmountFor } from './kivaCheckout'

import { basketRoom } from '../../server/lendAmount.mjs'

export type Spread = 'sort' | 'country' | 'partner'
export { BASKET_MAX } from '../../server/lendAmount.mjs'

export function amountNeeded(loan: KivaLoan) {
  if (loan.status !== 'fundraising' || loan.funded_amount >= loan.loan_amount) return 0
  return loan.kl_still_needed ?? loan.loan_amount - loan.funded_amount
}

export interface PlannedLoan extends BasketEntry { loan: KivaLoan }

// Each candidate's turn is the number already held plus the earlier results
// from its group. Stable sort preserves search order within every round.
export function basketPlan(
  loans: readonly KivaLoan[], basket: readonly BasketItem[], existing: readonly BasketEntry[],
  budget: number, spread: Spread, totalMode = false,
): PlannedLoan[] {
  const seen = new Set(basket.map(b => b.loan_id))
  const counts = new Map<string | number, number>()
  const turn = (loan: KivaLoan) => {
    if (spread === 'sort') return 0
    const key = spread === 'partner' ? loan.partner_id ?? 'direct' : loan.location.country
    const round = counts.get(key) ?? 0
    counts.set(key, round + 1)
    return round
  }
  for (const entry of existing) if (entry.loan && amountNeeded(entry.loan) > 0) turn(entry.loan)
  const ordered: Array<{ loan: KivaLoan; round: number }> = []
  for (const loan of loans) {
    if (seen.has(loan.id) || !(amountNeeded(loan) > 0)) continue
    seen.add(loan.id)
    ordered.push({ loan, round: turn(loan) })
  }
  if (spread !== 'sort') ordered.sort((a, b) => a.round - b.round)
  const plan: PlannedLoan[] = []
  let room = basketRoom(basket.reduce((sum, b) => sum + b.amount, 0),
    totalMode ? { maxTotal: budget } : { addBudget: budget })
  for (const { loan } of ordered) {
    const amount = lendAmountFor(amountNeeded(loan))
    if (amount > room) break
    plan.push({ loan, id: loan.id, amount })
    room -= amount
  }
  return plan
}
