import { describe, it, expect } from 'vitest'
import { buildBasketRepayments, loanSeriesKey, QUIET_RUN_COLLAPSES_AT } from './basketRepayments'
import { SERIES_PALETTE, seriesColor } from './chartColors'
import type { BasketEntry } from '../stores/loanStore'

/**
 * Paul: "i'd like to have an option (check box) that then breaks each bar into a
 * stacked bar chart" — so the forecast has to know which loan pays back what, in
 * each month, not only the month's total.
 */

const month = (when: number) => `M${when}`

function entry(
  id: number,
  name: string,
  amount: number,
  loanAmount: number,
  repayments: Array<{ display: string; date: string; amount: number }>,
): BasketEntry {
  return {
    id,
    amount,
    loan: {
      id,
      name,
      loan_amount: loanAmount,
      kl_still_needed: 100,
      kl_repayments: repayments,
    },
  } as unknown as BasketEntry
}

const jan = { display: 'Jan', date: '2027-01-15', amount: 0 }
const feb = { display: 'Feb', date: '2027-02-15', amount: 0 }

describe('the forecast, loan by loan', () => {
  // Deliberately awkward: a third of a repayment so rounding shows; the smaller
  // contributor first in the basket and with the lower id, so neither basket
  // order nor id order can pass for size order; and a month where one loan pays
  // nothing while the other does.
  const basket = [
    entry(2, 'Bakary', 10, 30, [
      { ...jan, amount: 10 },
      { ...feb, amount: 0 },
    ]),
    entry(9, 'Amara', 10, 30, [
      { ...jan, amount: 10 },
      { ...feb, amount: 30 },
    ]),
  ]

  it('splits each month by the loan that pays it', () => {
    const { months } = buildBasketRepayments(basket, month)
    expect(months).toHaveLength(2)
    // A lender's share of a repayment is their stake over the loan amount:
    // 10/30 of 10 is 3.33 each.
    expect(months[0].byLoan).toEqual({ [loanSeriesKey(9)]: 3.33, [loanSeriesKey(2)]: 3.33 })
    expect(months[1].byLoan).toEqual({ [loanSeriesKey(9)]: 10 })
  })

  it('makes the stack add up to exactly the bar it replaces', () => {
    // Rounded per loan and THEN summed, never the other way about: summing first
    // gives 6.67 for a stack that draws 6.66, which looks like a bug.
    const { months } = buildBasketRepayments(basket, month)
    expect(months[0].amount).toBe(6.66)
    for (const m of months) {
      const stacked = Object.values(m.byLoan).reduce((a, b) => a + b, 0)
      expect(Math.round(stacked * 100) / 100).toBe(m.amount)
    }
  })

  it('still runs the cumulative total it always did', () => {
    const { months } = buildBasketRepayments(basket, month)
    expect(months.map((m) => m.amount)).toEqual([6.66, 10])
    expect(months.map((m) => m.cumulativeAmount)).toEqual([6.66, 16.66])
  })

  it('names each band after the borrower, which is what the lender recognises', () => {
    const { series } = buildBasketRepayments(basket, month)
    expect(series.map((s) => s.name)).toEqual(['Amara', 'Bakary'])
  })

  it('puts the biggest contributor first, whatever order the basket is in', () => {
    const { series } = buildBasketRepayments(basket, month)
    expect(series.map((s) => s.id)).toEqual([9, 2])
    expect(series.map((s) => s.total)).toEqual([13.33, 3.33])
    // Neither the basket's order nor the ids run that way, so only size can.
    expect(basket.map((e) => e.id)).toEqual([2, 9])
    const reversed = buildBasketRepayments([...basket].reverse(), month)
    expect(reversed.series.map((s) => s.id)).toEqual([9, 2])
  })

  it('gives each band its own colour, and cycles rather than running out', () => {
    const { series } = buildBasketRepayments(basket, month)
    expect(series[0].color).toBe(seriesColor(0))
    expect(series[1].color).toBe(seriesColor(1))
    expect(seriesColor(SERIES_PALETTE.length)).toBe(SERIES_PALETTE[0])
  })

  it('leaves a loan out of a month it pays nothing into', () => {
    const { months } = buildBasketRepayments(basket, month)
    // An empty band is a click target that does nothing and a colour that means
    // nothing.
    expect(months[1].byLoan[loanSeriesKey(2)]).toBeUndefined()
    expect(Object.keys(months[1].byLoan)).toEqual([loanSeriesKey(9)])
  })
})

describe('what the forecast cannot see', () => {
  it('counts a loan with no repayment schedule instead of guessing at one', () => {
    const { months, series, skippedCount } = buildBasketRepayments(
      [
        entry(1, 'Amara', 25, 100, [{ ...jan, amount: 60 }]),
        entry(2, 'Bakary', 25, 100, []),
      ],
      month,
    )
    expect(skippedCount).toBe(1)
    expect(series.map((s) => s.id)).toEqual([1])
    expect(months).toHaveLength(1)
  })

  it('has nothing to draw when no basket loan has a schedule', () => {
    const { months, series, skippedCount } = buildBasketRepayments(
      [entry(1, 'Amara', 25, 100, [])],
      month,
    )
    expect(months).toEqual([])
    expect(series).toEqual([])
    expect(skippedCount).toBe(1)
  })

  it('is empty, not broken, for an empty basket', () => {
    expect(buildBasketRepayments([], month)).toEqual({ months: [], series: [], spanMonths: 0, skippedCount: 0 })
  })
})

/**
 * Paul, 2026-11-14, of a basket whose first loan is repaid by March 2027 and
 * whose second starts in April 2031: "This graph has a huge gap in repayments
 * that's not represented visually. We should either show all zero months
 * (that's consistent with the repayment graphs on the loan pages) or at the very
 * least have a indication on the graph ... it's YEARS of missing data so we
 * can't just have years of 12 months of zero payments".
 */
describe('months in which nothing is repaid', () => {
  // The schedule as the server sends it: named in `display`, dated at midnight
  // UTC on the 1st.
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const at = (year: number, monthOfYear: number, amount: number) => ({
    display: `${names[monthOfYear - 1]}-${year}`,
    date: new Date(Date.UTC(year, monthOfYear - 1, 1)).toISOString(),
    amount,
  })
  /** `count` monthly repayments of `amount`, starting at the month given. */
  const run = (year: number, monthOfYear: number, count: number, amount: number) =>
    Array.from({ length: count }, (_, i) => {
      const index = year * 12 + (monthOfYear - 1) + i
      return at(Math.floor(index / 12), (index % 12) + 1, amount)
    })
  const monthName = (when: number) => {
    const d = new Date(when)
    return `${names[d.getUTCMonth()]} ${d.getUTCFullYear()}`
  }

  // The basket of the report: three months in 2027, then two years from April 2031.
  const reported = [
    entry(1, 'Amara', 25, 100, run(2027, 1, 3, 40)),
    entry(2, 'Bakary', 25, 100, run(2031, 4, 24, 4)),
  ]

  it('says how long a long gap is, in one row where the gap falls', () => {
    const { months } = buildBasketRepayments(reported, monthName)
    expect(months.slice(0, 5).map((m) => m.label)).toEqual(['Jan 2027', 'Feb 2027', 'Mar 2027', '', 'Apr 2031'])
    const quiet = months[3].quiet!
    expect(quiet.months).toBe(48)
    expect([monthName(quiet.from), monthName(quiet.to)]).toEqual(['Apr 2027', 'Mar 2031'])
    // One row for the four years, not forty-eight.
    expect(months.filter((m) => m.quiet)).toHaveLength(1)
    expect(months).toHaveLength(3 + 1 + 24)
  })

  it('pays nothing in that row and carries the running total across it', () => {
    const { months } = buildBasketRepayments(reported, monthName)
    expect(months[3].amount).toBe(0)
    expect(months[3].byLoan).toEqual({})
    expect(months[2].cumulativeAmount).toBe(30)
    expect(months[3].cumulativeAmount).toBe(30)
    expect(months[4].cumulativeAmount).toBe(31)
  })

  it('counts the months from the first repayment to the last, the gap included', () => {
    // 27 months are paid into; the money is all back after 75.
    expect(buildBasketRepayments(reported, monthName).spanMonths).toBe(75)
  })

  it('shows a short gap month by month, as a loan’s own chart does', () => {
    const { months, spanMonths } = buildBasketRepayments(
      [
        entry(1, 'Amara', 25, 100, [at(2027, 1, 40)]),
        entry(2, 'Bakary', 25, 100, [at(2027, 5, 40)]),
      ],
      monthName,
    )
    expect(months.map((m) => m.label)).toEqual(['Jan 2027', 'Feb 2027', 'Mar 2027', 'Apr 2027', 'May 2027'])
    expect(months.map((m) => m.amount)).toEqual([10, 0, 0, 0, 10])
    expect(months.map((m) => m.cumulativeAmount)).toEqual([10, 10, 10, 10, 20])
    expect(months.some((m) => m.quiet)).toBe(false)
    expect(spanMonths).toBe(5)
  })

  it('turns from months to one row at a year', () => {
    const gapOf = (empty: number) =>
      buildBasketRepayments(
        [
          entry(1, 'Amara', 25, 100, [at(2027, 1, 40)]),
          entry(2, 'Bakary', 25, 100, run(2027, 2 + empty, 1, 40)),
        ],
        monthName,
      ).months
    expect(QUIET_RUN_COLLAPSES_AT).toBe(12)
    const under = gapOf(11)
    expect(under).toHaveLength(13)
    expect(under.some((m) => m.quiet)).toBe(false)
    const at12 = gapOf(12)
    expect(at12).toHaveLength(3)
    expect(at12[1].quiet?.months).toBe(12)
  })

  it('treats a loan’s own empty months as it treats the space between loans', () => {
    // One loan repaid in a single payment after two years: its schedule carries
    // the 23 empty months itself, and they are the same run of nothing.
    const bullet = [at(2027, 1, 20), ...run(2027, 2, 23, 0), at(2029, 1, 80)]
    const { months, spanMonths } = buildBasketRepayments([entry(1, 'Amara', 25, 100, bullet)], monthName)
    expect(months.map((m) => m.label)).toEqual(['Jan 2027', '', 'Jan 2029'])
    expect(months[1].quiet?.months).toBe(23)
    expect(spanMonths).toBe(25)
  })

  it('gives every row its own key, which month names cannot promise', () => {
    const { months } = buildBasketRepayments(reported, () => 'same')
    expect(new Set(months.map((m) => m.key)).size).toBe(months.length)
  })

  it('names each month as the schedule does, not a month early west of Greenwich', () => {
    // 2027-02-01T00:00Z is 31 January in the Americas; the row says Feb-2027.
    const { months } = buildBasketRepayments([entry(1, 'Amara', 25, 100, [at(2027, 2, 40)])], monthName)
    expect(months.map((m) => m.label)).toEqual(['Feb 2027'])
  })

  it('keeps two loans’ payments for one month in one row', () => {
    // The page's own schedules (straight from Kiva) and the server's date the
    // same month differently; the name is what they share.
    const { months } = buildBasketRepayments(
      [
        entry(1, 'Amara', 25, 100, [{ display: 'Feb-2027', date: '2027-02-17T08:00:00Z', amount: 40 }]),
        entry(2, 'Bakary', 25, 100, [at(2027, 2, 40)]),
      ],
      monthName,
    )
    expect(months).toHaveLength(1)
    expect(months[0].amount).toBe(20)
  })
})
