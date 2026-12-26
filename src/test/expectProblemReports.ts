import { expect, onTestFinished, vi } from 'vitest'
import { isReportedProblem } from '../lib/reportProblem'

// jsdom 31 sends reportError to Vitest as an uncaught exception. Only intercept
// the handled failures this test triggers. Other errors still reach Vitest.
export function expectProblemReports(...prefixes: string[]) {
  const original = globalThis.reportError
  const seen = new Set<string>()
  const spy = vi.spyOn(globalThis, 'reportError').mockImplementation((error: unknown) => {
    const match = isReportedProblem(error) && error instanceof Error &&
      prefixes.find((prefix) => error.message.startsWith(prefix))
    if (match) seen.add(match)
    else original.call(globalThis, error)
  })
  onTestFinished(() => {
    spy.mockRestore()
    expect(seen).toEqual(new Set(prefixes))
  })
}
