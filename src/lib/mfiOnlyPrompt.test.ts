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
import { mfiOnlyPrompt, mfiOnlySwitch, type MfiOnlySwitch } from './mfiOnlyPrompt'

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

const sw = (shown: number, direct: number, mfi: number, partnerFiltered = 0): MfiOnlySwitch => ({
  shown, direct, partnerFiltered, mfi,
})

describe('mfiOnlySwitch: what switching to MFI Only removes from the current results', () => {
  const loan = (id: number, partner_id: number | null) => ({ id, partner_id })

  it('counts every Direct loan in the current results as removed', () => {
    const current = [loan(1, 10), loan(2, null), loan(3, 10), loan(4, null), loan(5, undefined as never)]
    expect(mfiOnlySwitch(current, [loan(1, 10), loan(3, 10)])).toEqual({ shown: 5, direct: 3, partnerFiltered: 0, mfi: 2 })
  })

  it('counts the MFI loans that kept partner filters drop, separately from the Direct ones', () => {
    const current = [loan(1, 10), loan(2, 20), loan(3, null)]
    expect(mfiOnlySwitch(current, [loan(1, 10)])).toEqual({ shown: 3, direct: 1, partnerFiltered: 1, mfi: 1 })
  })

  it('judges loan by loan, so loans MFI Only brings in under a result limit are not miscounted as removals', () => {
    // Limit results to 2: Both shows one MFI and one Direct loan; MFI Only fills the Direct loan's place.
    expect(mfiOnlySwitch([loan(1, 10), loan(2, null)], [loan(1, 10), loan(7, 10)])).toEqual({
      shown: 2, direct: 1, partnerFiltered: 0, mfi: 2,
    })
  })
})

describe('mfiOnlySwitch on the real search engine', () => {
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
  const ctx = {
    loans: [
      mkLoan({ id: 1, partner_id: 10 }),
      mkLoan({ id: 2, partner_id: 10 }),
      mkLoan({ id: 3, partner_id: 20 }),
      mkLoan({ id: 4, partner_id: null }),
      mkLoan({ id: 5, partner_id: null }),
    ],
    activePartners: partners,
    atheistListProcessed: false,
  }
  // The handler's two searches: the search as it runs, and the same search in MFI Only.
  const switchFrom = (criteria: { loan?: Record<string, unknown>; partner: Record<string, unknown> }) =>
    mfiOnlySwitch(
      filterLoans(criteria, ctx),
      filterLoans({ ...criteria, partner: { ...criteria.partner, direct: 'mfi' } }, ctx),
    )

  it('Both with no partner filter: removes the Direct loans and leaves the rest', () => {
    const counts = switchFrom({ partner: { direct: 'both' } })
    expect(counts).toEqual({ shown: 5, direct: 2, partnerFiltered: 0, mfi: 3 })
    expect(counted('both', counts)).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. That would leave 3 MFI loans. Would you like to switch to MFI Only?',
    )
  })

  it('Both with a kept partner filter: names the MFI loans that filter removes too', () => {
    const counts = switchFrom({ partner: { direct: 'both', partner_risk_rating_min: 4 } })
    expect(counts).toEqual({ shown: 5, direct: 2, partnerFiltered: 1, mfi: 2 })
    expect(counted('both', counts)).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. ' +
        'The partner filters already in your search take effect in MFI Only and would remove 1 MFI loan. ' +
        'That would leave 2 MFI loans. Would you like to switch to MFI Only?',
    )
  })

  it('Both with "Limit results": MFI Only refills the list, so it says what MFI Only shows, not what is left', () => {
    const counts = switchFrom({ loan: { sort: 'newest', limit_results: 3 }, partner: { direct: 'both' } })
    expect(counts).toEqual({ shown: 3, direct: 2, partnerFiltered: 0, mfi: 3 })
    expect(counted('both', counts)).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. MFI Only would show 3 loans. Would you like to switch to MFI Only?',
    )
  })

  it('Direct Only: every loan shown is removed, and MFI Only shows other loans', () => {
    const counts = switchFrom({ partner: { direct: 'direct' } })
    expect(counts).toEqual({ shown: 2, direct: 2, partnerFiltered: 0, mfi: 3 })
    expect(counted('direct', counts)).toBe(
      'Switching to MFI Only would remove 2 Direct loans from your results. MFI Only would show 3 loans. Would you like to switch to MFI Only?',
    )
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
    expect(p.message).toContain('Switching to MFI Only would remove 12 Direct loans from your results. MFI Only would show 5,991 loans.')
    expect(p.confirmLabel).toBe('Only Search MFIs')
    expect(p.cancelLabel).toBe('Keep Direct Only')
  })

  it('uses the singular for one loan, in each count on its own', () => {
    expect(counted('both', sw(2, 1, 1))).toBe(
      'Switching to MFI Only would remove 1 Direct loan from your results. That would leave 1 MFI loan. Would you like to switch to MFI Only?',
    )
    expect(counted('both', sw(5, 3, 1, 1))).toContain('would remove 1 MFI loan.')
    expect(counted('direct', sw(1, 1, 1))).toBe(
      'Switching to MFI Only would remove 1 Direct loan from your results. MFI Only would show 1 loan. Would you like to switch to MFI Only?',
    )
  })

  it('with no Direct loans in the results and nothing else removed: says switching changes nothing', () => {
    expect(counted('both', sw(5991, 0, 5991))).toBe(
      'Your current results include no Direct loans, so switching to MFI Only would not change them. Would you like to switch to MFI Only?',
    )
  })

  it('with no Direct loans but kept partner filters: says no Direct loans go, and how many MFI loans do', () => {
    expect(counted('both', sw(5991, 0, 5000, 991))).toBe(
      'Your current results include no Direct loans to remove. ' +
        'The partner filters already in your search take effect in MFI Only and would remove 991 MFI loans. ' +
        'That would leave 5,000 MFI loans. Would you like to switch to MFI Only?',
    )
  })

  it('with nothing shown at all: never claims the results stay the same', () => {
    expect(counted('both', sw(0, 0, 0))).toBe(
      'Your current results include no Direct loans to remove. MFI Only would show 0 loans. Would you like to switch to MFI Only?',
    )
    expect(counted('direct', sw(0, 0, 5991))).toBe(
      'Your current results include no Direct loans to remove. MFI Only would show 5,991 loans. Would you like to switch to MFI Only?',
    )
  })

  it('states no number while the loans are still loading', () => {
    const p = prompt('both', null)
    expect(p.message).toBe(`${en.mfi_only_filters_body_both}\n\nWould you like to switch to MFI Only?`)
    expect(p.message).not.toMatch(/\d/)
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

  it('is fully translated in every language and every case: no key name ever reaches the lender', () => {
    const cases: Array<['both' | 'direct', MfiOnlySwitch | null]> = [
      ['both', sw(7225, 1234, 5991)],
      ['both', sw(2, 1, 1)],
      ['both', sw(5, 3, 1, 1)],
      ['both', sw(7, 2, 3, 2)],
      ['both', sw(5991, 0, 5991)],
      ['both', sw(5991, 0, 5000, 991)],
      ['both', sw(3, 2, 3)],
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
