// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expectProblemReports } from '../test/expectProblemReports'
import { Loans } from '../api/kiva'

/**
 * Loans.balancerSettled: a portfolio list is settled only as Kiva has it now. A stale
 * copy stands in while it is read again (balancerPending calls that settled), but a
 * count the lender acts on at once must not be made with it.
 */

const made: Loans[] = []
afterEach(() => {
  for (const kl of made.splice(0)) kl.kill()
})

const superGraph = { data: [{ name: '2', value: '6' }], lookup: { '2': 'Kenya' } }
const held = (kl: Loans) => (kl as unknown as { balancerData: Map<string, { at: number }> }).balancerData

describe('a balancer list the MFI Only dialog may count with', () => {
  it('is settled with no lender ID, and once read; not while never read', async () => {
    const kl = new Loans()
    made.push(kl)
    expect(kl.balancerSettled('country', 'all')).toBe(true)
    kl.lenderId = 'a'
    kl.fetchSuperGraphData = vi.fn(async () => superGraph)
    expect(kl.balancerSettled('country', 'all')).toBe(false)
    await kl.loadBalancerData('country', 'all')
    expect(kl.balancerSettled('country', 'all')).toBe(true)
  })

  it('is not settled once the copy is an hour old, though balancerPending treats it as settled', async () => {
    const kl = new Loans()
    made.push(kl)
    kl.lenderId = 'a'
    kl.fetchSuperGraphData = vi.fn(async () => superGraph)
    await kl.loadBalancerData('country', 'all')
    for (const entry of held(kl).values()) entry.at -= 61 * 60 * 1000
    expect(kl.balancerPending('country', 'all')).toBe(false)
    expect(kl.balancerSettled('country', 'all')).toBe(false)
  })

  it('is settled when Kiva would not return the slice', async () => {
    expectProblemReports('Reading portfolio figures from Kiva failed: HTTP 500')
    const kl = new Loans()
    made.push(kl)
    kl.lenderId = 'a'
    kl.fetchSuperGraphData = vi.fn(async () => {
      throw new Error('HTTP 500')
    })
    await kl.loadBalancerData('country', 'all').catch(() => {})
    expect(kl.balancerSettled('country', 'all')).toBe(true)
    expect(kl.balancerRefused('country', 'all')).toBe(true)
    expect(kl.balancerRefused('sector', 'all')).toBe(false)
  })
})

describe('a list found not settled', () => {
  it('is read again, so a dialog waiting on it is told when it arrives', async () => {
    const kl = new Loans()
    made.push(kl)
    kl.lenderId = 'a'
    const fetch = vi.fn(async () => superGraph)
    kl.fetchSuperGraphData = fetch
    await kl.loadBalancerData('country', 'all')
    // It goes stale after a filter used it: nothing has asked for it since.
    for (const entry of held(kl).values()) entry.at -= 61 * 60 * 1000
    const events: unknown[] = []
    kl.onNotify((m) => events.push(m))
    expect(kl.balancerSettled('country', 'all')).toBe(false)
    expect(kl.balancerSettled('country', 'all')).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(kl.balancerSettled('country', 'all')).toBe(true)
    expect(events.some((m) => (m as { balancer_data_event?: unknown }).balancer_data_event)).toBe(true)
  })
})
