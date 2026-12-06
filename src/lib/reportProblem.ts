/**
 * Failures the page handles itself, sent to the error collector.
 *
 * A failure the page absorbs (shown as "could not be read", or simply skipped)
 * never reaches the window's error handlers, so without this it leaves no trace:
 * after the release of 2026-10-14 every portfolio-balancing read failed for 29 hours,
 * and nothing was recorded until a lender filed an issue 26 hours in. The error
 * collector (src/lib/rum/errors.ts) keeps each, one row per message with a count.
 *
 * A message names the failure and the reason, never a lender, a loan id, an
 * address or a count, so one cause is one row however often it happens.
 */

/**
 * The reason in a few words: "HTTP 502" for a refused request, else the error's
 * first line. Never throws: it runs inside catch handlers, which must go on to
 * their own recovery whatever was thrown at them.
 */
export function reasonOf(error: unknown): string {
  try {
    const status = (error as { status?: unknown } | null)?.status
    if (typeof error === 'object' && Number.isInteger(status) && (status as number) >= 0 && (status as number) < 1000) return `HTTP ${status}`
    const message = (error as { message?: unknown } | null)?.message
    const text = typeof message === 'string' ? message : typeof error === 'string' ? error : ''
    return text.trim().split('\n', 1)[0].slice(0, 120) || 'unknown reason'
  } catch {
    return 'unknown reason'
  }
}

/** The error reportError is given for a problem, named so in the console. */
export class ReportedProblem extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReportedProblem'
  }
}

/** The very errors reportProblem handed to reportError: an error is never judged by its name. */
const handedToReportError = new WeakSet<object>()

/**
 * True for an error reportProblem handed to reportError, whose event the collector skips
 * since it keeps the problem from sendProblemsTo. An error that only looks like one (an
 * uncaught ReportedProblem, or another error so named) is not. Never throws.
 */
export function isReportedProblem(error: unknown): boolean {
  try {
    return typeof error === 'object' && error !== null && handedToReportError.has(error)
  } catch {
    return false
  }
}

/**
 * Problems reported before the error collector listens, each message with how often:
 * at most MAX_HELD messages, each counted to MAX_REPEATS. The stores report as their
 * modules load (a stored copy whose balancer lists could not be dropped), and the
 * production bundle evaluates their chunk before the code that starts the collector,
 * wherever main.tsx imports it. The collector takes these when it starts (sendProblemsTo);
 * null from then on.
 */
const MAX_HELD = 20
const MAX_REPEATS = 100
let held: Map<string, number> | null = new Map()
let sink: ((message: string) => void) | null = null

/**
 * Report a failure the page handled itself. Never throws.
 *
 * The collector gets the message itself (sendProblemsTo), not the browser's error event,
 * so a problem is one row whichever browser reports it and whether it was reported before
 * the collector listened or after: each engine words an error event its own way, and one
 * without reportError makes none. reportError is still called, for the console and for
 * any other listener; the collector skips that event (isReportedProblem).
 */
export function reportProblem(message: string): void {
  try {
    if (sink) sink(message)
    else if (held) {
      const seen = held.get(message)
      if (seen !== undefined) held.set(message, Math.min(seen + 1, MAX_REPEATS))
      else if (held.size < MAX_HELD) held.set(message, 1)
    }
  } catch {
    // Reporting a problem must never become one.
  }
  try {
    const report = (globalThis as { reportError?: (e: unknown) => void }).reportError
    if (typeof report === 'function') {
      const error = new ReportedProblem(message)
      handedToReportError.add(error)
      report(error)
    }
  } catch {
    // Reporting a problem must never become one.
  }
}

/**
 * Hands `keep` the problems reported before it was given, as often as each was, then each
 * problem as it is reported, until the returned function is called. The error collector
 * (installErrorReporting) is the one keeper. Never throws.
 */
export function sendProblemsTo(keep: (message: string) => void): () => void {
  const replay = held
  held = null
  sink = keep
  for (const [message, times] of replay ?? []) {
    for (let i = 0; i < times; i++) {
      try {
        keep(message)
      } catch {
        // Reporting a problem must never become one.
      }
    }
  }
  return () => {
    if (sink === keep) sink = null
  }
}
