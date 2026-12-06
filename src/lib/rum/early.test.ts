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
 * reporterror-check.md). The script stands in as the line of the stack that made it. The
 * collector keeps a handled problem from its message, not from this event, so it is one row
 * in every browser.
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

    expect(takeErrors().map((e) => e.message)).toEqual(['Dropping stored balancer lists failed: QuotaExceededError'])
  })

  async function heldThenLive(message: string) {
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    const { reportProblem } = await import('../reportProblem')
    const unheard = (e: Event) => e.preventDefault()
    addEventListener('error', unheard)
    reportProblem(message)
    removeEventListener('error', unheard)
    await import('./early')
    reportProblem(message)
    return (await import('./errors')).takeErrors()
  }

  it('counts a problem reported before it starts and again after it in one row', async () => {
    chromiumReportError()
    const rows = await heldThenLive('Dropping stored balancer lists failed: QuotaExceededError')
    expect(rows).toEqual([expect.objectContaining({ message: 'Dropping stored balancer lists failed: QuotaExceededError', count: 2, source: 'reportProblem', line: undefined })])
  })

  it('makes the same row in a browser without reportError, so one problem is one row in every browser', async () => {
    // Codex rounds 7 and 8: the held reports made one row there and Chromium's events another.
    delete (globalThis as { reportError?: unknown }).reportError
    const rows = await heldThenLive('Dropping stored balancer lists failed: QuotaExceededError')
    expect(rows).toEqual([expect.objectContaining({ message: 'Dropping stored balancer lists failed: QuotaExceededError', count: 2, source: 'reportProblem', line: undefined })])
  })

  it('keeps a problem and an unhandled rejection with the same message as two rows, the rejection with its stack', async () => {
    // Codex round 9: the problem, kept first, took the rejection's count and dropped its stack.
    chromiumReportError()
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    await import('./early')
    const { reportProblem } = await import('../reportProblem')
    const { takeErrors } = await import('./errors')
    reportProblem('Load failed')
    const rejected = new TypeError('Load failed')
    dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: rejected }))
    const rows = takeErrors()
    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual(expect.objectContaining({ message: 'Load failed', source: 'reportProblem', count: 1 }))
    expect(rows).toContainEqual(expect.objectContaining({ message: 'Load failed', source: undefined, stack: expect.stringContaining('TypeError'), count: 1 }))
  })

  it('keeps a rejection apart from a problem whatever its message holds', async () => {
    // Codex round 10: a rejection whose message began "reportProblem\u0000" matched the
    // problem's key, and the two became one row.
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    await import('./early')
    const { reportProblem } = await import('../reportProblem')
    const { takeErrors } = await import('./errors')
    reportProblem('Load failed')
    dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new TypeError('reportProblem\u0000Load failed') }))
    expect(takeErrors()).toHaveLength(2)
  })

  it('keeps a problem apart from an uncaught error whose script is named like its source', async () => {
    // Codex round 11: a script named "reportProblem" (by sourceURL) threw the problem's message,
    // and the page counted both in the problem's row, without the error's stack or line.
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    await import('./early')
    const { reportProblem } = await import('../reportProblem')
    const { takeErrors } = await import('./errors')
    reportProblem('Load failed')
    const thrown = new TypeError('Load failed')
    dispatchEvent(new ErrorEvent('error', { error: thrown, message: 'Load failed', filename: 'reportProblem', lineno: 3 }))
    const rows = takeErrors()
    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual(expect.objectContaining({ message: 'Load failed', source: 'reportProblem', line: undefined, count: 1 }))
    expect(rows).toContainEqual(expect.objectContaining({ message: 'Load failed', source: 'reportProblem', line: 3, stack: expect.stringContaining('TypeError'), count: 1 }))
  })

  it('keeps an uncaught error that is only named like a reported problem', async () => {
    // Codex round 9: the collector skipped any error named ReportedProblem.
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    await import('./early')
    const { ReportedProblem } = await import('../reportProblem')
    const { takeErrors } = await import('./errors')
    const lookalike = new ReportedProblem('thrown, not reported')
    dispatchEvent(new ErrorEvent('error', { error: lookalike, message: 'Uncaught ReportedProblem: thrown, not reported', filename: 'https://www.kivalens.org/assets/index.js', lineno: 91 }))
    expect(takeErrors()).toEqual([expect.objectContaining({ message: 'Uncaught ReportedProblem: thrown, not reported', line: 91 })])
  })

  it('still keeps an error the page did not handle from its event, with its script and line', async () => {
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    await import('./early')
    const { takeErrors } = await import('./errors')
    dispatchEvent(new ErrorEvent('error', { error: new TypeError('x is undefined'), message: 'Uncaught TypeError: x is undefined', filename: 'https://www.kivalens.org/assets/index.js', lineno: 7 }))
    expect(takeErrors()).toEqual([expect.objectContaining({ message: 'Uncaught TypeError: x is undefined', line: 7, count: 1 })])
  })

  it('keeps a problem reported after it starts once, though its error event reaches the collector too', async () => {
    chromiumReportError()
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    await import('./early')
    const { reportProblem } = await import('../reportProblem')
    const { takeErrors } = await import('./errors')
    reportProblem('Reading portfolio figures from Kiva failed: HTTP 502')
    expect(takeErrors()).toEqual([expect.objectContaining({ message: 'Reading portfolio figures from Kiva failed: HTTP 502', count: 1 })])
  })
})
