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

/** A due date as an instant (ms); a date written without a zone is noon UTC on its day; NaN for null, '' or a non-date. */
export declare function kivaInstant(value: Date | string | number | null | undefined): number
/** The month on Kiva's calendar a date falls in, as 00:00 UTC on its first day (ms); NaN for a non-date. */
export declare function kivaMonth(value: Date | string | number | null | undefined): number
/** 'Feb-2027' for a repayment month. */
export declare function monthLabel(month: number | Date): string
/** Whole calendar months from this month to the month of `date`, on Kiva's calendar; 0 once it has passed. */
export declare function monthsUntil(date: Date | string | number, now?: Date | number): number
/** monthsUntil for a repayment month (00:00 UTC on its first day), read as the UTC month it names. */
export declare function monthsUntilMonth(month: Date | string | number, now?: Date | number): number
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

export interface RepaymentFields {
  kl_repayments: RepaymentMonth[]
  kls_half_back: Date | null
  kls_half_back_actual: number | null
  kls_75_back: Date | null
  kls_75_back_actual: number | null
  kls_final_repayment: Date | null
  /** Undefined, not null, without a final repayment: the range filters read null as 0. */
  kls_repaid_in: number | undefined
}
/** Every schedule fact a loan carries, null where the schedule says nothing. */
export declare function repaymentFields(
  scheduledPayments: ReadonlyArray<{ due_date: string; amount: number }> | null | undefined,
  loanAmount: number,
  now?: Date | number,
): RepaymentFields
