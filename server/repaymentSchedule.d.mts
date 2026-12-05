// Type surface for server/repaymentSchedule.mjs, which the TS client imports.

/** Kiva's calendar: a due date is midnight in this zone. */
export declare const KIVA_TIME_ZONE: 'America/Los_Angeles'

/** Intl options that show a repayment month (00:00 UTC on its first day) as the same month for every reader. */
export declare const MONTH_FORMAT: Readonly<Intl.DateTimeFormatOptions>

export interface RepaymentMonth {
  /** 00:00 UTC on the month's first day. */
  date: Date
  /** 'Feb-2027'. */
  display: string
  amount: number
  /** Percent of the loan back by the end of this month. */
  percent: number
}

export interface RepaymentSchedule {
  months: RepaymentMonth[]
  halfBack: Date | null
  halfBackPercent?: number
  seventyFiveBack: Date | null
  seventyFiveBackPercent?: number
  /** The latest due date itself (not its month). */
  finalRepayment: Date
}

/** The month on Kiva's calendar a date falls in, as 00:00 UTC on its first day (ms); NaN for a non-date. */
export declare function kivaMonth(value: Date | string | number): number
/** 'Feb-2027' for a repayment month. */
export declare function monthLabel(month: number | Date): string
/** Whole calendar months from this month to the month of `date`, on Kiva's calendar; never negative. */
export declare function monthsUntil(date: Date | string | number, now?: Date | number): number
/** The first month by which `share` percent is back, and the percent back by then; null when never. */
export declare function monthWhenBack(
  months: ReadonlyArray<{ date: Date | string | number; percent?: number }> | null | undefined,
  share: number,
): { date: Date; percent: number } | null
/** Kiva's scheduled payments by month, with the milestones and the final repayment; null without a due date. */
export declare function repaymentSchedule(
  scheduledPayments: ReadonlyArray<{ due_date: string; amount: number }> | null | undefined,
  loanAmount: number,
): RepaymentSchedule | null
