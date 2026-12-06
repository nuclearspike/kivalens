// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * The stores read the browser's storage as their modules load, and report what they
 * could not do (reportProblem). Error reporting starts in early.ts, which main.tsx
 * imports before anything else, so those reports reach the collector. Codex round 3,
 * 2026-12-06: with reporting installed in main.tsx's own body, after its imports had
 * loaded every store, a refused History write at load was never kept.
 */

const originalReportError = (globalThis as { reportError?: unknown }).reportError

afterEach(() => {
  vi.restoreAllMocks()
  vi.doUnmock('./config')
  vi.resetModules()
  localStorage.clear()
  ;(globalThis as { reportError?: unknown }).reportError = originalReportError
})

describe('error reporting at page load', () => {
  it('main.tsx imports early.ts before any other module', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/main.tsx'), 'utf8')
    const first = source.match(/^import\s.*?from\s+['"]([^'"]+)['"]|^import\s+['"]([^'"]+)['"]/m)
    expect(first?.[1] ?? first?.[2]).toBe('./lib/rum/early')
  })

  it('keeps a problem a store reports while it loads', async () => {
    // What the browser's reportError does: an error event at the window.
    if (typeof (globalThis as { reportError?: unknown }).reportError !== 'function') {
      ;(globalThis as { reportError?: unknown }).reportError = (e: Error) =>
        dispatchEvent(new ErrorEvent('error', { error: e, message: e.message }))
    }
    vi.resetModules()
    vi.doMock('./config', async (load) => ({ ...(await load<typeof import('./config')>()), shouldMeasure: () => true }))
    const entry = { at: 1, criteria: { loan: {}, partner: {}, portfolio: { pb_country: { enabled: true, values: ['Kenya'] } } } }
    localStorage.setItem('kl_criteria_history', JSON.stringify({ version: 1, entries: [entry] }))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    await import('./early')
    await import('../../stores/criteriaHistoryStore')
    const { takeErrors } = await import('./errors')

    expect(takeErrors().map((e) => e.message)).toContainEqual(expect.stringMatching(/^Dropping stored balancer lists failed: QuotaExceededError/))
  })
})
