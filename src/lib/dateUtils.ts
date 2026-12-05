import { addMonths as dfnsAddMonths, startOfDay } from 'date-fns'

/**
 * Returns today's date at midnight.
 */
export function today(): Date {
  return startOfDay(new Date())
}

/**
 * Adds (or subtracts) months to a date. Handles end-of-month overflow
 * (e.g. Jan 31 + 1 month = Feb 28/29).
 * Returns a new Date.
 */
export function addMonths(date: Date, months: number): Date {
  return dfnsAddMonths(date, months)
}

/**
 * Returns true if `date` is strictly after `other`.
 */
export function isAfter(date: Date, other: Date): boolean {
  return date.getTime() > other.getTime()
}

/**
 * Returns true if `date` is strictly before `other`.
 */
export function isBefore(date: Date, other: Date): boolean {
  return date.getTime() < other.getTime()
}

