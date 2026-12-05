// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { applyBalancerData, publishBalancerState } from './balancerEvents'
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

describe('the count of what Direct Only leaves out', () => {
  let filterLoans: ReturnType<typeof vi.fn>
  let savedFilter: unknown
  let savedLast: unknown
  beforeEach(() => {
    savedFilter = useLoanStore.getState().filterLoans
    savedLast = useCriteriaStore.getState().getLastCriteria
    filterLoans = vi.fn()
    useLoanStore.setState({ filterLoans } as never)
  })
  afterEach(() => {
    useLoanStore.setState({ filterLoans: savedFilter } as never)
    useCriteriaStore.setState({ getLastCriteria: savedLast } as never)
  })

  it('is counted again when balance by partner’s figures arrive, though Direct Only does not apply it', () => {
    // The count bar's MFI Only figure (partnerModeGaps) applies balance by partner.
    const directOnly = {
      partner: { direct: 'direct' },
      portfolio: { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } },
    } as unknown as Criteria
    useCriteriaStore.setState({ getLastCriteria: () => directOnly } as never)
    applyBalancerData({ balancerFailures: () => [] }, { sliceBy: 'partner', include: 'all' })
    expect(filterLoans).toHaveBeenCalledTimes(1)
  })
  it('is not counted again for balance by partner kept on in Both, which changes neither the list nor a count', () => {
    const both = {
      partner: { direct: 'both' },
      portfolio: { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } },
    } as unknown as Criteria
    useCriteriaStore.setState({ getLastCriteria: () => both } as never)
    applyBalancerData({ balancerFailures: () => [] }, { sliceBy: 'partner', include: 'all' })
    expect(filterLoans).not.toHaveBeenCalled()
  })
})

describe('the portfolio state published when the app starts listening, or the lender changes', () => {
  afterEach(() => useLoanStore.setState({ pendingFilterDependencies: [], balancerFailures: [] } as never))

  it('marks the reads under way as waited on and states the current lender’s failures', () => {
    useLoanStore.setState({ pendingFilterDependencies: [], balancerFailures: [{ sliceBy: 'gender', include: 'all' }] } as never)
    publishBalancerState({
      balancerReadsUnderWay: () => ['portfolio-balancer:read:a:region:all'],
      balancerFailures: () => [{ sliceBy: 'region', include: 'all' }],
    })
    expect(useLoanStore.getState().pendingFilterDependencies).toEqual(['portfolio-balancer:read:a:region:all'])
    expect(useLoanStore.getState().balancerFailures).toEqual([{ sliceBy: 'region', include: 'all' }])
  })

  it('is wired into the app at the start and on every change of lender', () => {
    const init = readFileSync(path.join(process.cwd(), 'src/lib/useKivaLensInit.ts'), 'utf8')
    expect(init).toMatch(/if \(msg\.lender_loans_event\) publishBalancerState\(kl\)/)
    expect(init).toMatch(/\n {4}publishBalancerState\(kl\)\n/)
  })

  it('filters the list for a new lender as soon as the lender is set, as the status line follows it', () => {
    const init = readFileSync(path.join(process.cwd(), 'src/lib/useKivaLensInit.ts'), 'utf8')
    const started = init.slice(init.indexOf("if (msg.lender_loans_event === 'started') {"))
    expect(started.slice(0, started.indexOf('}'))).toContain('store.filterLoans()')
  })
})
