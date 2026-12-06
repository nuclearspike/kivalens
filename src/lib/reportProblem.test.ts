import { afterEach, describe, expect, it, vi } from 'vitest'
import { reasonOf, reportProblem } from './reportProblem'
import { HttpStatusError } from '../api/kivajs/kivaBase'

afterEach(() => {
  delete (globalThis as { reportError?: unknown }).reportError
})

describe('reportProblem', () => {
  it('hands the error collector an Error with the message as given', () => {
    const seen: unknown[] = []
    ;(globalThis as { reportError?: (e: unknown) => void }).reportError = (e) => seen.push(e)
    reportProblem('Reading portfolio figures from Kiva failed: HTTP 502')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBeInstanceOf(Error)
    expect((seen[0] as Error).message).toBe('Reading portfolio figures from Kiva failed: HTTP 502')
  })

  it('never throws: not with no collector, and not when the collector throws', () => {
    expect(() => reportProblem('x')).not.toThrow()
    ;(globalThis as { reportError?: (e: unknown) => void }).reportError = () => {
      throw new Error('collector broke')
    }
    expect(() => reportProblem('x')).not.toThrow()
  })
})

describe('problems reported before the error collector listens', () => {
  it('are handed to it when it starts, as often as each was, at most 20 messages; then each as it is reported', async () => {
    vi.resetModules()
    const fresh = await import('./reportProblem')
    for (let i = 0; i < 25; i++) fresh.reportProblem(`problem ${i}`)
    fresh.reportProblem('problem 0')
    fresh.reportProblem('problem 0')
    const kept: string[] = []
    const stop = fresh.sendProblemsTo((m) => kept.push(m))
    expect(kept).toHaveLength(22)
    expect(kept.slice(0, 3)).toEqual(['problem 0', 'problem 0', 'problem 0'])
    expect(new Set(kept).size).toBe(20)
    fresh.reportProblem('after')
    expect(kept.at(-1)).toBe('after')
    stop()
    fresh.reportProblem('once it stopped')
    expect(kept).not.toContain('once it stopped')
  })

  it('reach it in a browser without reportError, held and live alike', async () => {
    // Codex round 6: replaying through a missing reportError dropped every held report;
    // round 8: a report made there after the collector started reached nothing.
    vi.resetModules()
    delete (globalThis as { reportError?: unknown }).reportError
    const fresh = await import('./reportProblem')
    fresh.reportProblem('Dropping stored balancer lists failed: QuotaExceededError')
    const kept: string[] = []
    fresh.sendProblemsTo((m) => kept.push(m))
    fresh.reportProblem('Dropping stored balancer lists failed: QuotaExceededError')
    expect(kept).toEqual(['Dropping stored balancer lists failed: QuotaExceededError', 'Dropping stored balancer lists failed: QuotaExceededError'])
  })

  it('are told from errors the page did not handle by the very error handed to reportError, never by name', async () => {
    // Codex round 9: judging by name dropped an unrelated uncaught error so named.
    const { ReportedProblem, isReportedProblem, reportProblem: report } = await import('./reportProblem')
    const handed: unknown[] = []
    ;(globalThis as { reportError?: (e: unknown) => void }).reportError = (e) => handed.push(e)
    report('Reading portfolio figures from Kiva failed: HTTP 502')
    expect(handed).toHaveLength(1)
    expect(isReportedProblem(handed[0])).toBe(true)
    for (const other of [new ReportedProblem('x'), { name: 'ReportedProblem' }, new Error('x'), null, undefined, 'ReportedProblem']) expect(isReportedProblem(other)).toBe(false)
  })
})

describe('reasonOf', () => {
  it('gives the status of a refused request, and the first line of anything else', () => {
    expect(reasonOf(new HttpStatusError(502))).toBe('HTTP 502')
    expect(reasonOf(new Error('Failed to fetch\nat somewhere'))).toBe('Failed to fetch')
    expect(reasonOf('timeout')).toBe('timeout')
    expect(reasonOf(new Error(''))).toBe('unknown reason')
    expect(reasonOf(new Error('x'.repeat(300)))).toHaveLength(120)
  })

  it('reads what a rejection can carry that is not an Error, and never says "null" or "[object Object]"', () => {
    expect(reasonOf({ status: 404, statusText: 'Not Found' })).toBe('HTTP 404')
    expect(reasonOf({ message: 'The operation was aborted.' })).toBe('The operation was aborted.')
    expect(reasonOf(new Error('\n  Failed to fetch\nstack'))).toBe('Failed to fetch')
    for (const nothing of [null, undefined, {}, { status: '502' }, 42]) expect(reasonOf(nothing)).toBe('unknown reason')
  })

  it('never throws, and reads no status that is not a whole number', () => {
    const hostile = Object.defineProperty({}, 'status', { get: () => { throw new Error('getter broke') } })
    expect(reasonOf(hostile)).toBe('unknown reason')
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    expect(reasonOf(proxy)).toBe('unknown reason')
    expect(reasonOf({ status: Number.NaN, message: 'Load failed' })).toBe('Load failed')
    expect(reasonOf({ status: -1, message: 'Load failed' })).toBe('Load failed')
    expect(reasonOf({ status: 2.5, message: 'Load failed' })).toBe('Load failed')
  })
})
