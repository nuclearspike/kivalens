import { describe, expect, it } from 'vitest'
import { formatNumber, translate, type Locale } from '../i18n'
import en from '../i18n/locales/en'
import de from '../i18n/locales/de'
import es from '../i18n/locales/es'
import fr from '../i18n/locales/fr'
import it_ from '../i18n/locales/it'
import ja from '../i18n/locales/ja'
import nl from '../i18n/locales/nl'
import ptBR from '../i18n/locales/pt-BR'
import zhHans from '../i18n/locales/zh-Hans'
import { filterLoans } from '../../server/loanFilter.mjs'
import { LENDER_LOANS_FILTER_DEPENDENCY } from './filterReadiness'
import type { Criteria } from '../types'
import { applyMfiOnly, countMfiOnlySwitch, mfiOnlyPrompt, mfiOnlySwitch, nextBalancerExpiry, activatesRefusedBalancer, type MfiOnlySwitch } from './mfiOnlyPrompt'

const CATALOGS: Record<Locale, Record<string, string>> = {
  en, de, es, fr, it: it_, ja, nl, 'pt-BR': ptBR, 'zh-Hans': zhHans,
} as Record<Locale, Record<string, string>>

const prompt = (mode: 'both' | 'direct', counts: MfiOnlySwitch | null, locale: Locale = 'en') =>
  mfiOnlyPrompt(
    mode,
    counts,
    (key, params) => translate(locale, key, params ?? {}, CATALOGS[locale]),
    locale,
    (n) => formatNumber(locale, n),
  )

/** What the lender reads under the explanation: everything after the blank line. */
const counted = (mode: 'both' | 'direct', counts: MfiOnlySwitch | null, locale: Locale = 'en') =>
  prompt(mode, counts, locale).message.split('\n\n')[1]

/** Counts as a search with no result limit gives them; `over` sets what a limit changes. */
const sw = (shown: number, direct: number, mfi: number, partnerFiltered = 0, over: Partial<MfiOnlySwitch> = {}): MfiOnlySwitch => ({
  shown, direct, partnerFiltered, mfi,
  unchanged: direct + partnerFiltered === 0 && shown === mfi,
  leaves: mfi === shown - direct - partnerFiltered,
  ...over,
})

describe('mfiOnlySwitch: what switching to MFI Only removes from the current results', () => {
  const loan = (id: number, partner_id: number | null) => ({ id, partner_id })

  it('counts every Direct loan in the current results as removed', () => {
    const current = [loan(1, 10), loan(2, null), loan(3, 10), loan(4, null), loan(5, undefined as never)]
    expect(mfiOnlySwitch(current, [loan(1, 10), loan(3, 10)])).toEqual({
      shown: 5, direct: 3, partnerFiltered: 0, mfi: 2, unchanged: false, leaves: true,
    })
  })

  it('counts the MFI loans the partner tests reject, separately from the Direct ones', () => {
    const current = [loan(1, 10), loan(2, 20), loan(3, null)]
    expect(mfiOnlySwitch(current, [loan(1, 10)])).toEqual({
      shown: 3, direct: 1, partnerFiltered: 1, mfi: 1, unchanged: false, leaves: true,
    })
  })

  it('does not blame partner filters for an MFI loan a result limit drops: only the tests (passing) decide', () => {
    // Limit results to 2: Both shows MFI loan 1 and Direct loan 2; MFI Only shows 7 and 1.
    // Loan 1 passes every MFI Only test, so nothing but the Direct loan is removed.
    expect(mfiOnlySwitch([loan(1, 10), loan(2, null)], [loan(7, 10), loan(1, 10)], [loan(1, 10), loan(7, 10)])).toEqual({
      shown: 2, direct: 1, partnerFiltered: 0, mfi: 2, unchanged: false, leaves: false,
    })
  })

  it('leaves the rest only when no loan from outside the current results takes a removed one\'s place', () => {
    // Limit results to 3: Direct loan 2 goes, and MFI Only brings in loan 7. 3 − 1 = 2 loans either way.
    const counts = mfiOnlySwitch([loan(1, 10), loan(2, null), loan(3, 10)], [loan(1, 10), loan(7, 10)], [loan(1, 10), loan(3, 10), loan(7, 10)])
    expect(counts).toMatchObject({ shown: 3, direct: 1, partnerFiltered: 0, mfi: 2, leaves: false })
  })

  it('is unchanged only when MFI Only shows the very same loans in the same order', () => {
    expect(mfiOnlySwitch([loan(3, 10), loan(2, 10)], [loan(3, 10), loan(2, 10)]).unchanged).toBe(true)
    expect(mfiOnlySwitch([loan(3, 10), loan(2, 10)], [loan(2, 10), loan(3, 10)]).unchanged).toBe(false)
    expect(mfiOnlySwitch([loan(3, 10)], [loan(2, 10)], [loan(2, 10), loan(3, 10)]).unchanged).toBe(false)
  })
})

describe('countMfiOnlySwitch on the real search engine', () => {
  const mkLoan = (o: Record<string, unknown>) => ({
    status: 'fundraising', funded_amount: 0, loan_amount: 1000,
    location: { country_code: 'KE', country: 'Kenya' }, terms: { repayment_interval: 'Monthly' },
    kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_still_needed: 500,
    kl_percent_funded: 50, kl_name_arr: [], kls_use_or_descr_arr: [], kl_newest_sort: 0,
    posted_date: '2026-06-01', ...o,
  })
  const partners = [
    { id: 10, status: 'active', rating: 5, default_rate: 1, kl_regions: ['af'], kl_sp: [1], countries: [{ iso_code: 'KE' }] },
    { id: 20, status: 'active', rating: 2, default_rate: 9, kl_regions: ['as'], kl_sp: [], countries: [{ iso_code: 'PH' }] },
  ]
  const loans = [
    mkLoan({ id: 1, partner_id: 10 }),
    mkLoan({ id: 2, partner_id: 10 }),
    mkLoan({ id: 3, partner_id: 20 }),
    mkLoan({ id: 4, partner_id: null }),
    mkLoan({ id: 5, partner_id: null }),
  ]
  // The lender's portfolio by partner: 95% with partner 10, 5% with partner 20.
  const partnerSlices = [
    { id: '10', name: 'Ten', value: 19, percent: 95 },
    { id: '20', name: 'Twenty', value: 1, percent: 5 },
  ]
  const source = (opts: { pending?: boolean; ctxLoans?: Record<string, unknown>[] } = {}) => {
    const ctx = {
      loans: opts.ctxLoans ?? loans,
      activePartners: partners,
      atheistListProcessed: false,
      balancerSlices: (sliceBy: string) => (opts.pending ? null : sliceBy === 'partner' ? partnerSlices : []),
    }
    return {
      filter: (c: Partial<Criteria>) => filterLoans(c, ctx) as { id: number; partner_id?: number | null }[],
      balancerSettled: () => !opts.pending,
    }
  }
  const crit = (partner: Record<string, unknown>, loan: Record<string, unknown> = {}, portfolio: Record<string, unknown> = {}): Criteria =>
    ({ loan, partner, portfolio }) as Criteria
  const count = (c: Criteria, opts?: Parameters<typeof source>[0], pending: string[] = [], also?: Criteria['portfolio']) =>
    countMfiOnlySwitch(source(opts), c, pending, also)
  const partnerBalancer = { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: 10, allactive: 'all' }

  it('Both with no partner filter: removes the Direct loans and leaves the rest', () => {
    const counts = count(crit({ direct: 'both' }))
    expect(counts).toEqual({ shown: 5, direct: 2, partnerFiltered: 0, mfi: 3, unchanged: false, leaves: true })
    expect(counted('both', counts)).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. That would leave 3 MFI loans. Would you like to switch to MFI Only?',
    )
  })

  it('Both with a kept partner filter: names the MFI loans that filter removes too', () => {
    const counts = count(crit({ direct: 'both', partner_risk_rating_min: 4 }))
    expect(counts).toEqual({ shown: 5, direct: 2, partnerFiltered: 1, mfi: 2, unchanged: false, leaves: true })
    expect(counted('both', counts)).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. ' +
        'The partner filters already in your search take effect in MFI Only and would also remove 1 MFI loan. ' +
        'That would leave 2 MFI loans. Would you like to switch to MFI Only?',
    )
  })

  it('Both with "Limit results": MFI Only refills the list, so it says what MFI Only shows, not what is left', () => {
    const counts = count(crit({ direct: 'both' }, { sort: 'newest', limit_results: 3 }))
    expect(counts).toEqual({ shown: 3, direct: 2, partnerFiltered: 0, mfi: 3, unchanged: false, leaves: false })
    expect(counted('both', counts)).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. MFI Only would show 3 loans. Would you like to switch to MFI Only?',
    )
  })

  it('a limit that reshuffles tied loans never blames partner filters nor claims nothing changes', () => {
    // One loan per country, sorted by amount still needed, two MFI loans tied on it. The Direct
    // loan comes first in the catalog, so it puts the Philippines group first in Both; without it
    // Kenya comes first. Both shows [2, 3], MFI Only [3, 2], and "Limit results: 1" shows 2 against 3
    // (Codex, 2026-12-05). Loan 2 passes every MFI Only test: no partner filter removed it.
    const tied = [
      mkLoan({ id: 9, partner_id: null, kl_still_needed: 200, location: { country_code: 'PH', country: 'Philippines' } }),
      mkLoan({ id: 3, partner_id: 10, kl_still_needed: 100 }),
      mkLoan({ id: 2, partner_id: 20, kl_still_needed: 100, location: { country_code: 'PH', country: 'Philippines' } }),
    ]
    const perCountry = { sort: 'still_needed', limit_to: { enabled: true, count: 1, limit_by: 'Country' } }
    expect(count(crit({ direct: 'both' }, perCountry), { ctxLoans: tied })).toEqual({
      shown: 2, direct: 0, partnerFiltered: 0, mfi: 2, unchanged: false, leaves: true,
    })
    const counts = count(crit({ direct: 'both' }, { ...perCountry, limit_results: 1 }), { ctxLoans: tied })
    expect(counts).toEqual({ shown: 1, direct: 0, partnerFiltered: 0, mfi: 1, unchanged: false, leaves: false })
    expect(counted('both', counts)).toBe(
      'Your search allows Direct loans, but none are in your current results. MFI Only would show 1 loan. Would you like to switch to MFI Only?',
    )
  })

  it('Direct Only: every loan shown is removed, and MFI Only shows other loans', () => {
    const counts = count(crit({ direct: 'direct' }))
    expect(counts).toEqual({ shown: 2, direct: 2, partnerFiltered: 0, mfi: 3, unchanged: false, leaves: false })
    expect(counted('direct', counts)).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. MFI Only would show 3 MFI loans instead. Would you like to switch to MFI Only?',
    )
  })

  it('counts what a yes also turns on: Balance by Partner from Direct Only previews the balanced search', () => {
    // Balancing hides partner 20 (under 10% of the portfolio): MFI Only would show loans 1 and 2.
    expect(count(crit({ direct: 'direct' }))!.mfi).toBe(3)
    expect(count(crit({ direct: 'direct' }), {}, [], { pb_partner: partnerBalancer })!.mfi).toBe(2)
  })

  it('states no number while a balancer list either search needs is still being read', () => {
    expect(count(crit({ direct: 'direct' }), { pending: true }, [], { pb_partner: partnerBalancer })).toBeNull()
    // Balancing by partner kept in Both applies only once MFI Only is chosen: the MFI Only search waits for it.
    expect(count(crit({ direct: 'both' }, {}, { pb_partner: partnerBalancer }), { pending: true })).toBeNull()
    expect(count(crit({ direct: 'both' }, {}, { pb_sector: { ...partnerBalancer } }), { pending: true })).toBeNull()
    expect(count(crit({ direct: 'both' }), { pending: true })).not.toBeNull()
  })

  it('is not held back by a read of the lender\'s portfolio that neither search uses', () => {
    // The Your Portfolio tab reading country exposure, with every balancer off.
    const reads = ['portfolio-balancer:read:country:all', 'portfolio-balancer:Countries']
    expect(count(crit({ direct: 'both' }), {}, reads)).toMatchObject({ shown: 5, direct: 2, mfi: 3 })
  })

  it('states no number while the lender\'s own loans are still loading for "exclude my loans"', () => {
    const excluding = crit({ direct: 'both' }, {}, { exclude_portfolio_loans: 'true' })
    expect(count(excluding, {}, [LENDER_LOANS_FILTER_DEPENDENCY])).toBeNull()
    expect(count(excluding)).not.toBeNull()
    expect(count(crit({ direct: 'both' }), {}, [LENDER_LOANS_FILTER_DEPENDENCY])).not.toBeNull()
  })
})

describe('mfiOnlyPrompt: the dialog that offers MFI Only', () => {
  it('in Both: says why, how many Direct loans switching removes, what is left, and asks — with the two choices Paul named', () => {
    const p = prompt('both', sw(7225, 1234, 5991))
    expect(p.title).toBe('Partner filters apply to MFI loans only')
    expect(p.message).toBe(
      `${en.mfi_only_filters_body_both}\n\n` +
        'Switching to MFI Only would remove 1,234 Direct loans from your results. That would leave 5,991 MFI loans. ' +
        'Would you like to switch to MFI Only?',
    )
    expect(p.message).toContain('Your current search includes both MFI and Direct loans.')
    expect(p.confirmLabel).toBe('Only Search MFIs')
    expect(p.cancelLabel).toBe('Keep MFI and Direct')
  })

  it('in Direct Only: says the search is Direct loans only, and the other choice keeps that', () => {
    const p = prompt('direct', sw(12, 12, 5991))
    expect(p.message).toContain('Your current search shows Direct loans only.')
    expect(p.message).toContain('Switching to MFI Only would remove 12 Direct loans from your results. MFI Only would show 5,991 MFI loans instead.')
    expect(p.confirmLabel).toBe('Only Search MFIs')
    expect(p.cancelLabel).toBe('Keep Direct Only')
  })

  it('uses the singular for one loan, in each count on its own', () => {
    expect(counted('both', sw(2, 1, 1))).toBe(
      'Switching to MFI Only would remove 1 Direct loan from your results. That would leave 1 MFI loan. Would you like to switch to MFI Only?',
    )
    expect(counted('both', sw(5, 3, 1, 1))).toContain('would also remove 1 MFI loan.')
    expect(counted('direct', sw(1, 1, 1))).toBe(
      'Switching to MFI Only would remove 1 Direct loan from your results. MFI Only would show 1 MFI loan instead. Would you like to switch to MFI Only?',
    )
  })

  it('with no Direct loans in the results and nothing else removed: says MFI Only shows the same loans, and how many', () => {
    expect(counted('both', sw(5991, 0, 5991))).toBe(
      'Your search allows Direct loans, but none are in your current results, so MFI Only would show the same 5,991 loans. Would you like to switch to MFI Only?',
    )
    expect(counted('both', sw(1, 0, 1))).toBe(
      'Your search allows Direct loans, but none are in your current results, so MFI Only would show the same loan. Would you like to switch to MFI Only?',
    )
  })

  it('with no Direct loans but a limit that reorders or refills the list: never claims the same loans', () => {
    expect(counted('both', sw(9, 0, 9, 0, { unchanged: false }))).toBe(
      'Your search allows Direct loans, but none are in your current results. MFI Only would show 9 loans. Would you like to switch to MFI Only?',
    )
  })

  it('with no Direct loans but kept partner filters: says no Direct loans go, and how many MFI loans do', () => {
    expect(counted('both', sw(5991, 0, 5000, 991))).toBe(
      'Your search allows Direct loans, but none are in your current results. ' +
        'The partner filters already in your search take effect in MFI Only and would also remove 991 MFI loans. ' +
        'That would leave 5,000 MFI loans. Would you like to switch to MFI Only?',
    )
  })

  it('with nothing shown at all: never claims the results stay the same', () => {
    expect(counted('both', sw(0, 0, 0))).toBe(
      'Your search allows Direct loans, but none are in your current results. MFI Only would show 0 loans. Would you like to switch to MFI Only?',
    )
    expect(counted('direct', sw(0, 0, 5991))).toBe(
      'Your search allows Direct loans, but none are in your current results. MFI Only would show 5,991 loans. Would you like to switch to MFI Only?',
    )
  })

  it('states no number while the counts cannot be settled, and says it is counting', () => {
    const p = prompt('both', null)
    expect(p.message).toBe(
      `${en.mfi_only_filters_body_both}\n\nCounting what switching to MFI Only would change… Would you like to switch to MFI Only?`,
    )
    expect(p.message).not.toMatch(/\d/)
  })

  it('says the MFI loans come instead when switching removes every loan shown', () => {
    // Both, where partner filters reject every MFI loan shown and the Direct ones go too.
    expect(counted('both', sw(5, 2, 4, 3, { leaves: false }))).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. ' +
        'The partner filters already in your search take effect in MFI Only and would also remove 3 MFI loans. ' +
        'MFI Only would show 4 MFI loans instead. Would you like to switch to MFI Only?',
    )
    // Everything goes and nothing comes: what is left is said, not "instead".
    expect(counted('direct', sw(3, 3, 0))).toContain('That would leave 0 MFI loans.')
  })

  it('formats large numbers the way the language writes them', () => {
    expect(counted('both', sw(2_469_134, 1_234_567, 1_234_567))).toBe(
      'Switching to MFI Only would remove 1,234,567 Direct loans from your results. That would leave 1,234,567 MFI loans. ' +
        'Would you like to switch to MFI Only?',
    )
    expect(counted('both', sw(2_469_134, 1_234_567, 1_234_567), 'de')).toContain('1.234.567 Direktkredite')
  })

  it('follows each language\'s plural rules (French treats 0 and 1 as singular)', () => {
    expect(counted('both', sw(1, 1, 0), 'fr')).toContain('retirerait 1 prêt direct de vos résultats. Il resterait 0 prêt d’IMF.')
    expect(counted('both', sw(5, 3, 2), 'fr')).toContain('retirerait 3 prêts directs de vos résultats. Il resterait 2 prêts d’IMF.')
  })

  it('picks the singular and the plural in languages that mark them on the noun', () => {
    expect(counted('both', sw(2, 1, 1), 'es')).toContain('quitaría 1 préstamo directo de tus resultados. Quedaría 1 préstamo de IMF.')
    expect(counted('both', sw(5, 3, 2), 'es')).toContain('quitaría 3 préstamos directos de tus resultados. Quedarían 2 préstamos de IMF.')
    expect(counted('both', sw(2, 1, 1), 'de')).toContain('würde 1 Direktkredit aus Ihren Ergebnissen entfernen. Es bliebe 1 MFI-Kredit.')
    expect(counted('both', sw(5, 3, 2), 'de')).toContain('würde 3 Direktkredite aus Ihren Ergebnissen entfernen. Es blieben 2 MFI-Kredite.')
    expect(counted('both', sw(2, 1, 1), 'it')).toContain('toglierebbe 1 prestito diretto dai tuoi risultati. Resterebbe 1 prestito di IFM.')
    expect(counted('both', sw(5, 3, 2), 'it')).toContain('toglierebbe 3 prestiti diretti dai tuoi risultati. Resterebbero 2 prestiti di IFM.')
  })

  it('is fully translated in every language and every case: no key name ever reaches the lender', () => {
    const cases: Array<['both' | 'direct', MfiOnlySwitch | null]> = [
      ['both', sw(7225, 1234, 5991)],
      ['both', sw(2, 1, 1)],
      ['both', sw(5, 3, 1, 1)],
      ['both', sw(7, 2, 3, 2)],
      ['both', sw(5991, 0, 5991)],
      ['both', sw(5991, 0, 5000, 991)],
      ['both', sw(3, 2, 3, 0, { leaves: false })],
      ['both', sw(9, 0, 9, 0, { unchanged: false })],
      ['both', sw(1, 0, 1)],
      ['both', sw(0, 0, 0)],
      ['both', null],
      ['direct', sw(12, 12, 5991)],
      ['direct', sw(1, 1, 1)],
      ['direct', sw(0, 0, 5991)],
      ['direct', null],
    ]
    for (const locale of Object.keys(CATALOGS) as Locale[]) {
      for (const [mode, counts] of cases) {
        const p = prompt(mode, counts, locale)
        const where = `${locale} ${mode} ${JSON.stringify(counts)}`
        for (const text of [p.title, p.message, p.confirmLabel, p.cancelLabel]) {
          expect(text, where).not.toMatch(/[a-z]+_[a-z_]+/)
          expect(text, where).not.toMatch(/[{}]/)
          expect(text.length, where).toBeGreaterThan(0)
        }
      }
    }
  })
})

describe('what yes does, and when an open dialog counts again', () => {
  const on = { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: 10, allactive: 'all' }
  const crit = (partner: Record<string, unknown>, portfolio: Record<string, unknown> = {}) =>
    ({ loan: { sector: 'Retail' }, partner, portfolio }) as Criteria

  it('knows when the switch makes a balancer apply whose list Kiva refused', () => {
    const kl = { filter: () => [], balancerRefused: (slice: string, include: string) => slice === 'partner' && include === 'all' }
    // Turned on by yes.
    expect(activatesRefusedBalancer(kl, crit({ direct: 'direct' }), { pb_partner: on })).toBe(true)
    // Kept from an earlier MFI search: it applies only once MFI Only is chosen.
    expect(activatesRefusedBalancer(kl, crit({ direct: 'direct' }, { pb_partner: on }))).toBe(true)
    expect(activatesRefusedBalancer(kl, crit({ direct: 'both' }, { pb_partner: on }))).toBe(true)
    // Another list, or nothing newly applying.
    expect(activatesRefusedBalancer(kl, crit({ direct: 'direct' }), { pb_partner: { ...on, allactive: 'active' } })).toBe(false)
    expect(activatesRefusedBalancer(kl, crit({ direct: 'direct' }))).toBe(false)
    // A refused list that applies already, before and after the switch, is not read again by it.
    const sectorRefused = { filter: () => [], balancerRefused: (slice: string) => slice === 'sector' }
    expect(activatesRefusedBalancer(sectorRefused, crit({ direct: 'both' }, { pb_sector: on }))).toBe(false)
  })

  it('switches to MFI Only and turns on what the question named, keeping the rest of the search', () => {
    expect(applyMfiOnly(crit({ direct: 'direct' }), { pb_partner: on })).toEqual(
      crit({ direct: 'mfi' }, { pb_partner: on }),
    )
  })

  it('leaves a balancer that is already on as it is (set after the dialog opened)', () => {
    const newer = { ...on, percent: 25 }
    expect(applyMfiOnly(crit({ direct: 'mfi' }, { pb_partner: newer }), { pb_partner: on }).portfolio).toEqual({ pb_partner: newer })
  })

  it('counts again at the next list either search counts with going stale; never with none held', () => {
    const expiry: Record<string, number> = { sector: 5000, partner: 3000 }
    const kl = { filter: () => [], balancerExpiresAt: (slice: string) => expiry[slice] ?? null }
    // Partner balancing kept in Both counts only in the MFI Only search, and goes stale first.
    expect(nextBalancerExpiry(kl, crit({ direct: 'both' }, { pb_sector: on, pb_partner: on }), undefined, 0)).toBe(3000)
    expect(nextBalancerExpiry(kl, crit({ direct: 'both' }, { pb_sector: on }), undefined, 0)).toBe(5000)
    expect(nextBalancerExpiry(kl, crit({ direct: 'both' }), undefined, 0)).toBeNull()
    expect(nextBalancerExpiry(kl, crit({ direct: 'direct' }), { pb_partner: on }, 0)).toBe(3000)
    // A list already stale is passed over for the next one to go stale.
    expect(nextBalancerExpiry(kl, crit({ direct: 'both' }, { pb_sector: on, pb_partner: on }), undefined, 4000)).toBe(5000)
    expect(nextBalancerExpiry(kl, crit({ direct: 'both' }, { pb_sector: on, pb_partner: on }), undefined, 6000)).toBeNull()
  })
})
