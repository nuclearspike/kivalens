// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * The stores read the browser's storage as their modules load, and report what they could
 * not do (reportProblem). The production bundle evaluates the stores' shared chunk before
 * the entry code that starts error reporting (early.ts), so reportProblem holds what is
 * reported before then and the collector takes it when it starts. Codex round 3,
 * 2026-12-06: a refused History write at load was never kept.
 */

const originalReportError = (globalThis as { reportError?: unknown }).reportError

/**
 * reportError as Chromium dispatches it: an error event whose message is "Uncaught Error:
 * <message>" and whose script is the one the Error was made in (analysis/2026-10-16_guardrails/
 * reporterror-check.md). The script stands in as the line of the stack that made it.
 */
function chromiumReportError() {
  ;(globalThis as { reportError?: unknown }).reportError = (e: Error) => {
    const made = String(e.stack ?? '').split('\n').find((l) => /reportProblem/.test(l)) ?? ''
    dispatchEvent(new ErrorEvent('error', { error: e, message: `Uncaught Error: ${e.message}`, filename: made.trim(), lineno: 1 }))
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.doUnmock('./config')
  vi.resetModules()
  localStorage.clear()
  ;(globalThis as { reportError?: unknown }).reportError = originalReportError
})

describe('error reporting at page load', () => {
  it('main.tsx imports early.ts before any other module, so it starts before the rest of its bundle', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/main.tsx'), 'utf8')
    const first = source.match(/^import\s.*?from\s+['"]([^'"]+)['"]|^import\s+['"]([^'"]+)['"]/m)
    expect(first?.[1] ?? first?.[2]).toBe('./lib/rum/early')
  })

  it('keeps a problem a store reports while it loads, before reporting starts, as the production bundle orders them', async () => {
    // What the browser's reportError does: an error event at the window.
    chromiumReportError()
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    const entry = { at: 1, criteria: { loan: {}, partner: {}, portfolio: { pb_country: { enabled: true, values: ['Kenya'] } } } }
    localStorage.setItem('kl_criteria_history', JSON.stringify({ version: 1, entries: [entry] }))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    // Before reporting starts nothing listens: the browser only logs the error event.
    const unheard = (e: Event) => e.preventDefault()
    addEventListener('error', unheard)
    await import('../../stores/criteriaHistoryStore')
    removeEventListener('error', unheard)
    await import('./early')
    const { takeErrors } = await import('./errors')

    expect(takeErrors().map((e) => e.message)).toEqual([expect.stringMatching(/^Uncaught Error: Dropping stored balancer lists failed: QuotaExceededError/)])
  })

  it('counts a problem reported before it starts and again after it in one row', async () => {
    // A held report is sent again through the same reportError call a live one uses, so the
    // browser builds the same error event (message, script, line) and the collector keeps
    // one row with a count, not one row per path.
    chromiumReportError()
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    const { reportProblem } = await import('../reportProblem')
    const unheard = (e: Event) => e.preventDefault()
    addEventListener('error', unheard)
    reportProblem('Dropping stored balancer lists failed: QuotaExceededError')
    removeEventListener('error', unheard)
    await import('./early')
    reportProblem('Dropping stored balancer lists failed: QuotaExceededError')
    const { takeErrors } = await import('./errors')
    expect(takeErrors()).toEqual([expect.objectContaining({ message: 'Uncaught Error: Dropping stored balancer lists failed: QuotaExceededError', count: 2 })])
  })

  it('keeps a problem reported after it starts once, from its error event', async () => {
    chromiumReportError()
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    await import('./early')
    const { reportProblem } = await import('../reportProblem')
    const { takeErrors } = await import('./errors')
    reportProblem('Reading portfolio figures from Kiva failed: HTTP 502')
    expect(takeErrors()).toEqual([expect.objectContaining({ message: 'Uncaught Error: Reading portfolio figures from Kiva failed: HTTP 502', count: 1 })])
  })
})
