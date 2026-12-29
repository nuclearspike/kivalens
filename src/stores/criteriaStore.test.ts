/**
 * criteriaStore persists the user's search and their saved searches. An early
 * rewrite build lost saved searches here (an empty persisted value overwrote the
 * real set), so the round-trips and the mutation boundaries are worth pinning.
 * @vitest-environment jsdom
 */
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { expectProblemReports } from '../test/expectProblemReports'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { useCriteriaStore } from './criteriaStore'
import { filterPartners } from '../../server/loanFilter.mjs'
import { useUtilsStore } from './utilsStore'
import { getKivaLoans } from '../api/kiva'
import type { Criteria, KivaLoan } from '../types'

const store = () => useCriteriaStore.getState()

const crit = (c: Partial<Record<'loan' | 'partner' | 'portfolio', Record<string, unknown>>> = {}): Criteria =>
  ({ loan: {}, partner: {}, portfolio: {}, ...c }) as unknown as Criteria

/** Saved searches are shared module state; keep tests independent. */
let original: Record<string, unknown>
beforeEach(() => {
  original = { ...store().savedSearches }
  for (const name of Object.keys(store().savedSearches)) {
    if (name.startsWith('test-')) store().deleteSearch(name)
  }
  void original
})

describe('personal search order', () => {
  it('counts only opens, keeps ties in last-open order and follows renames and deletions', () => {
    store().saveSearch('test-a', crit({ loan: { sector: 'Retail' } }))
    store().saveSearch('test-b', crit({ loan: { sector: 'Food' } }))
    const searches = store().savedSearches
    store().loadSearch('test-a')
    store().loadSearch('test-b')
    store().loadSearch('test-missing')
    store().setCriteria(crit({ loan: { sector: 'Retail' } }))
    store().startFresh()
    expect(store().savedSearches).toBe(searches)
    expect(store().searchUses).toEqual([{ name: 'test-b', count: 1 }, { name: 'test-a', count: 1 }])
    store().loadSearch('test-a')
    store().renameSearch('test-a', 'test-b')
    expect(store().searchUses).toEqual([{ name: 'test-b', count: 2 }])
    store().deleteSearch('test-b')
    store().saveSearch('test-b')
    expect(store().searchUses).toEqual([])
  })
})

describe('stripNullValues', () => {
  it('drops null, undefined and empty-string filters across all three groups', () => {
    const c = crit({
      loan: { sector: 'Retail', activity: null, name: '', age_min: undefined },
      partner: { region: 'me', religion: '' },
      portfolio: { exclude_portfolio_loans: 'true', pb_sector: null },
    })
    store().stripNullValues(c)

    expect(c.loan).toEqual({ sector: 'Retail' })
    expect(c.partner).toEqual({ region: 'me' })
    expect(c.portfolio).toEqual({ exclude_portfolio_loans: 'true' })
  })

  it('keeps falsy values that are real filters (0 and false)', () => {
    const c = crit({ loan: { percent_female_min: 0, bonus_credit_eligibility: false } })
    store().stripNullValues(c)
    expect(c.loan).toEqual({ percent_female_min: 0, bonus_credit_eligibility: false })
  })

  it('tolerates undefined', () => {
    expect(store().stripNullValues(undefined)).toBeUndefined()
  })
})

describe('fixUpgrades (legacy shapes from older saved searches)', () => {
  it('converts an array social_performance to the CSV form', () => {
    const out = store().fixUpgrades(crit({ partner: { social_performance: ['1', '3'] } }))
    expect(out.partner.social_performance).toBe('1,3')
  })

  it.each([
    [true, 'true'],
    [false, 'false'],
  ])('converts boolean exclude_portfolio_loans %s to "%s"', (input, expected) => {
    const out = store().fixUpgrades(crit({ portfolio: { exclude_portfolio_loans: input } }))
    expect(out.portfolio.exclude_portfolio_loans).toBe(expected)
  })

  it('reads a legacy list it cannot read every entry of as the filter does, without throwing', () => {
    // Codex round 3 on 12945252: an imported [{toString: null}, "1"] threw here, in loading the
    // search and in asking whether it is the search in force.
    const out = store().fixUpgrades(crit({ partner: { direct: 'mfi', social_performance: [{ toString: null }, '1'] } }))
    expect(out.partner.social_performance).toBe('1')
  })

  it('a legacy list filters the same partners before and after the upgrade', () => {
    // Codex round 3 on 12945252: the filter read ["1"] as no filter and the upgraded "1" as id 1,
    // so a saved search counted one way and opened another.
    const pool = [10, 20].map((id) => ({ id, status: 'active', kl_sp: id === 10 ? [1] : [], kl_regions: [], countries: [] }))
    const ids = (c: Criteria) => filterPartners(c, { partnerPool: pool, atheistListProcessed: true }).map((p: { id: number }) => p.id)
    for (const social_performance of [['1'], [{ toString: null }, '1'], [['1']]]) {
      const legacy = crit({ partner: { direct: 'mfi', social_performance } })
      expect([social_performance, ids(legacy), ids(store().fixUpgrades(legacy))]).toEqual([social_performance, [10], [10]])
    }
  })

  it('does not mutate the criteria it was given', () => {
    const input = crit({ partner: { social_performance: ['1', '3'] } })
    store().fixUpgrades(input)
    expect(input.partner.social_performance).toEqual(['1', '3'])
  })
})

describe('prepForRSS', () => {
  it('never mutates the live criteria', () => {
    const input = crit({ loan: { sector: 'Retail', activity: null } })
    store().prepForRSS(input)
    // activity was null, but the caller's object must be untouched
    expect('activity' in (input.loan as object)).toBe(true)
  })

  it('excludes portfolio filters (they are lender-specific, not feed-able)', () => {
    const out = store().prepForRSS(crit({
      loan: { sector: 'Retail' },
      portfolio: { exclude_portfolio_loans: 'true' },
    }))
    expect(out.portfolio).toBeUndefined()
    expect(out.loan).toEqual({ sector: 'Retail' })
  })

  it('drops a disabled limit_to but keeps an enabled one', () => {
    const off = store().prepForRSS(crit({ loan: { limit_to: { enabled: false, count: 3 } } }))
    expect(off.loan).toBeUndefined() // nothing left -> group omitted

    const on = store().prepForRSS(crit({ loan: { limit_to: { enabled: true, count: 3 } } }))
    expect((on.loan as Record<string, unknown>).limit_to).toEqual({ enabled: true, count: 3 })
  })

  it('omits groups that end up empty', () => {
    const out = store().prepForRSS(crit({ loan: { name: '' }, partner: {} }))
    expect(out.loan).toBeUndefined()
    expect(out.partner).toBeUndefined()
  })
})

describe('saved searches CRUD', () => {
  it('saves the current criteria under a name and reads it back', () => {
    useCriteriaStore.setState({ lastKnown: crit({ loan: { sector: 'Retail' } }) } as never)
    store().saveSearch('test-retail')

    expect(store().getSavedSearchNames()).toContain('test-retail')
    expect(store().getSavedSearch('test-retail')!.loan.sector).toBe('Retail')
    expect(store().lastSwitch).toBe('test-retail')
  })

  it('ignores a blank name', () => {
    const before = store().getSavedSearchNames().length
    store().saveSearch('')
    expect(store().getSavedSearchNames()).toHaveLength(before)
  })

  it('renames a saved search, carrying lastSwitch with it', () => {
    useCriteriaStore.setState({ lastKnown: crit({ loan: { sector: 'Food' } }) } as never)
    store().saveSearch('test-old')
    store().renameSearch('test-old', 'test-new')

    expect(store().getSavedSearchNames()).toContain('test-new')
    expect(store().getSavedSearchNames()).not.toContain('test-old')
    expect(store().getSavedSearch('test-new')!.loan.sector).toBe('Food')
    expect(store().lastSwitch).toBe('test-new')
  })

  it.each([
    ['an empty new name', 'test-keep', '  '],
    ['an unchanged name', 'test-keep', 'test-keep'],
  ])('refuses a rename with %s', (_why, from, to) => {
    useCriteriaStore.setState({ lastKnown: crit({ loan: { sector: 'Arts' } }) } as never)
    store().saveSearch(from)
    store().renameSearch(from, to)
    expect(store().getSavedSearchNames()).toContain(from)
  })

  it('deletes a saved search and clears lastSwitch when it was current', () => {
    useCriteriaStore.setState({ lastKnown: crit({ loan: { sector: 'Health' } }) } as never)
    store().saveSearch('test-del')
    expect(store().lastSwitch).toBe('test-del')

    store().deleteSearch('test-del')
    expect(store().getSavedSearchNames()).not.toContain('test-del')
    expect(store().lastSwitch).toBeNull()
  })

  it('returns undefined for a search that does not exist', () => {
    expect(store().getSavedSearch('test-nope')).toBeUndefined()
  })
})

describe('notifyOnNew toggle (drives RSS/new-loan alerts)', () => {
  it('flips the flag and reports the new value', () => {
    useCriteriaStore.setState({ lastKnown: crit({ loan: { sector: 'Retail' } }) } as never)
    store().saveSearch('test-notify')

    expect(store().toggleNotifyOnNew('test-notify')).toBe(true)
    expect(store().getSavedSearch('test-notify')!.notifyOnNew).toBe(true)
    expect(store().toggleNotifyOnNew('test-notify')).toBe(false)
    expect(store().getSavedSearch('test-notify')!.notifyOnNew).toBe(false)
  })

  it('returns undefined for an unknown search rather than creating one', () => {
    expect(store().toggleNotifyOnNew('test-missing')).toBeUndefined()
    expect(store().getSavedSearchNames()).not.toContain('test-missing')
  })
})

describe('blankCriteria', () => {
  it('produces all three empty groups', () => {
    const b = store().blankCriteria()
    expect(b.loan).toEqual({})
    expect(b.partner).toEqual({})
    expect(b.portfolio).toEqual({})
  })

  it('returns a fresh object each call (no shared reference)', () => {
    const a = store().blankCriteria()
    const b = store().blankCriteria()
    ;(a.loan as Record<string, unknown>).sector = 'Retail'
    expect(b.loan).toEqual({})
  })
})

describe('MFI or Direct: the mode is written in as criteria arrive', () => {
  it('writes the mode an old search implies, and leaves a written one alone', async () => {
    const { withPartnerMode } = await import('./criteriaStore')
    expect(withPartnerMode(crit()).partner).toMatchObject({ direct: 'both' })
    const old = crit({ partner: { region: 'af', region_all_any_none: 'none' } })
    expect(withPartnerMode(old)).toMatchObject({ loan: { region: 'af', region_all_any_none: 'none' }, partner: { direct: 'both' } })
    expect(withPartnerMode(old).partner).not.toHaveProperty('region')
    expect(old.partner.region).toBe('af')
    expect(withPartnerMode(crit({ partner: { religion: 'Secular' } })).partner.direct).toBe('mfi')
    // Already written: the SAME object back, so the store-to-panel sync settles.
    const written = crit({ loan: { region: 'af' }, partner: { direct: 'both' } })
    expect(withPartnerMode(written)).toBe(written)
  })

  it('Reset shows every loan: MFI and Direct both', () => {
    store().startFresh()
    expect(store().lastKnown.partner).toMatchObject({ direct: 'both' })
  })

  it('an old saved search with a partner filter loads as MFI Only; one without, as Both', () => {
    expect(store().fixUpgrades(crit({ partner: { partner_risk_rating_min: 4 } })).partner.direct).toBe('mfi')
    expect(store().fixUpgrades(crit({ loan: { sector: 'Retail' } })).partner.direct).toBe('both')
  })

  // Paul, 2026-09-25: "when loading a saved search that requires MFI only, just
  // switch to only MFI … if you select 'balance partner risk' it won't set the MFI
  // only which prevents it from balancing partner risk".
  it('Balance Partner Risk loads in MFI Only, from whatever mode was in force', () => {
    for (const mode of ['both', 'direct', 'mfi']) {
      store().setCriteria(crit({ partner: { direct: mode } }))
      store().loadSearch('balance_partner_risk')
      expect(store().lastKnown.partner.direct, `from ${mode}`).toBe('mfi')
      expect(store().lastKnown.portfolio.pb_partner).toMatchObject({ enabled: true })
    }
  })

  it('a saved search with partner criteria loads in MFI Only even when Both was saved with it', () => {
    store().setCriteria(crit({ partner: { direct: 'both', partners: '246' } }))
    store().saveSearch('test-both-with-a-partner')
    store().setCriteria(crit({ partner: { direct: 'both' }, portfolio: { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0 } } }))
    store().saveSearch('test-both-balancing-partners')
    for (const name of ['test-both-with-a-partner', 'test-both-balancing-partners']) {
      store().startFresh()
      store().loadSearch(name)
      expect(store().lastKnown.partner.direct, name).toBe('mfi')
      expect(store().lastSwitch).toBe(name)
    }
  })

  it('leaves a saved Direct Only alone, and a saved Both with no partner criteria in Both', () => {
    store().setCriteria(crit({ partner: { direct: 'direct', partners: '246' } }))
    store().saveSearch('test-direct-with-a-partner')
    store().setCriteria(crit({ loan: { sector: 'Retail' }, partner: { direct: 'both' } }))
    store().saveSearch('test-both-no-partner')
    store().startFresh()
    store().loadSearch('test-direct-with-a-partner')
    expect(store().lastKnown.partner.direct).toBe('direct')
    store().loadSearch('test-both-no-partner')
    expect(store().lastKnown.partner.direct).toBe('both')
  })

  it('reads a saved search as it runs wherever it is shown, counted, shared or exported', () => {
    store().setCriteria(crit({ partner: { direct: 'both', partners: '246' } }))
    store().saveSearch('test-both-with-a-partner')
    expect(store().getSavedSearch('test-both-with-a-partner')?.partner).toMatchObject({ direct: 'mfi', partners: '246' })
    // What was saved is kept as it was; only the reading follows the rule.
    expect(store().savedSearches['test-both-with-a-partner'].partner).toMatchObject({ direct: 'both' })
  })

  it('counts a saved search in the mode it runs in and never hides a failed count as zero', async () => {
    const { countSavedSearch } = await import('./criteriaStore')
    const seen: unknown[] = []
    const kl = { filter: (c: unknown) => (seen.push(c), [1, 2, 3]) }
    expect(countSavedSearch(kl, crit({ partner: { direct: 'both', partners: '246' } }))).toBe(3)
    expect(seen[0]).toMatchObject({ partner: { direct: 'mfi', partners: '246' } })
    expect(countSavedSearch({ filter: () => [] }, crit(), true)).toBe(0)
    expectProblemReports('Count saved search matches: not loaded')
    expect(countSavedSearch({ filter: () => { throw new Error('not loaded') } }, crit(), true)).toBeUndefined()
  })

  it("waits to count a search while a balancer it applies is still being read from the lender's portfolio", async () => {
    const { countSavedSearch } = await import('./criteriaStore')
    const balancer = (allactive: string) => ({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive })
    const asked: string[] = []
    const kl = (pending: boolean) => ({ filter: () => [1, 2, 3], balancerPending: (slice: string, include: string) => (asked.push(`${slice}:${include}`), pending) })
    // Paul, 2026-09-28: Countries I Don't Have counted every country until the portfolio arrived.
    const countries = crit({ portfolio: { exclude_portfolio_loans: 'true', pb_country: balancer('all') } })
    expect(countSavedSearch(kl(true), countries)).toBeUndefined()
    expect(asked).toEqual(['country:all'])
    expect(countSavedSearch(kl(false), countries)).toBe(3)
    // Balance Partner Risk stored in Both runs in MFI Only, so it waits for the partner slice.
    expect(countSavedSearch(kl(true), crit({ partner: { direct: 'both' }, portfolio: { pb_partner: balancer('active') } }))).toBeUndefined()
    // Nothing to wait for: no balancer, or balance by partner kept in Direct Only, where it applies to nothing.
    expect(countSavedSearch(kl(true), crit({ loan: { sector: 'Retail' } }))).toBe(3)
    expect(countSavedSearch(kl(true), crit({ partner: { direct: 'direct' }, portfolio: { pb_partner: balancer('active') } }))).toBe(3)
  })

  it('matches new loans for a saved search in the mode it loads in', () => {
    store().setCriteria(crit({ partner: { direct: 'both', partners: '246' } }))
    store().saveSearch('test-both-with-a-partner')
    const kl = getKivaLoans()
    const ready = vi.spyOn(kl, 'isReady').mockReturnValue(true)
    try {
      const direct = {
        id: 9001, partner_id: null, status: 'fundraising', funded_amount: 0, loan_amount: 1000,
        location: { country_code: 'US', country: 'United States' }, terms: { repayment_interval: 'Monthly' },
        kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_still_needed: 500,
        kl_percent_funded: 50, kl_name_arr: [], kls_use_or_descr_arr: [], sector: 'Retail', posted_date: '2026-06-01',
      } as unknown as KivaLoan
      // A Direct loan has no field partner, so a partner search cannot be about it.
      expect(store().getMatchingCriteria(direct)).not.toContain('test-both-with-a-partner')
      // A loan-only import has no portfolio group, and still matches the loans it is about.
      useCriteriaStore.setState((state) => ({ savedSearches: { ...state.savedSearches, 'loan-only': { loan: { sector: 'Retail' } } } }) as never)
      expect(store().getMatchingCriteria(direct)).toContain('loan-only')
    } finally {
      ready.mockRestore()
    }
  })

  it("names a balanced search for a loan only once the lender's own figures for each of its balancers are on hand", () => {
    const pb = (over: Record<string, unknown> = {}) => ({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all', ...over })
    useCriteriaStore.setState((state) => ({
      savedSearches: {
        ...state.savedSearches,
        'test-countries': crit({ portfolio: { pb_country: pb() } }),
        'test-regions': crit({ portfolio: { pb_region: pb() } }),
      },
    }) as never)
    const kl = getKivaLoans()
    const ready = vi.spyOn(kl, 'isReady').mockReturnValue(true)
    let slices: Record<string, { id: string; name: string; value: number; percent: number }[] | null> = {}
    const asked = vi.spyOn(kl, 'balancerSlices').mockImplementation((slice) => slices[slice] ?? null)
    useUtilsStore.setState({ lenderId: 'somelender' })
    try {
      const loan = {
        id: 9002, partner_id: null, status: 'fundraising', funded_amount: 0, loan_amount: 1000,
        location: { country_code: 'US', country: 'United States' }, terms: { repayment_interval: 'Monthly' },
        kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_still_needed: 500,
        kl_percent_funded: 50, kl_name_arr: [], kls_use_or_descr_arr: [], sector: 'Retail', posted_date: '2026-06-01',
      } as unknown as KivaLoan
      // Not read yet, or refused by Kiva: the balancer applies nothing, so neither search can
      // say the loan is one it balances toward, whatever the lender holds.
      expect(store().getMatchingCriteria(loan)).not.toContain('test-countries')
      expect(store().getMatchingCriteria(loan)).not.toContain('test-regions')
      expect(asked).toHaveBeenCalledWith('country', 'all')
      expect(asked).toHaveBeenCalledWith('region', 'all')
      // Read: a country the lender has is hidden, one they do not have is named.
      slices = { country: [{ id: 'US', name: 'United States', value: 3, percent: 100 }], region: [] }
      expect(store().getMatchingCriteria(loan)).not.toContain('test-countries')
      expect(store().getMatchingCriteria(loan)).toContain('test-regions')
      slices = { country: [{ id: 'KE', name: 'Kenya', value: 3, percent: 100 }], region: [] }
      expect(store().getMatchingCriteria(loan)).toContain('test-countries')
    } finally {
      ready.mockRestore()
      asked.mockRestore()
      useUtilsStore.setState({ lenderId: '' })
    }
  })

  it("keeps 'both' through the cleanup that drops empty values", () => {
    const c = crit({ partner: { direct: 'both', region: 'af', religion: '' } })
    store().stripNullValues(c)
    expect(c.partner).toEqual({ direct: 'both', region: 'af' })
  })

  it('an RSS link outside MFI Only carries no partner filters, so it cannot become MFI-only', () => {
    const kept = { religion: 'Secular', partner_risk_rating_min: 4 }
    expect(store().prepForRSS(crit({ partner: { direct: 'direct', region: 'na' } }))).toMatchObject({ loan: { region: 'na' }, partner: { direct: 'direct' } })
    // Both: no partner group at all — which reads back as Both.
    expect(store().prepForRSS(crit({ partner: { direct: 'both', ...kept } })).partner).toBeUndefined()
    expect(store().prepForRSS(crit({ partner: { direct: 'direct', ...kept } })).partner).toEqual({ direct: 'direct' })
    // In MFI Only they are the point of the feed, and the mode travels with them.
    expect(store().prepForRSS(crit({ partner: { direct: 'mfi', ...kept } })).partner).toEqual({ direct: 'mfi', ...kept })
    // An old search is written as the mode it implies.
    expect(store().prepForRSS(crit({ partner: kept })).partner).toEqual({ direct: 'mfi', ...kept })
    expect(store().prepForRSS(crit({ loan: { sector: 'Retail' } })).partner).toBeUndefined()
  })
})

describe('Reset, then one thing (a partner’s Show loans)', () => {
  it('is what Reset sets plus that thing, in one change the history sees once', () => {
    const changes: Criteria[] = []
    const unsubscribe = useCriteriaStore.subscribe((s, prev) => {
      if (s.lastKnown !== prev.lastKnown) changes.push(s.lastKnown)
    })
    store().setCriteria(crit({ loan: { sector: 'Retail', country_code: 'KE' }, portfolio: { exclude_portfolio_loans: 'false' } }))
    changes.length = 0
    store().startFresh(crit({ partner: { direct: 'mfi', partners: '246' } }))
    unsubscribe()
    expect(changes).toHaveLength(1)
    expect(store().lastKnown.loan).toEqual({ name: '', use: '' })
    expect(store().lastKnown.partner).toEqual({ direct: 'mfi', partners: '246' })
    expect(store().lastKnown.portfolio).toMatchObject({ exclude_portfolio_loans: 'true' })
  })

  it('stops the switcher naming the saved search it replaced, so Re-save cannot overwrite it', () => {
    store().setCriteria(crit({ loan: { sector: 'Retail' } }))
    store().saveSearch('test-reset-switch')
    expect(store().lastSwitch).toBe('test-reset-switch')
    store().startFresh(crit({ partner: { direct: 'mfi', partners: '246' } }))
    expect(store().lastSwitch).toBeNull()
    expect(store().savedSearches['test-reset-switch'].loan).toMatchObject({ sector: 'Retail' })
  })
})

describe('clearing the lender ID keeps every search’s balancers', () => {
  // Paul, 2026-09-29: "Countries I Don't Have" stopped balancing for good. Clearing the
  // lender ID switched off every balancer in every saved search.
  const bal = (over: Record<string, unknown> = {}) => ({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all', ...over })

  it('puts back the balancer of a built-in portfolio search found switched off, and leaves a lender’s own alone', async () => {
    const { restorePortfolioPresets } = await import('./criteriaStore')
    const saved = {
      countries_i_dont_have: crit({ loan: { limit_to: { enabled: true, count: 1, limit_by: 'Country' } }, portfolio: { exclude_portfolio_loans: 'true', pb_country: bal({ enabled: false }) } }),
      balance_partner_risk: crit({ portfolio: { exclude_portfolio_loans: 'true' } }),
      'my own': crit({ portfolio: { pb_sector: bal({ enabled: false }) } }),
    } as never as Parameters<typeof restorePortfolioPresets>[0]
    expect(restorePortfolioPresets(saved)).toEqual(['countries_i_dont_have', 'balance_partner_risk'])
    const s = saved as unknown as Record<string, { portfolio: Record<string, Record<string, unknown>>; loan: Record<string, unknown> }>
    expect(s.countries_i_dont_have.portfolio.pb_country).toMatchObject({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' })
    expect(s.countries_i_dont_have.loan.limit_to).toMatchObject({ limit_by: 'Country' })
    // Missing altogether: the definition's balancer.
    expect(s.balance_partner_risk.portfolio.pb_partner).toMatchObject({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'active' })
    expect(s['my own'].portfolio.pb_sector).toMatchObject({ enabled: false })
    // Nothing to do the second time.
    expect(restorePortfolioPresets(saved)).toEqual([])
  })

  it('repairs a stored copy when the store loads it (version 2 to 3)', async () => {
    const damaged = { ...store().savedSearches.countries_i_dont_have, portfolio: { exclude_portfolio_loans: 'true', pb_country: { enabled: false, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } } }
    localStorage.setItem('kivalens-criteria', JSON.stringify({ state: { savedSearches: { countries_i_dont_have: damaged }, lastSwitch: null }, version: 2 }))
    await useCriteriaStore.persist.rehydrate()
    expect((store().savedSearches.countries_i_dont_have.portfolio as Record<string, Record<string, unknown>>).pb_country).toMatchObject({ enabled: true })
  })
})

describe('balancesWhenLoaded: a stored search judged as loading it will run it', () => {
  const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'active' }
  it('reads balance by partner stored in Both as MFI Only, and a stored Direct Only as it is', async () => {
    const { balancesWhenLoaded } = await import('./criteriaStore')
    expect(balancesWhenLoaded(crit({ partner: { direct: 'both' }, portfolio: { pb_partner: pb } }))).toBe(true)
    expect(balancesWhenLoaded(crit({ partner: { direct: 'direct' }, portfolio: { pb_partner: pb } }))).toBe(false)
    expect(balancesWhenLoaded(crit({ portfolio: { pb_country: { ...pb, allactive: 'all' } } }))).toBe(true)
    expect(balancesWhenLoaded(crit({ loan: { sector: 'Food' } }))).toBe(false)
    expect(balancesWhenLoaded(undefined)).toBe(false)
  })
})

describe('isSearchInForce: choosing a stored search would change nothing', () => {
  // Paul, 2026-09-29: "when i click the button it does NOTHING bc I'm already on that ...
  // we need either to hide it or to indicate that you're already doing it."
  const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' }

  it('is the search just loaded, and no other', async () => {
    const { isSearchInForce } = await import('./criteriaStore')
    store().loadSearch('countries_i_dont_have')
    expect(isSearchInForce(store().savedSearches.countries_i_dont_have, store().lastKnown)).toBe(true)
    expect(isSearchInForce(store().savedSearches.balance_partner_risk, store().lastKnown)).toBe(false)
    expect(isSearchInForce(undefined, store().lastKnown)).toBe(false)
  })

  it('stops being it after any change, a sort included', async () => {
    const { isSearchInForce } = await import('./criteriaStore')
    store().loadSearch('expiring_soon')
    const k = store().lastKnown
    store().setCriteria({ ...k, loan: { ...k.loan, sort: 'newest' } } as Criteria)
    expect(isSearchInForce(store().savedSearches.expiring_soon, store().lastKnown)).toBe(false)
  })

  it("is judged as loading runs it: a partner search stored in Both is the one in force in MFI Only, and the portfolio's lists are not part of it", async () => {
    const { isSearchInForce } = await import('./criteriaStore')
    const stored = crit({ partner: { direct: 'both' }, portfolio: { pb_partner: pb } })
    store().setCriteria(crit({ partner: { direct: 'mfi' }, portfolio: { pb_partner: { ...pb, values: [20, 31] } } }))
    expect(isSearchInForce(stored, store().lastKnown)).toBe(true)
    store().setCriteria(crit({ partner: { direct: 'both' }, portfolio: { pb_partner: pb } }))
    expect(isSearchInForce(stored, store().lastKnown)).toBe(false)
  })
})

describe('no search keeps a balancer list: the filter reads the current lender’s own figures', () => {
  // A list is worked out from one lender's portfolio, and a search outlives its lender
  // (portfolio_balancers_apply_from_the_lender_portfolio).
  const balancer = (values?: unknown[]) => ({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all', ...(values ? { values } : {}) })
  const listOf = (c: { portfolio?: unknown } | undefined) => (c?.portfolio as Record<string, { enabled?: boolean; values?: unknown[] }> | undefined)?.pb_country

  it('are never taken from an imported search, whose lists are someone else’s', () => {
    const imported = { theirs: { loan: {}, partner: {}, portfolio: { pb_country: balancer(['Kenya']) } } }
    useCriteriaStore.getState().importSearches(imported as never)
    const stored = useCriteriaStore.getState().savedSearches.theirs.portfolio as Record<string, { enabled: boolean; values?: unknown[] }>
    expect(stored.pb_country.enabled).toBe(true)
    expect(stored.pb_country.values).toBeUndefined()
    // What was handed in is left as it was.
    expect(imported.theirs.portfolio.pb_country.values).toEqual(['Kenya'])
  })

  it('are dropped from a search set, reloaded, saved or upgraded, and the balancer stays on', () => {
    store().setCriteria(crit({ portfolio: { pb_country: balancer(['Kenya']) } }))
    expect(listOf(store().lastKnown)).toEqual(balancer())
    store().reloadCriteria(crit({ portfolio: { pb_country: balancer(['Kenya']) } }))
    expect(listOf(store().lastKnown)).toEqual(balancer())
    // A search in force that came by another way (a version that stored lists) is saved without it.
    useCriteriaStore.setState({ lastKnown: crit({ portfolio: { pb_country: balancer(['Kenya']) } }) })
    store().saveSearch('test-kept-list')
    expect(listOf(store().savedSearches['test-kept-list'])).toEqual(balancer())
    expect(listOf(store().fixUpgrades(crit({ portfolio: { pb_country: balancer(['Kenya']) } })))).toEqual(balancer())
  })

  it('are not in the built-in portfolio searches', async () => {
    vi.resetModules()
    localStorage.clear()
    const fresh = (await import('./criteriaStore')).useCriteriaStore.getState().savedSearches
    expect(fresh.countries_i_dont_have.portfolio.pb_country).not.toHaveProperty('values')
    expect(fresh.balance_partner_risk.portfolio.pb_partner).not.toHaveProperty('values')
  })

  it('are dropped from the search in force and every saved search when a stored copy from version 3 loads', async () => {
    localStorage.setItem(
      'kivalens-criteria',
      JSON.stringify({
        state: { lastKnown: crit({ portfolio: { pb_country: balancer(['Kenya']) } }), savedSearches: { mine: crit({ portfolio: { pb_country: balancer(['Kenya']) } }) }, lastSwitch: null },
        version: 3,
      }),
    )
    await useCriteriaStore.persist.rehydrate()
    expect(listOf(store().lastKnown)).toEqual(balancer())
    expect(listOf(store().savedSearches.mine)).toEqual(balancer())
    localStorage.removeItem('kivalens-criteria')
  })

  it('reach the Portfolio tab for the current lender: it reads again when the lender changes', () => {
    const tabs = readFileSync(path.join(process.cwd(), 'src/components/CriteriaTabs.tsx'), 'utf8')
    expect(tabs).toMatch(/const effectDeps = \[[^\]]*\blenderId\b[^\]]*\] as const/)
    // savedSearchCounts.test.tsx exercises the Saved tab across a lender switch
    // and a change to the selected saved search through the rendered controls.
  })
})

describe('a stored search in force that is not a search', () => {
  it('is not restored: the page keeps the search it has', async () => {
    // Codex round 3 on 12945252: {"lastKnown": null} was kept, and the criteria panel threw reading lastKnown.loan.
    const kept = crit({ loan: { sector: 'Kept' }, partner: { direct: 'both' } })
    for (const lastKnown of [null, 'Retail', [], 5]) {
      useCriteriaStore.setState({ lastKnown: kept })
      localStorage.setItem('kivalens-criteria', JSON.stringify({ state: { lastKnown }, version: 3 }))
      await useCriteriaStore.persist.rehydrate()
      expect([lastKnown, store().lastKnown]).toEqual([lastKnown, kept])
    }
    localStorage.removeItem('kivalens-criteria')
  })

  it('is restored with each group it holds that is not an object read as empty, as the filter reads it', async () => {
    for (const loan of [undefined, null, [], 5, 'Retail', { sector: 'Retail' }]) {
      localStorage.setItem('kivalens-criteria', JSON.stringify({ state: { lastKnown: { loan, partner: { direct: 'mfi', partners: '10' } } }, version: 3 }))
      await useCriteriaStore.persist.rehydrate()
      const { lastKnown } = store()
      const expected = loan && typeof loan === 'object' && !Array.isArray(loan) ? loan : {}
      expect([loan, lastKnown.loan, lastKnown.partner, lastKnown.portfolio]).toEqual([loan, expected, { direct: 'mfi', partners: '10' }, {}])
    }
    localStorage.removeItem('kivalens-criteria')
  })
})

describe('a saved search is read as loading it puts it in force (Codex round 4)', () => {
  // A search saved before the exclusion was text holds exclude_portfolio_loans: true. Loading it
  // upgrades that to 'true' (fixUpgrades), which the filter applies; read without the upgrade, the
  // list counted 5 loans and showed 4 once the search was opened.
  const legacy = () => crit({ loan: { sector: 'Retail' }, portfolio: { exclude_portfolio_loans: true } })

  it('counts it as it loads', async () => {
    const { countSavedSearch } = await import('./criteriaStore')
    const kl = { filter: (c: Criteria) => (c.portfolio?.exclude_portfolio_loans === 'true' ? [1, 2, 3, 4] : [1, 2, 3, 4, 5]) }
    expect(countSavedSearch(kl, crit())).toBeNull()
    expect(countSavedSearch(kl, legacy(), true)).toBe(4)
    expect(countSavedSearch(kl, crit({ portfolio: { exclude_portfolio_loans: false } }), true)).toBe(5)
  })

  it('shows, shares and exports it as it loads, and leaves the stored search as it is', () => {
    useCriteriaStore.setState((state) => ({ savedSearches: { ...state.savedSearches, 'test-legacy': { ...legacy(), loan: { sector: 'Retail', activity: null } } } }) as never)
    expect(store().getSavedSearch('test-legacy')?.portfolio).toEqual({ exclude_portfolio_loans: 'true' })
    expect(store().getSavedSearch('test-legacy')?.loan).toEqual({ sector: 'Retail' })
    expect(store().savedSearches['test-legacy']).toEqual({ ...legacy(), loan: { sector: 'Retail', activity: null } })
  })

  it('names it for a new loan only when the loan is not one the lender has', () => {
    useCriteriaStore.setState((state) => ({ savedSearches: { ...state.savedSearches, 'test-legacy': legacy() } }) as never)
    const kl = getKivaLoans()
    const ready = vi.spyOn(kl, 'isReady').mockReturnValue(true)
    const { lenderId, lenderLoans } = kl
    kl.lenderId = 'somelender'
    kl.lenderLoans = { somelender: [9003] }
    try {
      const loan = (id: number) => ({
        id, partner_id: null, status: 'fundraising', funded_amount: 0, loan_amount: 1000,
        location: { country_code: 'US', country: 'United States' }, terms: { repayment_interval: 'Monthly' },
        kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_still_needed: 500,
        kl_percent_funded: 50, kl_name_arr: [], kls_use_or_descr_arr: [], sector: 'Retail', posted_date: '2026-06-01',
      }) as unknown as KivaLoan
      expect(store().getMatchingCriteria(loan(9003))).not.toContain('test-legacy')
      expect(store().getMatchingCriteria(loan(9004))).toContain('test-legacy')
    } finally {
      ready.mockRestore()
      kl.lenderId = lenderId
      kl.lenderLoans = lenderLoans
    }
  })
})

describe('an imported search the store cannot hold (Codex round 4)', () => {
  const nested = (levels: number) => {
    let d: unknown = 'Retail'
    for (let i = 0; i < levels; i++) d = { a: d }
    return d
  }

  it('is left out and named, and the others are added', () => {
    expectProblemReports('saved searches: an imported search could not be copied:')
    // The import stored every search in one step, and a search nested 4,000 levels deep threw
    // in structuredClone, so none was added and the page said nothing.
    const { added, refused } = store().importSearches({
      'test-too-deep': crit({ loan: { sector: nested(4_000) } }),
      'test-deep': crit({ loan: { sector: nested(500) } }),
      'test-fine': crit({ loan: { sector: 'Retail' } }),
    } as never)
    expect([added, refused]).toEqual([['test-deep', 'test-fine'], ['test-too-deep']])
    expect(store().savedSearches['test-too-deep']).toBeUndefined()
    expect(store().savedSearches['test-fine'].loan).toEqual({ sector: 'Retail' })
    // Saved again, it is said to replace the search of its name.
    expect(store().importSearches({ 'test-fine': crit({ loan: { sector: 'Food' } }) } as never)).toEqual({ added: [], replaced: ['test-fine'], refused: [], unsaved: [] })
    // A search stored so is loaded by the same store.
    store().loadSearch('test-deep')
    expect(JSON.stringify(store().lastKnown.loan)).toBe(JSON.stringify({ sector: nested(500) }))
  })

})

describe('an import the browser will not store (Codex round 5)', () => {
  const realSetItem = Storage.prototype.setItem
  /** The browser's storage for the site, with room for this many more characters of searches. */
  const roomFor = (characters: number) => {
    const limit = (localStorage.getItem('kivalens-criteria') ?? '').length + characters
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === 'kivalens-criteria' && value.length > limit) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      realSetItem.call(this, key, value)
    })
  }
  const stored = () => JSON.parse(localStorage.getItem('kivalens-criteria') ?? '{}').state?.savedSearches ?? {}

  it('names a search the browser refuses as not stored, and keeps the ones it can', () => {
    expectProblemReports(
      'Storing imported searches together failed:',
      'saved searches: an imported search could not be kept:',
    )
    // The import called both searches too deep, and both were gone at the next reload: the
    // page's copy kept the refused search, so every later write carried it and failed with it.
    store().importSearches({ 'test-baseline': crit({ loan: { sector: 'Retail' } }) } as never)
    const quota = roomFor(220)
    try {
      const report = store().importSearches({
        'test-room-needed': crit({ loan: { use: 'x'.repeat(500) } }),
        'test-small': crit({ loan: { sector: 'Agriculture' } }),
      } as never)
      expect(report).toEqual({ added: ['test-small'], replaced: [], refused: [], unsaved: ['test-room-needed'] })
    } finally {
      quota.mockRestore()
    }
    // The page holds what the browser holds, so a reload shows the same searches.
    expect(Object.hasOwn(store().savedSearches, 'test-room-needed')).toBe(false)
    expect(Object.keys(stored()).filter((n) => n.startsWith('test-')).sort()).toEqual(['test-baseline', 'test-small'])
    expect(store().savedSearches['test-small'].loan).toEqual({ sector: 'Agriculture' })
  })

  it('names a search too deep to write as too deep, and keeps the rest', () => {
    expectProblemReports(
      'Storing imported searches together failed:',
      'saved searches: an imported search could not be kept:',
    )
    // JSON.stringify, which writes the browser's copy, overflows on a value nested deeply enough.
    const writes = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (value.includes('Too deep to write')) throw new RangeError('Maximum call stack size exceeded')
      realSetItem.call(this, key, value)
    })
    try {
      const report = store().importSearches({
        'test-deep-write': crit({ loan: { sector: 'Too deep to write' } }),
        'test-fine': crit({ loan: { sector: 'Retail' } }),
      } as never)
      expect(report).toEqual({ added: ['test-fine'], replaced: [], refused: ['test-deep-write'], unsaved: [] })
    } finally {
      writes.mockRestore()
    }
    expect(Object.hasOwn(store().savedSearches, 'test-deep-write')).toBe(false)
  })

  it('names every search not stored, and never throws, when the browser stores nothing', () => {
    expectProblemReports(
      'Storing imported searches together failed:',
      'Restoring saved searches in storage failed:',
      'saved searches: an imported search could not be kept:',
    )
    // Putting the searches back is a write too, which such a browser refuses as well.
    store().importSearches({ 'test-kept-before': crit({ loan: { sector: 'Retail' } }) } as never)
    const was = store().savedSearches
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === 'kivalens-criteria') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      realSetItem.call(this, key, value)
    })
    try {
      let report: unknown
      expect(() => {
        report = store().importSearches({ 'test-no-room': crit({ loan: { sector: 'Food' } }) } as never)
      }).not.toThrow()
      expect(report).toEqual({ added: [], replaced: [], refused: [], unsaved: ['test-no-room'] })
    } finally {
      full.mockRestore()
    }
    expect(store().savedSearches).toEqual(was)
  })

  it('writes the copy in the browser once for the whole import', () => {
    // A write per search rewrote every saved search each time: 1,000 searches, 1,000 writes.
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    try {
      const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`test-many-${i}`, crit({ loan: { sector: 'Retail' } })]))
      expect(store().importSearches(many as never).added).toHaveLength(50)
      expect(writes.mock.calls.filter(([key]) => key === 'kivalens-criteria')).toHaveLength(1)
    } finally {
      writes.mockRestore()
    }
  })
})

describe('the browser partner search with a value nested too deeply to write (Codex round 5)', () => {
  it('filters without its cache rather than throw making the cache key', () => {
    expectProblemReports('Building the partner search cache key failed:')
    let partners: unknown = 12
    for (let i = 0; i < 12_000; i++) partners = [partners]
    const kl = getKivaLoans()
    expect(() => kl.filterPartners({ partner: { direct: 'mfi', partners }, portfolio: {} } as never, true)).not.toThrow()
  })
})
