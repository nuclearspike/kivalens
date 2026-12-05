import { describe, expect, it } from 'vitest'
import { balancerDependency, getPendingFilterReasons, PORTFOLIO_BALANCER_FILTER_DEPENDENCY_PREFIX } from './filterReadiness'
import type { Criteria } from '../types'

const balancing = (portfolio: Record<string, unknown>, direct = 'both') => ({ partner: { direct }, portfolio, loan: {} }) as unknown as Criteria
const COUNTRIES = { pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } }

describe('a search waiting on the lender’s portfolio', () => {
  it('waits on a read of a slice it balances by, for its lender', () => {
    expect(getPendingFilterReasons(balancing(COUNTRIES), [balancerDependency('a', 'country', 'all')], 'a')).toEqual(['portfolio-balancing'])
  })

  it('does not wait on a slice it does not balance by: Stats reads all six', () => {
    const reads = ['sector', 'country', 'activity', 'region', 'gender', 'partner'].map((s) => balancerDependency('a', s, 'all'))
    expect(getPendingFilterReasons(balancing({}), reads, 'a')).toEqual([])
    expect(getPendingFilterReasons(balancing(COUNTRIES), [balancerDependency('a', 'country', 'active')], 'a')).toEqual([])
  })

  it('does not wait on another lender’s read', () => {
    expect(getPendingFilterReasons(balancing(COUNTRIES), [balancerDependency('b', 'country', 'all')], 'a')).toEqual([])
  })

  it('waits on balance by partner where what it shows depends on it: in MFI Only, and in Direct Only for its count of MFI loans', () => {
    const partner = { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } }
    const read = [balancerDependency('a', 'partner', 'all')]
    expect(getPendingFilterReasons(balancing(partner, 'mfi'), read, 'a')).toEqual(['portfolio-balancing'])
    expect(getPendingFilterReasons(balancing(partner, 'direct'), read, 'a')).toEqual(['portfolio-balancing'])
    expect(getPendingFilterReasons(balancing(partner, 'both'), read, 'a')).toEqual([])
  })

  it('still waits on a Portfolio-tab row’s own wait', () => {
    expect(getPendingFilterReasons(balancing({}), [`${PORTFOLIO_BALANCER_FILTER_DEPENDENCY_PREFIX}Countries`], 'a')).toEqual(['portfolio-balancing'])
  })
})
