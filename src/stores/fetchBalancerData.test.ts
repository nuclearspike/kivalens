/**
 * The lender's portfolio figures, as Your Lending (Stats) and the basket's weighing of the
 * lender's active loans (useActiveExposure) read them.
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCriteriaStore, useUtilsStore } from '.'
import { createKivaLoans } from '../api/kiva'
import { recordedResponse } from '../test/upstream'

let originalFetch: typeof globalThis.fetch
const asked: string[] = []

beforeEach(() => {
  originalFetch = globalThis.fetch
  asked.length = 0
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    asked.push(new URL(String(input)).searchParams.get('subject_id') ?? '')
    return recordedResponse('kiva-supergraph-partner-all.json')
  }) as unknown as typeof fetch
})
afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('reading the lender’s portfolio figures', () => {
  it('reads for the lender the app has stored, before the catalog has been told who that is', async () => {
    // A page opened directly reads in its own effects, which run before the app's startup
    // effect gives the catalog its lender. Reading for nobody answered "no loans", for good.
    const kl = createKivaLoans()
    expect(kl.lenderId).toBeFalsy()
    useUtilsStore.setState({ lenderId: 'examplelender' })
    const result = await useCriteriaStore.getState().fetchBalancerData('partner', { enabled: true, allactive: 'all' })
    expect(asked).toEqual(['examplelender'])
    expect(result.slices.length).toBeGreaterThan(0)
    expect(result.total_sum).toBeGreaterThan(0)
    kl.kill()
  })

  it('asks Kiva nothing without a stored lender', async () => {
    const kl = createKivaLoans()
    useUtilsStore.setState({ lenderId: '' })
    expect(await useCriteriaStore.getState().fetchBalancerData('partner', { enabled: true, allactive: 'all' })).toEqual({ slices: [], total_sum: 0 })
    expect(asked).toEqual([])
    kl.kill()
  })
})

describe('the lender’s figures are kept for that lender', () => {
  it('a read for one lender is found again for that lender and never for another', async () => {
    const kl = createKivaLoans()
    useUtilsStore.setState({ lenderId: 'examplelender' })
    await useCriteriaStore.getState().fetchBalancerData('partner', { enabled: true, allactive: 'all' })
    await kl.loadBalancerData('partner', 'all', 'examplelender')
    expect(asked).toEqual(['examplelender'])
    await kl.loadBalancerData('partner', 'all', 'otherlender')
    expect(asked).toEqual(['examplelender', 'otherlender'])
    kl.kill()
  })

  it('one lender’s read finishing does not end the wait for another’s', async () => {
    const kl = createKivaLoans()
    const events: Array<{ key: string; state: string }> = []
    kl.onNotify((m) => {
      if (m.filter_dependency_event) events.push(m.filter_dependency_event)
    })
    await Promise.all([kl.loadBalancerData('country', 'all', 'lender-a'), kl.loadBalancerData('country', 'all', 'lender-b')])
    const keys = [...new Set(events.map((e) => e.key))]
    expect(keys).toHaveLength(2)
    for (const key of keys) expect(events.filter((e) => e.key === key).map((e) => e.state)).toEqual(['started', 'done'])
    kl.kill()
  })
})

describe('the catalog the app’s startup replaces', () => {
  function held() {
    let resolve!: (r: Response) => void
    let reject!: (e: unknown) => void
    const promise = new Promise<Response>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  it('hands the figures a page read through it to the catalog that replaces it, read once', async () => {
    // A page's effects run before the app's startup effect: Stats reads through a catalog
    // startup then replaces (createKivaLoans). The read is not made a second time.
    const answer = held()
    globalThis.fetch = vi.fn(() => {
      asked.push('read')
      return answer.promise
    }) as unknown as typeof fetch
    createKivaLoans()
    useUtilsStore.setState({ lenderId: 'examplelender' })
    const read = useCriteriaStore.getState().fetchBalancerData('partner', { enabled: true, allactive: 'all' })
    const started = createKivaLoans()
    started.lenderId = 'examplelender'
    const arrived: unknown[] = []
    started.onNotify((m) => {
      if (m.balancer_data_event) arrived.push(m.balancer_data_event)
    })
    expect(started.balancerPending('partner', 'all')).toBe(true)
    answer.resolve(recordedResponse('kiva-supergraph-partner-all.json'))
    expect((await read).slices.length).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(started.hasBalancerData('partner', 'all')).toBe(true)
    expect(arrived).toEqual([{ sliceBy: 'partner', include: 'all', failed: false }])
    await started.loadBalancerData('partner', 'all')
    expect(asked).toEqual(['read'])
    started.kill()
  })

  it('hands on a read that failed as failed, reported once', async () => {
    const reported: string[] = []
    vi.stubGlobal('reportError', (e: unknown) => reported.push((e as Error).message))
    try {
      const answer = held()
      globalThis.fetch = vi.fn(() => answer.promise) as unknown as typeof fetch
      createKivaLoans()
      useUtilsStore.setState({ lenderId: 'examplelender' })
      const read = useCriteriaStore.getState().fetchBalancerData('country', { enabled: true, allactive: 'all' })
      const started = createKivaLoans()
      started.lenderId = 'examplelender'
      answer.resolve(new Response('Proxy upstream did not return data', { status: 502 }))
      await expect(read).rejects.toThrow()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(started.balancerFailures()).toEqual([{ sliceBy: 'country', include: 'all' }])
      expect(reported).toEqual(['Reading portfolio figures from Kiva failed: HTTP 502'])
      started.kill()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('takes nothing from a catalog that had started, or was killed', async () => {
    const first = createKivaLoans()
    first.lenderId = 'examplelender'
    await first.loadBalancerData('partner', 'all')
    ;(first as unknown as { initStarted: boolean }).initStarted = true
    const second = createKivaLoans()
    second.lenderId = 'examplelender'
    expect(second.hasBalancerData('partner', 'all')).toBe(false)
    await second.loadBalancerData('partner', 'all')
    second.kill()
    const third = createKivaLoans()
    third.lenderId = 'examplelender'
    expect(third.hasBalancerData('partner', 'all')).toBe(false)
    third.kill()
  })
})

describe('a read the started catalog took over', () => {
  it('is named among the reads under way, and its end is announced', async () => {
    let resolve!: (r: Response) => void
    globalThis.fetch = vi.fn(() => new Promise<Response>((res) => (resolve = res))) as unknown as typeof fetch
    createKivaLoans()
    useUtilsStore.setState({ lenderId: 'examplelender' })
    const read = useCriteriaStore.getState().fetchBalancerData('region', { enabled: true, allactive: 'all' })
    const started = createKivaLoans()
    const events: unknown[] = []
    started.onNotify((m) => {
      if (m.filter_dependency_event) events.push(m.filter_dependency_event)
    })
    expect(started.balancerReadsUnderWay()).toEqual(['portfolio-balancer:read:examplelender:region:all'])
    resolve(recordedResponse('kiva-supergraph-region-all.json'))
    await read
    await new Promise((r) => setTimeout(r, 0))
    expect(events).toEqual([{ key: 'portfolio-balancer:read:examplelender:region:all', state: 'done' }])
    expect(started.balancerReadsUnderWay()).toEqual([])
    started.kill()
  })
})
