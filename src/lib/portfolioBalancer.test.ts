import { describe, expect, it, vi } from 'vitest'
import { balancerSettings, balancersCounted, balancersInUse, filterLoans, partnerCriteriaSet, portfolioBalancer, rangeCounter, rangeDistributions, resolveBalancerValues, withoutBalancerLists } from '../../server/loanFilter.mjs'
import { balancingState, enabledBalancers } from './balancingStatus'
import type { Criteria } from '../types'

/**
 * Paul, 2026-09-26: "when i selected the the preset "Countries I don't have" it looked
 * like it worked but when i investigated, it hadn't actually looked at my portfolio."
 * A balancer's list is derived from the lender's portfolio, and a search that arrived
 * without it (a reload, Back, a link, a saved search picked before the portfolio was
 * read) filtered nothing while looking applied. The filter works the list out from
 * the lender's portfolio itself (portfolioBalancer in server/loanFilter.mjs).
 */

const mkLoan = (o: Record<string, unknown>) => ({
  status: 'fundraising', funded_amount: 0, loan_amount: 1000,
  location: { country_code: 'KE', country: 'Kenya' }, terms: { repayment_interval: 'Monthly' },
  kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_still_needed: 500,
  kl_percent_funded: 50, kl_name_arr: [], kls_use_or_descr_arr: [], kl_newest_sort: 0,
  posted_date: '2026-06-01', sector: 'Retail', activity: 'Retail', ...o,
})
const where = (code: string, country: string) => ({ location: { country_code: code, country } })

const partners = [
  { id: 10, status: 'active', rating: 5, kl_regions: ['af'], kl_sp: [], countries: [{ iso_code: 'KE', region: 'Africa' }] },
  { id: 20, status: 'active', rating: 2, kl_regions: ['sa'], kl_sp: [], countries: [{ iso_code: 'PE', region: 'South America' }] },
]
const loans = [
  mkLoan({ id: 1, partner_id: 10, ...where('KE', 'Kenya') }),
  mkLoan({ id: 2, partner_id: 20, ...where('UG', 'Uganda'), kl_percent_women: 0 }),
  mkLoan({ id: 3, partner_id: 20, ...where('PE', 'Peru') }),
  mkLoan({ id: 4, partner_id: 10, ...where('KE', 'Kenya'), kl_percent_women: 0 }),
  mkLoan({ id: 5, partner_id: null, ...where('US', 'United States') }),
]

// What Kiva's SuperGraph says this lender has: Kenya and Uganda by country, partner 10.
const PORTFOLIO: Record<string, Array<{ id: string; name: string; value: number; percent: number }>> = {
  'country|all': [
    { id: '2', name: 'Kenya', value: 6, percent: 60 },
    { id: '5', name: 'Uganda', value: 4, percent: 40 },
  ],
  'partner|active': [{ id: '10', name: 'Partner Ten', value: 3, percent: 100 }],
  'gender|all': [{ id: 'f', name: 'Female', value: 5, percent: 100 }],
  'region|all': [{ id: 'af', name: 'Africa', value: 5, percent: 100 }],
}
const balancerSlices = vi.fn((sliceBy: string, include: string) => PORTFOLIO[`${sliceBy}|${include}`] ?? null)
const withPortfolio = { loans, activePartners: partners, atheistListProcessed: false, balancerSlices }
const withoutPortfolio = { loans, activePartners: partners, atheistListProcessed: false }
const ids = (criteria: Record<string, unknown>, ctx: Record<string, unknown>) =>
  filterLoans(criteria, ctx).map((l: { id: number }) => l.id).sort((a: number, b: number) => a - b)

// "Countries I Don't Have" as an address carries it: the settings, no list.
const countriesIDontHave = {
  partner: { direct: 'both' },
  portfolio: { pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } },
}

describe('a balancer works its list out from the lender’s portfolio', () => {
  it('hides the countries the lender has, however the search arrived', () => {
    expect(ids(countriesIDontHave, withPortfolio)).toEqual([3, 5])
    expect(balancerSlices).toHaveBeenCalledWith('country', 'all')
  })

  it('filters nothing without the portfolio, which is exactly why the page must say so', () => {
    expect(ids(countriesIDontHave, withoutPortfolio)).toEqual([1, 2, 3, 4, 5])
  })

  it('prefers the portfolio to a list stored in the search, which may be stale', () => {
    const stale = { ...countriesIDontHave, portfolio: { pb_country: { ...countriesIDontHave.portfolio.pb_country, values: ['Peru'] } } }
    expect(ids(stale, withPortfolio)).toEqual([3, 5])
  })

  // A stored list was worked out from somebody's portfolio, and it reached the search under
  // another lender (a Portfolio-tab write after a lender change, History, an old import, a
  // late Ask KivaLens turn: src/stores/balancerListsStayTheLenders.test.tsx). The browser
  // filter never stands in with one: until the lender's own figures are read, or when Kiva
  // refuses them, or with no lender ID, the balancer hides nothing and the line under the
  // count says so (Paul, 2026-12-06).
  it('never stands in with a list stored in the search while the lender’s figures are missing', () => {
    const stored = { ...countriesIDontHave, portfolio: { pb_country: { ...countriesIDontHave.portfolio.pb_country, values: ['Kenya'] } } }
    expect(ids(stored, { ...withoutPortfolio, balancerSlices: () => null })).toEqual([1, 2, 3, 4, 5])
  })

  it('never hides every loan for a stored "show only" list of none', () => {
    const showNone = { partner: { direct: 'both' }, portfolio: { pb_country: { enabled: true, hideshow: 'show', ltgt: 'gt', percent: 0, allactive: 'all', values: [] } } }
    expect(ids(showNone, { ...withoutPortfolio, balancerSlices: () => null })).toEqual([1, 2, 3, 4, 5])
  })

  it('never balances by partner from a stored list: MFI Only shows every loan with a partner until the figures arrive', () => {
    const stored = { portfolio: { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'active', values: [10] } } }
    expect(ids(stored, { ...withoutPortfolio, balancerSlices: () => null })).toEqual([1, 2, 3, 4])
    // Not a partner criterion either: its list comes from the portfolio, never the search.
    expect(partnerCriteriaSet(stored)).toBe(false)
  })

  it('applies the list the server resolved for a feed, whose context reads no portfolio itself (RSS, lenderData.mjs)', () => {
    const resolved = { ...countriesIDontHave, portfolio: { pb_country: { ...countriesIDontHave.portfolio.pb_country, values: ['Kenya'] } } }
    expect(ids(resolved, withoutPortfolio)).toEqual([2, 3, 5])
  })

  it('counts balance by partner from the lender’s figures in the histograms, as the list does', () => {
    const balancePartnerRisk = { portfolio: { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'active' } } }
    const d = rangeDistributions(balancePartnerRisk, withPortfolio, {
      loan: { loan_amount: { min: 0, max: 10000, count: 40, discrete: false } },
      partner: { partner_risk_rating: { min: 0, max: 5, count: 11, discrete: true } },
    })
    const sum = (a: number[]) => a.reduce((n, v) => n + v, 0)
    // Partner 10's loans are hidden from the list, so the histograms leave them out too.
    expect(ids(balancePartnerRisk, withPortfolio)).toEqual([2, 3])
    expect(sum(d.loan.loan_amount)).toBe(2)
    expect(sum(d.partner.partner_risk_rating)).toBe(2)
    expect(rangeCounter(balancePartnerRisk, withPortfolio, 'partner', 'partner_risk_rating')(null, null)).toBe(2)
  })

  it('applies the threshold: below 50% hides only Uganda', () => {
    const under = { partner: { direct: 'both' }, portfolio: { pb_country: { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: 50, allactive: 'all' } } }
    expect(ids(under, withPortfolio)).toEqual([1, 3, 4, 5])
  })

  it('shows only what the lender has when set to show', () => {
    const only = { partner: { direct: 'both' }, portfolio: { pb_country: { enabled: true, hideshow: 'show', ltgt: 'gt', percent: 0, allactive: 'all' } } }
    expect(ids(only, withPortfolio)).toEqual([1, 2, 4])
  })

  it('balances by partner from the active portfolio, by numeric partner id', () => {
    const balancePartnerRisk = { portfolio: { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'active' } } }
    // MFI Only (balancing by partner means it), and partner 10's loans hidden.
    expect(ids(balancePartnerRisk, withPortfolio)).toEqual([2, 3])
    expect(balancerSlices).toHaveBeenCalledWith('partner', 'active')
  })

  it('balances by gender and by region the same way', () => {
    const gender = { partner: { direct: 'both' }, portfolio: { pb_gender: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } } }
    expect(ids(gender, withPortfolio)).toEqual([2, 4])
    const region = { partner: { direct: 'both' }, portfolio: { pb_region: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } } }
    // Loan 2 is in Uganda even though its partner only lists Peru.
    expect(ids(region, withPortfolio)).toEqual([3, 5])
    expect(ids({ ...region, loan: { region: 'af' } }, withPortfolio)).toEqual([])
    expect(ids({ ...region, loan: { region: 'na' } }, withPortfolio)).toEqual([5])
  })

  it('reaches every count the engine gives, not only the result list', () => {
    const count = rangeCounter(countriesIDontHave, withPortfolio, 'loan', 'loan_amount')
    expect(count(null, null)).toBe(2)
  })

  it('leaves a balancer that is off alone', () => {
    const off = { enabled: false, values: ['Kenya'] }
    expect(portfolioBalancer(off, 'country', withPortfolio)).toBe(off)
  })
})

describe('which part of the portfolio a balancer weighs', () => {
  it('is the whole portfolio unless it says active: a missing, blank or unknown setting asks Kiva for all', () => {
    for (const allactive of [undefined, null, '', 'everything']) {
      const asked: string[] = []
      const config = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive } as never
      portfolioBalancer(config, 'country', { balancerSlices: (_slice: string, include: string) => (asked.push(include), []) } as never)
      expect(asked, String(allactive)).toEqual(['all'])
      expect(balancersInUse({ portfolio: { pb_country: config } }), String(allactive)).toEqual([['country', 'all']])
    }
    expect(balancersInUse({ portfolio: { pb_country: { enabled: true, allactive: 'active' } } })).toEqual([['country', 'active']])
  })
})

describe('a balancer’s settings are read one way', () => {
  it('reads a missing, blank or odd setting as the filter applies it, and a percent outside 0 to 100 as the nearer end', () => {
    expect(balancerSettings({ hideshow: 'show', ltgt: 'gt', percent: 15, allactive: 'active' })).toEqual({ hideshow: 'show', ltgt: 'gt', percent: 15, allactive: 'active' })
    expect(balancerSettings({})).toEqual({ hideshow: 'hide', ltgt: 'lt', percent: 0, allactive: 'all' })
    expect(balancerSettings({ hideshow: 'sideways', ltgt: '', percent: 'abc', allactive: 'everything' })).toEqual({ hideshow: 'hide', ltgt: 'lt', percent: 0, allactive: 'all' })
    expect(balancerSettings({ percent: '5' }).percent).toBe(5)
    expect(balancerSettings({ percent: 150 }).percent).toBe(100)
    expect(balancerSettings({ percent: -3 }).percent).toBe(0)
    expect(balancerSettings(null)).toEqual({ hideshow: 'hide', ltgt: 'lt', percent: 0, allactive: 'all' })
  })

  it('the filter applies a percent above 100 as 100, the most the row and an address can say', () => {
    const slices = [{ id: 'PE', name: 'Peru', value: 20, percent: 100 }]
    expect(resolveBalancerValues({ ltgt: 'lt', percent: 150 }, slices, 'country')).toEqual([])
    expect(resolveBalancerValues({ ltgt: 'gt', percent: 'abc' }, slices, 'country')).toEqual(['Peru'])
  })

  it('never throws on what an imported search holds, and a balancer whose figures are missing still applies nothing', () => {
    // Codex round 4, 2026-12-06: the saved-search importer takes {"toString": null}, which
    // Number() refuses; reading the scope converted the percent and threw before the filter
    // could find the figures missing.
    const odd = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: { toString: null }, allactive: ['all'] }
    expect(balancerSettings(odd)).toEqual({ hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' })
    expect(balancerSettings({ percent: Object.create(null) }).percent).toBe(0)
    // What Number() reads, it still reads: a percent imported as [50] stays 50%.
    expect(balancerSettings({ percent: [50] }).percent).toBe(50)
    const noFigures = { ...withPortfolio, balancerSlices: () => null }
    expect(ids({ loan: {}, partner: {}, portfolio: { pb_country: odd } }, noFigures)).toEqual([1, 2, 3, 4, 5])
  })

  it('a "show" it does not know hides, as the row says', () => {
    const config = { enabled: true, hideshow: 'Show', ltgt: 'gt', percent: 0, allactive: 'all' }
    expect(ids({ loan: {}, partner: {}, portfolio: { pb_country: config } }, withPortfolio)).toEqual([3, 5])
  })
})

describe('a search keeps no balancer lists', () => {
  it('drops every balancer’s list and keeps its settings, and leaves a search without one as it is', () => {
    const withLists = {
      loan: { sector: 'Retail' },
      partner: { direct: 'mfi' },
      portfolio: {
        exclude_portfolio_loans: 'true',
        pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all', values: ['Kenya'] },
        pb_partner: { enabled: false, values: [10] },
      },
    }
    expect(withoutBalancerLists(withLists)).toEqual({
      loan: { sector: 'Retail' },
      partner: { direct: 'mfi' },
      portfolio: {
        exclude_portfolio_loans: 'true',
        pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' },
        pb_partner: { enabled: false },
      },
    })
    // The search it was given is not changed.
    expect(withLists.portfolio.pb_country.values).toEqual(['Kenya'])
    const none = { loan: {}, partner: {}, portfolio: { pb_country: { enabled: true } } }
    expect(withoutBalancerLists(none)).toBe(none)
    const loanOnly = { loan: { sector: 'Retail' } }
    expect(withoutBalancerLists(loanOnly)).toBe(loanOnly)
    expect(withoutBalancerLists(null)).toBeNull()
  })
})

describe('the rule for a balancer’s list, shared by the site, the Portfolio tab and RSS', () => {
  it('keeps slices above (gt) or below (lt) the percent; partner ids as numbers', () => {
    const slices = [
      { id: '10', name: 'A', value: 1, percent: 60 },
      { id: 'x', name: 'B', value: 1, percent: 40 },
    ]
    expect(resolveBalancerValues({ ltgt: 'gt', percent: 50 }, slices, 'country')).toEqual(['A'])
    expect(resolveBalancerValues({ ltgt: 'lt', percent: 50 }, slices, 'country')).toEqual(['B'])
    // A partner id that is not a number is dropped, never kept as NaN.
    expect(resolveBalancerValues({ ltgt: 'gt', percent: 0 }, slices, 'partner')).toEqual([10])
  })
})

describe('what a balancer that is on is doing', () => {
  const failed = (sliceBy: string, include: string) => [{ sliceBy, include }]
  const criteria = countriesIDontHave as unknown as Criteria
  const held = () => true
  const missing = () => false

  it('lists the balancers that are on, with the part of the portfolio each reads', () => {
    expect(enabledBalancers(criteria)).toEqual([{ sliceBy: 'country', include: 'all' }])
    expect(enabledBalancers({ portfolio: {} } as Criteria)).toEqual([])
  })

  it('is applied once the portfolio it reads is on hand, and reading until then', () => {
    expect(balancingState(criteria, 'examplelender', [], held)).toBe('applied')
    expect(balancingState(criteria, 'examplelender', [], missing)).toBe('reading')
    // Only the part it reads counts.
    expect(balancingState(criteria, 'examplelender', [], (sliceBy, include) => sliceBy === 'country' && include === 'all')).toBe('applied')
  })

  it('needs a lender ID', () => {
    expect(balancingState(criteria, '', [], held)).toBe('needs-lender')
  })

  it('says when Kiva would not return the part of the portfolio it reads, and only that part', () => {
    expect(balancingState(criteria, 'examplelender', failed('country', 'all'), missing)).toBe('not-read')
    expect(balancingState(criteria, 'examplelender', failed('country', 'active'), held)).toBe('applied')
    expect(balancingState(criteria, 'examplelender', failed('partner', 'all'), held)).toBe('applied')
  })

  it('has nothing to say when no balancer is on', () => {
    expect(balancingState({ portfolio: {} } as Criteria, '', failed('country', 'all'), missing)).toBeNull()
  })
})

describe('the balancers what a search shows depends on', () => {
  const partner = { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } }
  const country = { pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'active' } }
  const search = (direct: string, portfolio: Record<string, unknown>) => ({ partner: { direct }, portfolio, loan: {} })

  it('are those it applies, and in Direct Only balance by partner for its count of MFI loans', () => {
    expect(balancersCounted(search('mfi', { ...partner, ...country }))).toEqual(balancersInUse(search('mfi', { ...partner, ...country })))
    const pairs = (c: unknown) => new Set(balancersCounted(c).map(([sliceBy, include]) => `${sliceBy}:${include}`))
    expect(pairs(search('direct', { ...partner, ...country }))).toEqual(new Set(['country:active', 'partner:all']))
    expect(balancersCounted(search('both', { ...partner, ...country }))).toEqual([['country', 'active']])
  })
})
