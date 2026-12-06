import { reasonOf, reportProblem } from './reportProblem'

/**
 * Drops balancer lists from a copy kept in this browser's storage, in place. No search
 * keeps a list (portfolio_balancers_apply_from_the_lender_portfolio): one stored by an
 * earlier version was worked out for whichever lender was set then.
 *
 * It reads the copy as it is at that moment and, in the same step, writes it back only
 * when `strip` returns something other than what it was given (`strip` returns its
 * argument when there is nothing to drop), so it cleans what is stored then rather than
 * this page's older snapshot. Web storage has no atomic read-and-write across tabs: a
 * write another tab makes between these two calls is lost, as it is to any save here.
 * A copy that cannot be read or written is reported and left as it is: every reader
 * drops the lists again, and the filter never applies one.
 */
export function dropStoredBalancerLists(key: string, strip: (stored: unknown) => unknown): void {
  if (typeof window === 'undefined') return
  try {
    const raw = window.localStorage.getItem(key)
    if (raw == null) return
    const stored: unknown = JSON.parse(raw)
    const kept = strip(stored)
    if (kept !== stored) window.localStorage.setItem(key, JSON.stringify(kept))
  } catch (e) {
    reportProblem(`Dropping stored balancer lists failed: ${reasonOf(e)}`)
  }
}
