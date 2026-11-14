import type { BasketEntry } from '../stores/loanStore'
import { seriesColor } from './chartColors'
import { monthIndexToDate, repaymentMonthIndex } from './repaymentMonth'

/**
 * A run of months with no repayment is drawn month by month, as a loan's own
 * chart draws its empty months, until it is this long; from here on it is one
 * row that says how long. Twelve because up to a year of empty rows can still be
 * counted by eye against the month names beside them, and because the chart
 * stops growing at about forty rows: two loans four years apart would otherwise
 * squeeze every bar to a hairline to make room for forty-eight rows of nothing.
 * Chosen 2026-11-14 (Paul: "it's YEARS of missing data so we can't just have
 * years of 12 months of zero payments"); nothing else depends on the figure.
 */
export const QUIET_RUN_COLLAPSES_AT = 12

/** One row of the basket's repayment forecast: a month, or a run of quiet ones. */
export interface BasketRepaymentMonth {
  /** Unique per row, which a month's name is not across languages and years. */
  key: string
  label: string
  /** The whole month, and the sum of every loan's share of it. */
  amount: number
  cumulativeAmount: number
  date: number
  /** What each loan pays back that month, keyed as the series is. */
  byLoan: Record<string, number>
  /**
   * Set on a row that stands for a run of months in which nothing is repaid:
   * how many months, and the first and the last of them. Such a row has no
   * amount and carries the cumulative total across unchanged.
   */
  quiet?: { months: number; from: number; to: number }
}

/** One loan's contribution across the forecast. */
export interface BasketRepaymentSeries {
  id: number
  /** The data key its stacked bar reads. */
  key: string
  /** The borrower, which is what the lender recognises. */
  name: string
  color: string
  total: number
}

export interface BasketRepayments {
  months: BasketRepaymentMonth[]
  series: BasketRepaymentSeries[]
  /** Calendar months from the first repayment to the last, quiet ones included. */
  spanMonths: number
  /** Basket loans with no repayment schedule yet, so nothing to forecast. */
  skippedCount: number
}

export const loanSeriesKey = (loanId: number) => `loan_${loanId}`

const cents = (n: number) => Math.round(n * 100) / 100

/**
 * The basket's repayment forecast, month by month and loan by loan.
 *
 * A month's total is the sum of the per-loan figures AFTER each is rounded, so
 * the one bar and the stack of segments are the same length — a stack that came
 * to a different total than the bar it replaces would look like a bug.
 */
export function buildBasketRepayments(
  entries: BasketEntry[],
  formatMonth: (date: number) => string,
): BasketRepayments {
  const months = new Map<number, Map<number, number>>()
  const names = new Map<number, string>()
  let skipped = 0

  for (const entry of entries) {
    const loan = entry.loan
    if (!loan?.kl_still_needed || !loan.kl_repayments?.length || !loan.loan_amount) {
      skipped += 1
      continue
    }
    names.set(loan.id, loan.name)
    const share = entry.amount / loan.loan_amount
    for (const rep of loan.kl_repayments) {
      const index = repaymentMonthIndex(rep)
      if (index === null) continue
      const byLoan = months.get(index) ?? new Map<number, number>()
      byLoan.set(loan.id, (byLoan.get(loan.id) ?? 0) + rep.amount * share)
      months.set(index, byLoan)
    }
  }

  if (months.size === 0) return { months: [], series: [], spanMonths: 0, skippedCount: skipped }

  const totals = new Map<number, number>()
  for (const byLoan of months.values()) {
    for (const [id, amount] of byLoan) totals.set(id, (totals.get(id) ?? 0) + cents(amount))
  }

  // Biggest contributor first, so the stack reads the same way in every month;
  // the id breaks a tie so the order never depends on map iteration.
  const series: BasketRepaymentSeries[] = [...totals.entries()]
    .sort(([idA, a], [idB, b]) => b - a || idA - idB)
    .map(([id, total], index) => ({
      id,
      key: loanSeriesKey(id),
      name: names.get(id) ?? String(id),
      color: seriesColor(index),
      total: cents(total),
    }))

  // Every calendar month from the first repayment to the last, so that time on
  // the chart runs evenly: a month no loan pays into is a row too, not a seam
  // between two rows that look consecutive.
  const first = Math.min(...months.keys())
  const last = Math.max(...months.keys())
  let cumulative = 0
  const rows: BasketRepaymentMonth[] = []
  let quietRun: BasketRepaymentMonth[] = []
  const closeQuietRun = () => {
    if (quietRun.length >= QUIET_RUN_COLLAPSES_AT) {
      const from = quietRun[0].date
      rows.push({
        key: `quiet_${quietRun[0].key}`,
        label: '',
        amount: 0,
        cumulativeAmount: cumulative,
        date: from,
        byLoan: {},
        quiet: { months: quietRun.length, from, to: quietRun[quietRun.length - 1].date },
      })
    } else {
      rows.push(...quietRun)
    }
    quietRun = []
  }

  for (let index = first; index <= last; index += 1) {
    const paid = months.get(index)
    const byLoan: Record<string, number> = {}
    let amount = 0
    for (const s of series) {
      const raw = paid?.get(s.id)
      if (raw === undefined) continue
      const value = cents(raw)
      if (value === 0) continue
      byLoan[s.key] = value
      amount += value
    }
    amount = cents(amount)
    const when = monthIndexToDate(index)
    const row: BasketRepaymentMonth = {
      key: `month_${index}`,
      label: formatMonth(when),
      amount,
      cumulativeAmount: cumulative,
      date: when,
      byLoan,
    }
    if (amount === 0) {
      quietRun.push(row)
      continue
    }
    closeQuietRun()
    cumulative = cents(cumulative + amount)
    row.cumulativeAmount = cumulative
    rows.push(row)
  }
  closeQuietRun()

  return { months: rows, series, spanMonths: last - first + 1, skippedCount: skipped }
}
