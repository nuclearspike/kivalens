import { afterEach, describe, expect, it } from 'vitest'
import {
  MONTH_FORMAT,
  kivaInstant,
  kivaMonth,
  monthLabel,
  monthWhenBack,
  monthsUntil,
  repaymentSchedule,
} from '../../server/repaymentSchedule.mjs'
import { recorded } from '../test/upstream'

type Payment = { due_date: string; amount: number }

/** Loan 3283697 as Kiva described it: $9,400 due 1 February, 1 March and 1 April 2027. */
const kiva = () => {
  const loan = recorded('kiva-loan-3283697.json').loans![0] as { loan_amount: number; terms: { scheduled_payments: Payment[] } }
  return { amount: loan.loan_amount, payments: loan.terms.scheduled_payments }
}
const savedZone = process.env.TZ
afterEach(() => { process.env.TZ = savedZone })

const FEB = Date.UTC(2027, 1, 1)
const MAR = Date.UTC(2027, 2, 1)
const APR = Date.UTC(2027, 3, 1)

describe('kivaMonth', () => {
  it('reads a due date on Kiva’s calendar (US Pacific), on a machine in any zone', () => {
    for (const zone of ['UTC', 'America/Denver', 'Pacific/Honolulu', 'Asia/Tokyo']) {
      process.env.TZ = zone
      expect(kivaMonth('2027-02-01T08:00:00Z'), zone).toBe(FEB) // midnight PST
      expect(kivaMonth('2027-04-01T07:00:00Z'), zone).toBe(APR) // midnight PDT
      // A minute before midnight in San Francisco is still January there, though it is February in UTC.
      expect(kivaMonth('2027-02-01T07:59:00Z'), zone).toBe(Date.UTC(2027, 0, 1))
    }
  })

  it('is NaN for a value that is not a date, a missing one included', () => {
    for (const missing of ['not a date', null, undefined, '']) expect(kivaMonth(missing as string), String(missing)).toBeNaN()
  })

  it('is NaN for a written date that does not exist, rather than the date it rolls over to', () => {
    for (const impossible of ['2027-13-01', '2027-02-31', '2027-00-10', '2027-02-01T24:00:00', '2027-02-01T99:99:99', '2027-02-29T08:00:00Z', '2027-02-29t08:00:00z']) {
      expect(kivaMonth(impossible), impossible).toBeNaN()
    }
  })

  it('reads a date written with a time zone as that instant', () => {
    expect(kivaInstant('2027-02-28T08:00:00Z')).toBe(Date.UTC(2027, 1, 28, 8))
    expect(kivaInstant('2027-04-01T07:00:00+00:00')).toBe(Date.UTC(2027, 3, 1, 7))
    expect(kivaMonth('2027-04-01T00:00:00-07:00')).toBe(APR)
  })

  it('reads a date written without a time zone by its own digits, in any zone', () => {
    for (const zone of ['Pacific/Honolulu', 'Asia/Tokyo', 'UTC']) {
      process.env.TZ = zone
      expect(kivaMonth('2027-04-01'), zone).toBe(APR)
      expect(kivaMonth('2027-04-01T00:00:00'), zone).toBe(APR)
      expect(kivaMonth(kivaInstant('2027-04-01')), zone).toBe(APR) // its instant reads the same month
    }
  })
})

describe('a repayment month on screen', () => {
  it('is the same month for a reader in any zone', () => {
    for (const zone of ['America/Denver', 'Pacific/Honolulu', 'Asia/Tokyo', 'Pacific/Kiritimati']) {
      process.env.TZ = zone
      expect(new Intl.DateTimeFormat('en', MONTH_FORMAT).format(FEB), zone).toBe('Feb 2027')
    }
    expect(monthLabel(FEB)).toBe('Feb-2027')
  })
})

describe('repaymentSchedule', () => {
  it('adds Kiva’s payments up by month, with the share of the loan back by each month’s end', () => {
    const { amount, payments } = kiva()
    const s = repaymentSchedule(payments, amount)!
    expect(s.months.map((m) => [m.date.getTime(), m.display, m.amount])).toEqual([
      [FEB, 'Feb-2027', 5202.55],
      [MAR, 'Mar-2027', 2382.02],
      [APR, 'Apr-2027', 1815.43],
    ])
    expect(s.months.map((m) => m.percent.toFixed(2))).toEqual(['55.35', '80.69', '100.00'])
    expect([s.halfBack?.getTime(), s.halfBackPercent]).toEqual([FEB, 55.35])
    expect([s.seventyFiveBack?.getTime(), s.seventyFiveBackPercent]).toEqual([MAR, 80.69])
    expect(s.finalRepayment.toISOString()).toBe('2027-04-01T07:00:00.000Z')
  })

  it('keeps a month with nothing due between two that have payments, as 0', () => {
    const { amount, payments } = kiva()
    // The same loan with its March payments taken out (a derived schedule, not one Kiva sent).
    const s = repaymentSchedule(payments.filter((p) => !p.due_date.startsWith('2027-03')), amount)!
    expect(s.months.map((m) => [m.display, m.amount])).toEqual([['Feb-2027', 5202.55], ['Mar-2027', 0], ['Apr-2027', 1815.43]])
    // Without March only 74.66% is ever scheduled, so there is no 75% month.
    expect(s.months.map((m) => m.percent.toFixed(2))).toEqual(['55.35', '55.35', '74.66'])
    expect(s.seventyFiveBack).toBeNull()
  })

  it('takes the final repayment from the latest due date, whatever order Kiva lists them in', () => {
    const { amount, payments } = kiva()
    const s = repaymentSchedule([...payments].reverse(), amount)!
    expect(s.finalRepayment.toISOString()).toBe('2027-04-01T07:00:00.000Z')
    expect(s.months.map((m) => m.display)).toEqual(['Feb-2027', 'Mar-2027', 'Apr-2027'])
  })

  it('leaves out a payment with no due date, rather than dating it 1970', () => {
    const { amount, payments } = kiva()
    const s = repaymentSchedule([{ due_date: null as unknown as string, amount: 5 }, ...payments], amount)!
    expect(s.months.map((m) => m.display)).toEqual(['Feb-2027', 'Mar-2027', 'Apr-2027'])
  })

  it('is null for a schedule without a due date', () => {
    expect(repaymentSchedule([], 100)).toBeNull()
    expect(repaymentSchedule(undefined, 100)).toBeNull()
    expect(repaymentSchedule([{ due_date: 'soon', amount: 5 }], 100)).toBeNull()
  })
})

describe('monthWhenBack', () => {
  it('reads the months as the server sends them, dates as strings', () => {
    const { amount, payments } = kiva()
    const wire = JSON.parse(JSON.stringify(repaymentSchedule(payments, amount)!.months))
    expect(monthWhenBack(wire, 50)).toEqual({ date: new Date(FEB), percent: 55.35 })
    expect(monthWhenBack(wire, 75)).toEqual({ date: new Date(MAR), percent: 80.69 })
    expect(monthWhenBack(wire, 101)).toBeNull()
    expect(monthWhenBack(undefined, 50)).toBeNull()
  })
})

describe('monthsUntil', () => {
  const FINAL = '2027-04-01T07:00:00Z'
  it('counts calendar months on Kiva’s calendar, the way the chart lists them', () => {
    expect(monthsUntil(FINAL, new Date('2026-12-05T06:30:00Z'))).toBe(4) // 4 December in Utah: December to April
    expect(monthsUntil(FINAL, new Date('2026-12-31T23:00:00Z'))).toBe(4) // 31 December, 3 p.m. in San Francisco
    expect(monthsUntil(FINAL, new Date('2027-01-01T09:00:00Z'))).toBe(3) // 1 January there
    expect(monthsUntil(FINAL, new Date('2027-04-20T12:00:00Z'))).toBe(0)
  })

  it('is 0 for a final repayment already past, not the months since it', () => {
    expect(monthsUntil(FINAL, new Date('2027-06-15T12:00:00Z'))).toBe(0)
  })
})
