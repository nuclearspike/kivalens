import { describe, it, expect } from 'vitest'
import { recorded } from '../test/upstream'
import { formatMonthSpan, monthIndexToDate, repaymentMonthDate, repaymentMonthIndex } from './repaymentMonth'

describe('the month a schedule row belongs to', () => {
  // What www.kivalens.org/graphql sent for loan 3276710 on 2026-11-14: each
  // month dated at midnight UTC on its 1st, and named in `display`.
  const fromServer = { date: '2027-02-01T00:00:00.000Z', display: 'Feb-2027' }

  it('is the month the row names, on any clock', () => {
    expect(repaymentMonthIndex(fromServer)).toBe(2027 * 12 + 1)
    // The time handed to a formatter is in February here, wherever here is.
    // Read from `date` instead, it is 31 January anywhere west of Greenwich.
    const when = new Date(repaymentMonthDate(fromServer)!)
    expect([when.getUTCFullYear(), when.getUTCMonth()]).toEqual([2027, 1])
  })

  it('does not take the month from the timestamp when the row names one', () => {
    // The same instant written for a clock eight hours behind: only `display`
    // can say which month was meant.
    expect(repaymentMonthIndex({ date: '2027-01-31T16:00:00-08:00', display: 'Feb-2027' })).toBe(2027 * 12 + 1)
    expect(repaymentMonthIndex({ date: '2027-02-01T09:00:00+09:00', display: 'Feb-2027' })).toBe(2027 * 12 + 1)
  })

  it('counts consecutive months one apart, across a year end', () => {
    expect(repaymentMonthIndex({ display: 'Jan-2028' })! - repaymentMonthIndex({ display: 'Dec-2027' })!).toBe(1)
  })

  it('falls back to the date for a row that names no month', () => {
    const local = new Date(2027, 4, 20)
    expect(repaymentMonthIndex({ date: local })).toBe(2027 * 12 + 4)
    expect(repaymentMonthIndex({ date: local, display: 'sometime' })).toBe(2027 * 12 + 4)
  })

  it('has no month for a row with neither', () => {
    expect(repaymentMonthIndex({})).toBeNull()
    expect(repaymentMonthIndex({ date: 'not a date' })).toBeNull()
    expect(repaymentMonthDate({ display: 'Foo-2027' })).toBeNull()
  })

  it('gives a formatter a time in the month asked for', () => {
    for (const index of [2027 * 12, 2027 * 12 + 11, 2031 * 12 + 3]) {
      const when = new Date(monthIndexToDate(index))
      expect(when.getUTCFullYear() * 12 + when.getUTCMonth()).toBe(index)
    }
  })

  it('reads every month of a schedule Kiva really sent', () => {
    // Kiva's own due dates, not the server's: whatever shape they take, each
    // lands in exactly one month.
    const loans = (recorded('kiva-loan-details.json') as { loans?: Array<{ terms?: { scheduled_payments?: Array<{ due_date: string }> } }> }).loans ?? []
    const dates = loans.flatMap((l) => l.terms?.scheduled_payments ?? []).map((p) => p.due_date)
    expect(dates.length).toBeGreaterThan(0)
    for (const due of dates) expect(repaymentMonthIndex({ date: due })).not.toBeNull()
  })
})

describe('a length of time in months', () => {
  it('is said in months under a year', () => {
    expect(formatMonthSpan('en', 1)).toBe('1 month')
    expect(formatMonthSpan('en', 11)).toBe('11 months')
  })

  it('is said in years when it is whole years', () => {
    expect(formatMonthSpan('en', 12)).toBe('1 year')
    expect(formatMonthSpan('en', 48)).toBe('4 years')
  })

  it('is said in years and months otherwise', () => {
    expect(formatMonthSpan('en', 50)).toBe('4 years 2 months')
    expect(formatMonthSpan('en', 13)).toBe('1 year 1 month')
  })

  it('is said in the reader’s language', () => {
    expect(formatMonthSpan('de', 48)).toBe('4 Jahre')
    expect(formatMonthSpan('fr', 14)).toMatch(/1\san\s+2\smois/)
    expect(formatMonthSpan('ja', 48)).toMatch(/^4\s?年$/)
  })
})
