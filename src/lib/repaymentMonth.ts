/**
 * Which calendar month a row of a loan's repayment schedule belongs to.
 *
 * The month is read from the row's `display` ('Feb-2027'), which whoever built
 * the schedule wrote in the same clock it grouped the payments by. It is not
 * read from `date`: the server dates each month at midnight UTC on the 1st, and
 * that instant is still the last evening of the month before anywhere west of
 * Greenwich, so a month taken from it in the reader's clock is a month early
 * for every lender in the Americas.
 */

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

export interface RepaymentRow {
  display?: string
  date?: Date | string | number
}

/** Months since year 0, so that consecutive months differ by one. */
export function repaymentMonthIndex(row: RepaymentRow): number | null {
  const named = /^([A-Za-z]{3})-(\d{4})$/.exec(row.display ?? '')
  if (named) {
    const month = MONTH_NAMES.indexOf(named[1].toLowerCase())
    if (month >= 0) return Number(named[2]) * 12 + month
  }
  if (row.date === undefined || row.date === null) return null
  const when = new Date(row.date)
  if (Number.isNaN(when.getTime())) return null
  return when.getFullYear() * 12 + when.getMonth()
}

/**
 * A time inside that month in the reader's own clock, for formatting its name.
 * The 1st at local midnight: a date formatter working in local time names the
 * month it was asked about.
 */
export function monthIndexToDate(index: number): number {
  return new Date(Math.floor(index / 12), index % 12, 1).getTime()
}

/** The time to format a schedule row's month from; null when the row names no month. */
export function repaymentMonthDate(row: RepaymentRow): number | null {
  const index = repaymentMonthIndex(row)
  return index === null ? null : monthIndexToDate(index)
}

/**
 * A length of time in months, said the way a person would: '8 months',
 * '4 years', '4 years, 2 months', in the reader's language.
 */
export function formatMonthSpan(locale: string, months: number): string {
  const unit = (value: number, name: 'year' | 'month') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'long' }).format(value)
  const years = Math.floor(months / 12)
  const rest = months % 12
  if (years === 0) return unit(rest, 'month')
  if (rest === 0) return unit(years, 'year')
  return new Intl.ListFormat(locale, { style: 'narrow', type: 'unit' }).format([
    unit(years, 'year'),
    unit(rest, 'month'),
  ])
}
