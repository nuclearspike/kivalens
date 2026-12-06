/**
 * Failures the page handles itself, sent to the error collector.
 *
 * A failure the page absorbs (shown as "could not be read", or simply skipped)
 * never reaches the window's error handlers, so without this it leaves no trace:
 * after the release of 2026-10-14 every portfolio-balancing read failed for 29 hours,
 * and nothing was recorded until a lender filed an issue 26 hours in. reportError
 * dispatches an error event,
 * which src/lib/rum/errors.ts keeps, one row per message with a count.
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

/**
 * Problems reported before the error collector listens, each message with how often:
 * at most MAX_HELD messages, each counted to MAX_REPEATS. The stores report as their
 * modules load (a stored copy whose balancer lists could not be dropped), and the
 * production bundle evaluates their chunk before the code that starts the collector,
 * wherever main.tsx imports it. The collector replays these when it starts
 * (replayProblemsReportedBeforeListening); null from then on.
 */
const MAX_HELD = 20
const MAX_REPEATS = 100
let held: Map<string, number> | null = new Map()

/**
 * The one place a problem reaches the browser's reportError, so a replayed report makes
 * the same error event, message, script and line, as one made live, and the collector
 * counts both in one row.
 */
function send(message: string): void {
  const report = (globalThis as { reportError?: (e: unknown) => void }).reportError
  if (typeof report === 'function') report(new Error(message))
}

/** Report a failure the page handled itself. Never throws. */
export function reportProblem(message: string): void {
  try {
    if (held) {
      const seen = held.get(message)
      if (seen !== undefined) held.set(message, Math.min(seen + 1, MAX_REPEATS))
      else if (held.size < MAX_HELD) held.set(message, 1)
    }
    send(message)
  } catch {
    // Reporting a problem must never become one.
  }
}

/**
 * Reports again, once the error collector listens (installErrorReporting), the problems
 * reported before it did, as often as each was. After that it hears each report as it is
 * made. A browser without reportError makes no error event, so there each held message
 * goes to `keep` instead, the collector's own record. Never throws.
 */
export function replayProblemsReportedBeforeListening(keep: (message: string) => void): void {
  const replay = held
  held = null
  if (!replay) return
  const viaEvent = typeof (globalThis as { reportError?: unknown }).reportError === 'function'
  for (const [message, times] of replay) {
    for (let i = 0; i < times; i++) {
      try {
        if (viaEvent) send(message)
        else keep(message)
      } catch {
        // Reporting a problem must never become one.
      }
    }
  }
}
