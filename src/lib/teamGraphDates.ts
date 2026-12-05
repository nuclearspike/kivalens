import { KIVA_TIME_ZONE } from '../../server/repaymentSchedule.mjs'

// A team graph's dates are moments Kiva recorded. They are shown on Kiva's calendar, so a join at
// 2012-04-30 16:36 UTC is 30 April for every reader, not 1 May in Tokyo.

/** "Aug 2008" on the time axis; not "Aug 08", which reads as the eighth of August. */
export function teamGraphMonth(value: number, locale: string): string {
  return new Date(value).toLocaleDateString(locale, { month: 'short', year: 'numeric', timeZone: KIVA_TIME_ZONE })
}

/** The day of a reading, in the tooltip. */
export function teamGraphDay(value: number, locale: string): string {
  return new Date(value).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: KIVA_TIME_ZONE })
}
