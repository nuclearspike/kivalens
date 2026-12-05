import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpStatusError } from './kivaBase'
import { SemRequest } from './SemRequest'
import { recordedResponse } from '../../test/upstream'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the request cache', () => {
  const ajax = () => new SemRequest('https://www.kiva.org/ajax/', true, true, {}, 300)
  const params = { graphName: 'team_new_users', id: 2 }

  it('keeps an answer that arrived, so asking again does not reach Kiva', async () => {
    const fetch = vi.fn(async () => recordedResponse('kiva-graphdata-team-members-2.json'))
    vi.stubGlobal('fetch', fetch)
    const kiva = ajax()
    await kiva.get('getGraphData', params)
    await kiva.get('getGraphData', params)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('forgets an answer it is told to, so the next ask reaches Kiva', async () => {
    const fetch = vi.fn(async () => recordedResponse('kiva-graphdata-team-members-2.json'))
    vi.stubGlobal('fetch', fetch)
    const kiva = ajax()
    await kiva.get('getGraphData', params)
    kiva.forget('getGraphData', params)
    await kiva.get('getGraphData', params)
    expect(fetch).toHaveBeenCalledTimes(2)
    // Another request's answer is kept.
    await kiva.get('getGraphData', { ...params, id: 191 })
    kiva.forget('getGraphData', params)
    await kiva.get('getGraphData', { ...params, id: 191 })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it("a forgotten request failing late does not remove the answer that replaced it", async () => {
    let fail: (e: unknown) => void = () => {}
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      .mockImplementation(async () => recordedResponse('kiva-graphdata-team-members-2.json'))
    vi.stubGlobal('fetch', fetch)
    const kiva = ajax()
    const first = kiva.get('getGraphData', params).catch(() => 'failed')
    kiva.forget('getGraphData', params)
    await kiva.get('getGraphData', params)
    fail(new HttpStatusError(502))
    expect(await first).toBe('failed')
    await kiva.get('getGraphData', params)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("a forgotten answer's expiry does not remove the answer that replaced it", async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => recordedResponse('kiva-graphdata-team-members-2.json'))
    vi.stubGlobal('fetch', fetch)
    const kiva = ajax()
    await kiva.get('getGraphData', params)
    await vi.advanceTimersByTimeAsync(200_000)
    kiva.forget('getGraphData', params)
    await kiva.get('getGraphData', params)
    // The forgotten answer's five minutes end here; the newer one's run 200 seconds longer.
    await vi.advanceTimersByTimeAsync(150_000)
    await kiva.get('getGraphData', params)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('forgetting one answer leaves a newer answer to the same request in place', async () => {
    const fetch = vi.fn(async () => recordedResponse('kiva-graphdata-team-members-2.json'))
    vi.stubGlobal('fetch', fetch)
    const kiva = ajax()
    const old = kiva.get('getGraphData', params)
    await old
    kiva.forget('getGraphData', params, old)
    const newer = kiva.get('getGraphData', params)
    await newer
    // The old answer, judged unusable late, is forgotten again: the newer one stays.
    kiva.forget('getGraphData', params, old)
    expect(kiva.get('getGraphData', params)).toBe(newer)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('never throws: a request it cannot make is a rejected promise', async () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    await expect(ajax().get('getGraphData', circular)).rejects.toThrow()
    const options = Object.defineProperty({}, 'useCache', { enumerable: true, get: () => { throw new Error('unreadable option') } })
    let result: Promise<unknown> | undefined
    expect(() => { result = ajax().get('getGraphData', params, options) }).not.toThrow()
    await expect(result).rejects.toThrow('unreadable option')
  })
})

