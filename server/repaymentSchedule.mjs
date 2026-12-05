/**
 * A loan's repayment schedule by month: the one implementation the server's batch
 * (klCore.mjs processLoan) and the browser's own processing of a loan fetched from
 * Kiva (src/api/kivajs/ResultProcessors.ts) both use, and what the loan page and
 * the basket read their months and milestones from.
 *
 * Kiva gives a due date as midnight in its own time zone, US Pacific:
 * 2027-02-01T08:00:00Z is 1 February. A due date's month is read in that zone. It
 * is not read in the zone of whatever is running the code: on a machine west of
 * Pacific (Hawaii) that instant is still 31 January.
 *
 * A month is kept as 00:00 UTC on its first day and shown with MONTH_FORMAT, which
 * formats in UTC, so every reader sees the same month. It is not kept as midnight
 * in the zone of the machine that made it: the server's zone (UTC on Heroku) is not
 * the reader's, and 00:00 UTC on 1 February is 31 January everywhere in the Americas.
 */

export const KIVA_TIME_ZONE = 'America/Los_Angeles'

/** Intl options that show a repayment month (00:00 UTC on its first day) as the same month for every reader. */
export const MONTH_FORMAT = Object.freeze({ month: 'short', year: 'numeric', timeZone: 'UTC' })

const kivaCalendar = new Intl.DateTimeFormat('en-US', { timeZone: KIVA_TIME_ZONE, year: 'numeric', month: 'numeric' })
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// A batch holds a few thousand loans whose due dates share a few hundred instants.
const monthOfInstant = new Map()
const MONTH_CACHE_MAX = 10_000

// A date written without a time zone ('2027-04-01', '2027-04-01T00:00:00') names its
// day in its own digits. Parsed by Date it would be midnight UTC (a date) or midnight
// where the code runs (a date and time), which is the day before on Kiva's calendar
// in one place and not in another. Kiva itself writes an instant with a Z.
const WRITTEN_DATE = /^(\d{4})-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?)?$/i

/**
 * A due date as an instant (milliseconds), NaN for one that is not a date. A date
 * written without a time zone is taken as noon UTC on its day, which is that same
 * day on Kiva's calendar, so kivaMonth() of the instant is the month it was written in.
 */
export function kivaInstant(value) {
  if (value === null || value === undefined || value === '') return NaN
  if (typeof value === 'string') {
    const written = WRITTEN_DATE.exec(value.trim())
    if (written) {
      const zone = written[7]
      const [year, month, day, hour, minute, second] = written.slice(1, 7).map((part) => (part === undefined ? undefined : Number(part)))
      const noon = Date.UTC(year, month - 1, day ?? 1, 12)
      const d = new Date(noon)
      // Date.UTC and Date both roll an impossible date over: '2027-13-01' would be
      // January 2028 and '2027-02-29T08:00:00Z' 1 March.
      if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== (day ?? 1)) return NaN
      if ((hour ?? 0) > 23 || (minute ?? 0) > 59 || (second ?? 0) > 59) return NaN
      return zone ? new Date(value.trim()).getTime() : noon
    }
  }
  return value instanceof Date ? value.getTime() : new Date(value).getTime()
}

/**
 * The month on Kiva's calendar that a date falls in, as 00:00 UTC on its first day
 * (milliseconds). NaN for a value that is not a date: null, undefined and '' are not
 * dates here, though `new Date(null)` is 1 January 1970 (kivaInstant).
 */
export function kivaMonth(value) {
  const ms = kivaInstant(value)
  if (!Number.isFinite(ms)) return NaN
  let month = monthOfInstant.get(ms)
  if (month === undefined) {
    const parts = kivaCalendar.formatToParts(ms)
    const year = Number(parts.find((p) => p.type === 'year').value)
    const monthIndex = Number(parts.find((p) => p.type === 'month').value) - 1
    month = Date.UTC(year, monthIndex, 1)
    if (monthOfInstant.size >= MONTH_CACHE_MAX) monthOfInstant.clear()
    monthOfInstant.set(ms, month)
  }
  return month
}

/** 'Feb-2027' for a repayment month: the key the basket adds loans' months up by. */
export function monthLabel(month) {
  const d = new Date(month)
  return `${SHORT_MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`
}

/**
 * Whole calendar months from this month to the month of `date`, on Kiva's calendar:
 * a final repayment on 1 April is 4 months off all through December. It counts
 * months the way the chart lists them, so "Final repayment in" and the chart's last
 * month agree; it does not count elapsed days (3 months and 27 days would read as 3,
 * a month before the chart's last bar). A date already past is 0, not the months
 * since it. NaN for a value that is not a date.
 */
export function monthsUntil(date, now = Date.now()) {
  const to = new Date(kivaMonth(date))
  const from = new Date(kivaMonth(now))
  return Math.max(0, (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth()))
}

/**
 * monthsUntil for a repayment month (00:00 UTC on its first day, as kl_repayments
 * holds it), which is read as the UTC month it names: on Kiva's calendar that instant
 * is still the last day of the month before. The loan page counts "Final repayment in"
 * this way from the last month its chart draws, so the two cannot disagree.
 */
export function monthsUntilMonth(month, now = Date.now()) {
  const to = new Date(month)
  if (!Number.isFinite(to.getTime())) return NaN
  const from = new Date(kivaMonth(now))
  return Math.max(0, (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth()))
}

const cents = (amount) => Math.round(amount * 100) / 100

/**
 * The first month by which `share` percent of the loan is scheduled to be back, and
 * the percent back by then; null when the schedule never reaches it. Reads the
 * `percent` each month carries, so it answers the same from a schedule worked out
 * here, from one the server sent (dates as strings), or from one held in a cache.
 */
export function monthWhenBack(months, share) {
  const month = (months || []).find((m) => typeof m.percent === 'number' && m.percent >= share)
  return month ? { date: new Date(month.date), percent: parseFloat(month.percent.toFixed(2)) } : null
}

/**
 * Kiva's scheduled payments added up by month, from the first month with money due
 * to the last, a month with nothing due in between included (as 0). Each month
 * carries the percent of the loan back by its end. Also the milestones the
 * filters and the loan page show, read from those months, and the final repayment:
 * the latest due date itself, so the final-repayment filter and sort keep the day.
 * Returns null for a schedule without a due date.
 */
export function repaymentSchedule(scheduledPayments, loanAmount) {
  const byMonth = new Map()
  let finalMs = -Infinity
  for (const p of scheduledPayments || []) {
    const ms = kivaInstant(p?.due_date)
    if (!Number.isFinite(ms)) continue
    const month = kivaMonth(ms)
    byMonth.set(month, (byMonth.get(month) ?? 0) + (Number(p.amount) || 0))
    if (ms > finalMs) finalMs = ms
  }
  if (!byMonth.size) return null

  const due = [...byMonth.keys()].sort((a, b) => a - b)
  const first = due.find((m) => byMonth.get(m) > 0) ?? due[0]
  const last = due[due.length - 1]
  const months = []
  let backSoFar = 0
  for (let at = new Date(first); at.getTime() <= last; at = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1))) {
    const month = at.getTime()
    const amount = cents(byMonth.get(month) ?? 0)
    backSoFar = cents(backSoFar + amount)
    months.push({ date: new Date(month), display: monthLabel(month), amount, percent: (backSoFar * 100) / loanAmount })
  }

  const half = monthWhenBack(months, 50)
  const threeQuarters = monthWhenBack(months, 75)
  return {
    months,
    halfBack: half?.date ?? null,
    halfBackPercent: half?.percent,
    seventyFiveBack: threeQuarters?.date ?? null,
    seventyFiveBackPercent: threeQuarters?.percent,
    finalRepayment: new Date(finalMs),
  }
}

/**
 * Everything a loan carries about its schedule, worked out from Kiva's scheduled
 * payments: its months (kl_repayments), its milestones, its final repayment and the
 * months left to it. Every field is set, null where the schedule says nothing (no
 * payments, or never 75% back), so a loan whose schedule changed loses the facts of
 * the old one when the new ones are merged over it. kls_repaid_in is left undefined,
 * not null, for a loan without a final repayment: the range filters read null as 0.
 */
export function repaymentFields(scheduledPayments, loanAmount, now = Date.now()) {
  const s = repaymentSchedule(scheduledPayments, loanAmount)
  return {
    kl_repayments: s?.months ?? [],
    kls_half_back: s?.halfBack ?? null,
    kls_half_back_actual: s?.halfBackPercent ?? null,
    kls_75_back: s?.seventyFiveBack ?? null,
    kls_75_back_actual: s?.seventyFiveBackPercent ?? null,
    kls_final_repayment: s?.finalRepayment ?? null,
    kls_repaid_in: s ? monthsUntil(s.finalRepayment, now) : undefined,
  }
}
