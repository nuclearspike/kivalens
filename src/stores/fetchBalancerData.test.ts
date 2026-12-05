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
