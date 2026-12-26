import { describe, expect, it } from 'vitest'
import {
  cappedCount, filterLoans, matchingLoans, partnerModeGaps, rangeCounter, rangeDistributions, resultCaps,
} from '../../server/loanFilter.mjs'
import { dropdownOptionCounts, LOAN_FACET_KEYS, partnerModeCounts, type CountingSearch } from './optionCounts'
import { resultCapsText } from './describeCriteria'
import { translate } from '../i18n'
import type { Criteria, KivaLoan, Partner } from '../types'

/**
 * Every count on the criteria panel says what choosing would return, and a search
 * with result caps ("Limit to N per ...", limit_results) returns fewer loans than
 * match. These run each count against filterLoans itself, the list the lender sees,
 * under every cap the panel and an imported search can set.
 */

const mkLoan = (o: Record<string, unknown>) => ({
  status: 'fundraising',
  funded_amount: 0,
  loan_amount: 1000,
  location: { country_code: 'KE', country: 'Kenya' },
  terms: { repayment_interval: 'Monthly', loss_liability: { currency_exchange: 'shared' } },
  kls_tags: [],
  themes: [],
  borrower_count: 1,
  kl_percent_women: 100,
  kl_still_needed: 500,
  kl_percent_funded: 50,
  kl_name_arr: [],
  kls_use_or_descr_arr: [],
  kl_newest_sort: 0,
  posted_date: '2026-06-01',
  ...o,
})

const partners = [
  { id: 10, name: 'A', status: 'active', rating: 5, default_rate: 1, kl_regions: ['af'], kl_sp: [1, 3], normalizedReligions: ['Secular'], countries: [{ iso_code: 'KE' }] },
  { id: 20, name: 'B', status: 'active', rating: 3.5, default_rate: 4, kl_regions: ['as'], kl_sp: [1], countries: [{ iso_code: 'PH' }] },
  { id: 30, name: 'C', status: 'active', rating: 2, default_rate: 12, kl_regions: ['af'], kl_sp: [], countries: [{ iso_code: 'UG' }] },
] as unknown as Partner[]

const COUNTRIES = [['KE', 'Kenya'], ['PH', 'Philippines'], ['UG', 'Uganda'], ['PE', 'Peru']]
const SECTORS = ['Agriculture', 'Retail', 'Food', 'Services']
const ACTIVITIES = ['Farming', 'Dairy', 'Retail', 'Bakery', 'Taxi']
const PARTNER_IDS = [10, 20, 30, null]
const THEMES = [['Green'], ['Green', 'Youth'], [], ['Youth']]
const TAGS = [['#Vegan'], [], ['#Vegan', '#Eco-friendly'], ['user_favorite']]

// 40 loans spread unevenly over every cap group, so groups of one, two and many
// meet each cap. Posted dates and amounts vary, so the sort decides which loans a
// cap keeps (the counts must not depend on that).
const loans = Array.from({ length: 40 }, (_, i) => {
  const [code, country] = COUNTRIES[(i * 7) % 4 === 3 && i % 3 ? 0 : (i * 7) % 4]
  return mkLoan({
    id: i + 1,
    sector: SECTORS[(i * 5 + (i >> 3)) % 4],
    activity: ACTIVITIES[(i * 3) % 5],
    partner_id: PARTNER_IDS[(i * 11) % 4],
    location: { country_code: code, country },
    themes: THEMES[i % 4],
    kls_tags: TAGS[(i * 3) % 4],
    loan_amount: 100 + ((i * 397) % 4900),
    borrower_count: 1 + ((i * 13) % 9),
    kl_newest_sort: (i * 37) % 41,
    posted_date: `2026-06-${String(1 + (i % 28)).padStart(2, '0')}`,
    terms: { repayment_interval: i % 5 ? 'Monthly' : 'Irregularly', loss_liability: { currency_exchange: i % 2 ? 'shared' : 'none' } },
  })
})
const ctx = { loans, activePartners: partners, atheistListProcessed: false }

type Caps = Record<string, unknown>
const limitTo = (count: number, limit_by?: string) => ({ limit_to: { enabled: true, count, ...(limit_by ? { limit_by } : {}) } })
// Every cap the panel and an imported search can set, and ones that cap nothing.
const CAPS: Caps[] = [
  limitTo(1, 'Country'),
  limitTo(2, 'Country'),
  limitTo(1, 'Partner'),
  limitTo(1), // unset group: Partner, as the panel shows it
  limitTo(3, 'Sector'),
  limitTo(1, 'Activity'),
  { limit_results: 1 },
  { limit_results: 7 },
  { ...limitTo(1, 'Country'), limit_results: 2 },
  { ...limitTo(2, 'Sector'), limit_results: 5 },
  // Caps nothing: off, an unknown group, a cap below one, text.
  { limit_to: { enabled: false, count: 1, limit_by: 'Country' } },
  limitTo(1, 'Region'),
  { limit_results: 0 },
  { limit_results: 'many' },
]
const SORTS = [undefined, 'newest', 'amount_high']

const search = (loan: Record<string, unknown>, partner: Record<string, unknown> = {}) =>
  ({ loan, partner, portfolio: {} }) as unknown as Criteria
const shown = (c: Criteria) => filterLoans<KivaLoan>(c, ctx).length

const engine: CountingSearch = {
  filter: (c) => filterLoans<KivaLoan>(c, ctx),
  matching: (c) => matchingLoans<KivaLoan>(c, ctx),
  partnerOf: (loan) => partners.find((p) => p.id === loan.partner_id),
}

// The options a dropdown offers: every value any loaded loan carries, and one none does.
const OPTIONS: Record<string, string[]> = {
  country_code: [...COUNTRIES.map(([code]) => code), 'ZZ'],
  sector: [...SECTORS, 'Housing'],
  activity: [...ACTIVITIES, 'Fishing'],
  themes: ['Green', 'Youth', 'Water'],
  tags: ['#Vegan', '#Eco-friendly', 'user_favorite', '#Parent'],
  repayment_interval: ['Monthly', 'Irregularly', 'Bullet'],
  currency_exchange_loss_liability: ['shared', 'none'],
  partners: ['10', '20', '30', '99'],
  region: ['af', 'as', 'sa'],
  social_performance: ['1', '3', '5'],
  religion: ['Secular', 'Unknown', 'Christian'],
}
const PARTNER_KEYS = new Set(['partners', 'region', 'social_performance', 'religion'])

describe('MFI / Direct menu', () => {
  it('accounts for 86 in Both, 29 in MFI Only and zero Direct, including after a mode change', () => {
    const catalog = {
      ...ctx,
      loans: Array.from({ length: 86 }, (_, i) => mkLoan({ id: i + 1, partner_id: i < 29 ? 10 : 20 })),
    }
    const matching = (c: Criteria) => matchingLoans<KivaLoan>(c, catalog)
    for (const direct of ['both', 'mfi', 'direct']) {
      const c = search({}, { direct, partners: '10' })
      expect(partnerModeCounts(c, { matching })).toEqual({
        counts: { both: 86, mfi: 29, direct: 0 }, totalMfi: 86, excludedMfi: 57,
      })
      expect(partnerModeCounts(search({}, { direct }), { matching })).toEqual({
        counts: { both: 86, mfi: 86, direct: 0 }, totalMfi: 86, excludedMfi: 0,
      })
    }
  })

  it('separates partner exclusions from each mode’s result limits and Direct loans', () => {
    for (const caps of CAPS) {
      const c = search(caps, { direct: 'both', partners: '10' })
      const { counts, totalMfi, excludedMfi } = partnerModeCounts(c, engine)
      expect([totalMfi, excludedMfi]).toEqual([30, 20])
      for (const direct of ['both', 'mfi', 'direct'] as const) {
        expect(counts[direct]).toBe(shown(search(caps, { direct, partners: '10' })))
      }
    }
  })
})

describe('result caps', () => {
  it('cappedCount is the length filterLoans returns, for every cap and sort', () => {
    for (const caps of CAPS) {
      for (const sort of SORTS) {
        for (const other of [{}, { sector: 'Agriculture,Food' }, { country_code: 'KE' }]) {
          const c = search({ ...other, ...caps, sort })
          expect(cappedCount(matchingLoans(c, ctx), resultCaps(c)), JSON.stringify(c.loan)).toBe(shown(c))
        }
      }
    }
  })

  it('the count bar is told how many matching loans the caps leave out', () => {
    for (const caps of CAPS) {
      for (const partner of [{ direct: 'both' }, { direct: 'mfi' }]) {
        const c = search({ ...caps, sort: 'newest' }, partner)
        expect(partnerModeGaps(c, ctx).heldByCaps, JSON.stringify(caps)).toBe(matchingLoans(c, ctx).length - shown(c))
      }
    }
    expect(partnerModeGaps(search(limitTo(1, 'Country')), ctx).heldByCaps).toBe(36) // 40 loans in 4 countries
    expect(partnerModeGaps(search({}), ctx).heldByCaps).toBe(0)
  })

  it('a cap that caps nothing reads as no cap', () => {
    for (const caps of CAPS.slice(-4)) expect(resultCaps(search(caps)), JSON.stringify(caps)).toBeNull()
    expect(resultCaps(search({ limit_to: { enabled: true, count: 1, limit_by: 'constructor' } }))).toBeNull()
  })

  it('the panel names a cap exactly when the engine applies one', () => {
    const t = (key: string, params?: Record<string, string | number>) => translate('en', key, params)
    for (const caps of CAPS) {
      const c = search(caps)
      expect(resultCapsText(c, t) != null, JSON.stringify(caps)).toBe(resultCaps(c) != null)
    }
    expect(resultCapsText(search(limitTo(1, 'Country')), t)).toBe('Limit to 1 per Country')
    expect(resultCapsText(search({ ...limitTo(2, 'Sector'), limit_results: 5 }), t)).toBe('Limit to 2 per Sector; Only the first 5 results')
    expect(resultCapsText(search({ limit_results: 1 }), t)).toBe('Only the first result')
  })
})

describe('dropdown option counts under result caps', () => {
  it("each option's count is what choosing it returns, for every dropdown, cap and sort", () => {
    for (const caps of CAPS) {
      for (const sort of SORTS) {
        for (const key of LOAN_FACET_KEYS) {
          const group = PARTNER_KEYS.has(key) ? 'partner' : 'loan'
          // Partner dropdowns apply in MFI Only.
          const base = search({ ...caps, sort }, group === 'partner' ? { direct: 'mfi' } : {})
          const counts = dropdownOptionCounts(base, { group, key }, engine)!
          for (const option of OPTIONS[key]) {
            const chosen = search({ ...base.loan }, { ...base.partner })
            ;(chosen[group] as Record<string, unknown>)[key] = option
            ;(chosen[group] as Record<string, unknown>)[`${key}_all_any_none`] = 'any'
            const label = `${key}=${option} ${JSON.stringify(caps)} ${sort}`
            expect(counts[option] ?? 0, label).toBe(shown(chosen))
          }
        }
      }
    }
  })

  it('leaves its own selection out, except in All mode, where an added option narrows the results', () => {
    for (const caps of CAPS) {
      // Any: the count is that option alone.
      const any = search({ ...caps, sort: 'newest', sector: 'Retail' })
      const anyCounts = dropdownOptionCounts(any, { group: 'loan', key: 'sector' }, engine)!
      expect(anyCounts.Agriculture ?? 0).toBe(shown(search({ ...caps, sort: 'newest', sector: 'Agriculture' })))
      // All: the count is the current selection with that option added.
      const all = search({ ...caps, themes: 'Green', themes_all_any_none: 'all' })
      const allCounts = dropdownOptionCounts(all, { group: 'loan', key: 'themes', canAll: true }, engine, undefined, filterLoans(all, ctx))!
      expect(allCounts.Youth ?? 0, JSON.stringify(caps)).toBe(shown(search({ ...caps, themes: 'Green,Youth', themes_all_any_none: 'all' })))
      // An untouched switch counts as the engine's own default for that key (All for Tags).
      const tags = search({ ...caps, tags: '#Vegan' })
      const tagCounts = dropdownOptionCounts(tags, { group: 'loan', key: 'tags', canAll: true }, engine, undefined, filterLoans(tags, ctx))!
      expect(tagCounts['#Eco-friendly'] ?? 0, JSON.stringify(caps)).toBe(shown(search({ ...caps, tags: '#Vegan,#Eco-friendly' })))
    }
  })

  it('a single-select counts each option by running the search with it chosen', () => {
    const c = search(limitTo(1, 'Country'))
    const counts = dropdownOptionCounts(c, { group: 'partner', key: 'direct' }, engine, ['both', 'mfi', 'direct'])!
    expect(counts).toEqual({
      both: shown(search(limitTo(1, 'Country'), { direct: 'both' })),
      mfi: shown(search(limitTo(1, 'Country'), { direct: 'mfi' })),
      direct: shown(search(limitTo(1, 'Country'), { direct: 'direct' })),
    })
  })

  it('Codex finding 10: Newest, one loan per country: Agriculture counts the one loan choosing it returns', () => {
    const c = search({ sort: 'newest', ...limitTo(1, 'Country') })
    const counts = dropdownOptionCounts(c, { group: 'loan', key: 'sector' }, engine, undefined, filterLoans(c, ctx))!
    for (const sector of SECTORS) {
      const chosen = shown(search({ sort: 'newest', ...limitTo(1, 'Country'), sector }))
      expect(chosen).toBeGreaterThan(0)
      expect(counts[sector], sector).toBe(chosen)
    }
  })
})

describe('range totals under result caps', () => {
  const SPANS: [number | null, number | null][] = [[null, null], [500, null], [null, 1500], [600, 2500], [900, 900], [20000, null], [null, 0]]

  it('a loan range: every total is the list that range returns, and detail says what matches', () => {
    for (const caps of CAPS) {
      for (const sort of SORTS) {
        const count = rangeCounter(search({ ...caps, sort, loan_amount_min: 100, loan_amount_max: 400 }), ctx, 'loan', 'loan_amount')
        for (const [min, max] of SPANS) {
          const loan: Record<string, unknown> = { ...caps, sort }
          if (min != null) loan.loan_amount_min = min
          if (max != null) loan.loan_amount_max = max
          const label = `${JSON.stringify(caps)} ${sort} ${min}..${max}`
          expect(count(min, max), label).toBe(shown(search(loan)))
          expect(count.detail(min, max), label).toEqual({ shown: shown(search(loan)), matching: matchingLoans(search(loan), ctx).length })
        }
      }
    }
  })

  it('a partner range on the loan search, through each loan’s partner, in every mode', () => {
    const RATINGS: [number | null, number | null][] = [[null, null], [3.5, null], [null, 3.5], [2, 3.5], [5, 5], [4.5, 4.5]]
    for (const caps of CAPS) {
      for (const partner of [{ direct: 'mfi' }, { direct: 'mfi', region: 'af' }, { direct: 'both' }, { direct: 'direct' }]) {
        const count = rangeCounter(search({ ...caps }, { ...partner, partner_risk_rating_min: 4 }), ctx, 'partner', 'partner_risk_rating')
        for (const [min, max] of RATINGS) {
          const p: Record<string, unknown> = { ...partner }
          if (min != null) p.partner_risk_rating_min = min
          if (max != null) p.partner_risk_rating_max = max
          const label = `${JSON.stringify(caps)} ${JSON.stringify(partner)} ${min}..${max}`
          expect(count(min, max), label).toBe(shown(search({ ...caps }, p)))
          expect(count.detail(min, max).matching, label).toBe(matchingLoans(search({ ...caps }, p), ctx).length)
        }
      }
    }
  })

  it('Codex finding 10: the counter reports the 3 a range returns, not the 16 that match', () => {
    const c = search({ sort: 'newest', ...limitTo(1, 'Country') })
    const count = rangeCounter(c, ctx, 'loan', 'loan_amount')
    const loan = { sort: 'newest', ...limitTo(1, 'Country'), loan_amount_min: 600 }
    const { shown: total, matching } = count.detail(600, null)
    expect(total).toBe(shown(search(loan)))
    expect(total).toBeLessThan(matching)
  })
})

describe('histogram bars under result caps', () => {
  const borrowers = { min: 1, max: 9, count: 9, discrete: true }
  const rating = { min: 0.5, max: 5, count: 10, discrete: true }

  it('without caps there is no per-bar result count: the bars are the counts', () => {
    expect(rangeDistributions(search({}), ctx, { loan: { borrower_count: borrowers } }).shown).toBeUndefined()
  })

  it('a bar’s count is what choosing that bar returns; its height stays what matches', () => {
    for (const caps of CAPS) {
      for (const partner of [{}, { direct: 'mfi' }, { direct: 'mfi', region: 'af', partner_risk_rating_min: 2 }]) {
        const c = search({ ...caps, sort: 'newest', borrower_count_min: 3 }, partner)
        const d = rangeDistributions(c, ctx, { loan: { borrower_count: borrowers }, partner: { partner_risk_rating: rating } })
        const label = `${JSON.stringify(caps)} ${JSON.stringify(partner)}`
        for (let n = 1; n <= 9; n++) {
          const bar = search({ ...caps, sort: 'newest', borrower_count_min: n, borrower_count_max: n }, partner)
          expect(d.loan.borrower_count[n - 1], `${label} borrowers=${n}`).toBe(matchingLoans(bar, ctx).length)
          expect((d.shown?.loan.borrower_count ?? d.loan.borrower_count)[n - 1], `${label} borrowers=${n}`).toBe(shown(bar))
        }
        // Partner bars count loans through their partner; a rating sits on a half-star stop.
        for (let i = 0; i < 10; i++) {
          const stop = 0.5 + i * 0.5
          const bar = search({ ...caps, sort: 'newest', borrower_count_min: 3 }, { direct: 'mfi', ...partner, partner_risk_rating_min: stop, partner_risk_rating_max: stop })
          const bars = d.shown?.partner.partner_risk_rating ?? d.partner.partner_risk_rating
          // In Both, partner criteria do not apply, so only an MFI search's bars are what choosing returns.
          if ((partner as { direct?: string }).direct === 'mfi') expect(bars[i], `${label} rating=${stop}`).toBe(shown(bar))
        }
      }
    }
  })
})
