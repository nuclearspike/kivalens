// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyBalancerData } from './balancerEvents'
import { useCriteriaStore, useLoanStore } from '../stores'
import type { Criteria } from '../types'

const BALANCING_COUNTRIES = {
  partner: { direct: 'both' },
  portfolio: { pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } },
} as unknown as Criteria

describe('the lender’s portfolio figures arriving', () => {
  const kl = { balancerFailures: () => [{ sliceBy: 'region', include: 'all' }] }
  let filterLoans: ReturnType<typeof vi.fn>
  let savedFilter: unknown
  let savedLast: unknown

  beforeEach(() => {
    savedFilter = useLoanStore.getState().filterLoans
    savedLast = useCriteriaStore.getState().getLastCriteria
    filterLoans = vi.fn()
    useLoanStore.setState({ filterLoans, balancerFailures: [], balancerDataVersion: 0 } as never)
    useCriteriaStore.setState({ getLastCriteria: () => BALANCING_COUNTRIES } as never)
  })
  afterEach(() => {
    useLoanStore.setState({ filterLoans: savedFilter } as never)
    useCriteriaStore.setState({ getLastCriteria: savedLast } as never)
  })

  it('filters the search again for a slice it balances by', () => {
    applyBalancerData(kl, { sliceBy: 'country', include: 'all' })
    expect(filterLoans).toHaveBeenCalledTimes(1)
  })

  it('does not filter it again for a slice it does not use (Stats reads all six), and still records what arrived', () => {
    applyBalancerData(kl, { sliceBy: 'region', include: 'all' })
    applyBalancerData(kl, { sliceBy: 'country', include: 'active' })
    expect(filterLoans).not.toHaveBeenCalled()
    expect(useLoanStore.getState().balancerDataVersion).toBe(2)
    expect(useLoanStore.getState().balancerFailures).toEqual([{ sliceBy: 'region', include: 'all' }])
  })

  it('filters again when it is not told what arrived', () => {
    applyBalancerData(kl)
    expect(filterLoans).toHaveBeenCalledTimes(1)
  })
})
