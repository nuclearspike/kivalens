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
  it('are reported again when it starts, as often as each was, at most 20 messages; afterwards none are held', async () => {
    vi.resetModules()
    const fresh = await import('./reportProblem')
    for (let i = 0; i < 25; i++) fresh.reportProblem(`problem ${i}`)
    fresh.reportProblem('problem 0')
    fresh.reportProblem('problem 0')
    const seen: string[] = []
    ;(globalThis as { reportError?: (e: unknown) => void }).reportError = (e) => seen.push((e as Error).message)
    fresh.replayProblemsReportedBeforeListening(() => {})
    expect(seen).toHaveLength(22)
    expect(seen.slice(0, 3)).toEqual(['problem 0', 'problem 0', 'problem 0'])
    expect(new Set(seen).size).toBe(20)
    fresh.reportProblem('after')
    seen.length = 0
    fresh.replayProblemsReportedBeforeListening(() => {})
    expect(seen).toEqual([])
  })

  it('go to the collector directly in a browser without reportError, which makes no event', async () => {
    // Codex round 6: replaying through a missing reportError dropped every held report.
    vi.resetModules()
    delete (globalThis as { reportError?: unknown }).reportError
    const fresh = await import('./reportProblem')
    fresh.reportProblem('Dropping stored balancer lists failed: QuotaExceededError')
    const kept: string[] = []
    fresh.replayProblemsReportedBeforeListening((m) => kept.push(m))
    expect(kept).toEqual(['Dropping stored balancer lists failed: QuotaExceededError'])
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
