import { describe, expect, it } from 'vitest'
import { activeCriteria } from './criteriaActive'
import { activeFilterIds, listEntries, listHasValues, listText, partnerIds, socialPerformanceIds } from '../../server/loanFilter.mjs'
import { translate, type Locale } from '../i18n'
import type { Criteria } from '../types'
import en from '../i18n/locales/en'
import es from '../i18n/locales/es'
import fr from '../i18n/locales/fr'
import de from '../i18n/locales/de'
import itCatalog from '../i18n/locales/it'
import nl from '../i18n/locales/nl'
import ptBR from '../i18n/locales/pt-BR'
import ja from '../i18n/locales/ja'
import zhHans from '../i18n/locales/zh-Hans'

// The active-filter summary is what users trust to explain why they see the
// loans they see, so a wrong chip is a lie about their own search. It had no
// tests at all; these cover every branch that builds one.
const crit = (c: Partial<Record<'loan' | 'partner' | 'portfolio', Record<string, unknown>>>): Criteria =>
  ({ loan: {}, partner: {}, portfolio: {}, ...c }) as unknown as Criteria

const byId = (c: Criteria, id: string) => activeCriteria(c).find((a) => a.id === id)

describe('activeCriteria — limit_to (diversification cap)', () => {
  it('reports the USER-SET cap, not a hardcoded 1', () => {
    // Regression: a user capping 32 loans per partner saw "Limit to 1 per Partner".
    const a = byId(crit({ loan: { limit_to: { enabled: true, count: 32, limit_by: 'Partner' } } }), 'loan.limit_to')
    expect(a).toBeDefined()
    expect(a!.label).toBe('limit_count_per_group')
    // The group param is the DISPLAY key for the persisted limit_by value.
    expect(a!.labelParams).toEqual({ count: 32, group: 'partner_2' })
  })

  it('carries the grouping field through', () => {
    const a = byId(crit({ loan: { limit_to: { enabled: true, count: 5, limit_by: 'Country' } } }), 'loan.limit_to')
    expect(a!.labelParams).toEqual({ count: 5, group: 'country_2' })
  })

  it.each([
    ['missing', undefined],
    ['zero', 0],
    ['negative', -3],
    ['not a number', 'abc'],
  ])('falls back to 1 when the count is %s', (_why, count) => {
    const a = byId(crit({ loan: { limit_to: { enabled: true, count, limit_by: 'Sector' } } }), 'loan.limit_to')
    expect(a!.labelParams).toMatchObject({ count: 1 })
  })

  it('defaults the group to Partner when unset', () => {
    const a = byId(crit({ loan: { limit_to: { enabled: true, count: 4 } } }), 'loan.limit_to')
    expect(a!.labelParams).toEqual({ count: 4, group: 'partner_2' })
  })

  it('is not listed when disabled', () => {
    expect(byId(crit({ loan: { limit_to: { enabled: false, count: 9 } } }), 'loan.limit_to')).toBeUndefined()
  })

  it('removal drops the whole limit_to object', () => {
    const c = crit({ loan: { limit_to: { enabled: true, count: 32, limit_by: 'Partner' } } })
    expect(byId(c, 'loan.limit_to')!.without(c).loan.limit_to).toBeUndefined()
  })
})

describe('activeCriteria — include vs exclude must be distinguishable', () => {
  it('marks an excluded multi-select with the none modifier', () => {
    // Regression: "everything but Retail" rendered identically to "only Retail".
    const a = byId(crit({ loan: { sector: 'Retail', sector_all_any_none: 'none' } }), 'loan.sector')
    expect(a!.modifier).toBe('none')
  })

  it('leaves a plain include unmarked', () => {
    expect(byId(crit({ loan: { sector: 'Retail' } }), 'loan.sector')!.modifier).toBeUndefined()
  })

  it('treats the explicit any modifier as a plain include', () => {
    expect(byId(crit({ loan: { sector: 'Retail', sector_all_any_none: 'any' } }), 'loan.sector')!.modifier).toBeUndefined()
  })

  it('marks an all-of multi-select', () => {
    const a = byId(crit({ loan: { tags: '#Parent,#Vegan', tags_all_any_none: 'all' } }), 'loan.tags')
    expect(a!.modifier).toBe('all')
    expect(a!.value).toBe('#Parent, #Vegan')
  })

  it('applies the same rule to partner multi-selects', () => {
    const a = byId(crit({ partner: { religion: 'Secular', religion_all_any_none: 'none' } }), 'partner.religion')
    expect(a!.modifier).toBe('none')
  })

  it('removal clears the value AND its any/all/none modifier', () => {
    const c = crit({ loan: { sector: 'Retail', sector_all_any_none: 'none' } })
    const next = byId(c, 'loan.sector')!.without(c)
    expect(next.loan.sector).toBeUndefined()
    expect(next.loan.sector_all_any_none).toBeUndefined()
  })
})

describe('activeCriteria — ranges', () => {
  it.each([
    ['both bounds', { age_min: 20, age_max: 40 }, '20 – 40'],
    ['min only', { age_min: 20 }, '20 – –'],
    ['max only', { age_max: 40 }, '– – 40'],
  ])('renders %s', (_why, loan, expected) => {
    expect(byId(crit({ loan }), 'loan.age')!.value).toBe(expected)
  })

  it('is not listed when neither bound is set', () => {
    expect(byId(crit({ loan: {} }), 'loan.age')).toBeUndefined()
  })

  it('removal drops both bounds', () => {
    const c = crit({ loan: { age_min: 20, age_max: 40 } })
    const next = byId(c, 'loan.age')!.without(c)
    expect(next.loan.age_min).toBeUndefined()
    expect(next.loan.age_max).toBeUndefined()
  })

  it('ignores a partner range whose bounds are both empty', () => {
    // The key exists but holds no bound — that is not a filter.
    expect(byId(crit({ partner: { partner_risk_rating_min: null, partner_risk_rating_max: null } }), 'partner.partner_risk_rating')).toBeUndefined()
  })

  it('lists a partner range that has a real bound', () => {
    const a = byId(crit({ partner: { partner_risk_rating_min: 4 } }), 'partner.partner_risk_rating')
    expect(a).toBeDefined()
    expect(a!.value).toBe('4 – –')
  })
})

describe('activeCriteria — portfolio', () => {
  it('lists the exclude-my-loans filter only when on', () => {
    expect(byId(crit({ portfolio: { exclude_portfolio_loans: 'true' } }), 'portfolio.exclude')).toBeDefined()
    expect(byId(crit({ portfolio: { exclude_portfolio_loans: 'false' } }), 'portfolio.exclude')).toBeUndefined()
  })

  it('turns exclude-my-loans off rather than deleting it', () => {
    const c = crit({ portfolio: { exclude_portfolio_loans: 'true' } })
    expect(byId(c, 'portfolio.exclude')!.without(c).portfolio.exclude_portfolio_loans).toBe('false')
  })

  it.each(['pb_sector', 'pb_country', 'pb_activity', 'pb_partner', 'pb_region', 'pb_gender'])(
    'lists the %s balancer when enabled',
    (pb) => {
      // MFI Only, so balance-by-partner can apply (outside it, it is kept but inert).
      const c = crit({ partner: { direct: 'mfi' }, portfolio: { [pb]: { enabled: true } } })
      const a = byId(c, `portfolio.${pb}`)
      expect(a).toBeDefined()
      // Disabling must PRESERVE the balancer's other settings.
      const next = a!.without(c)
      expect((next.portfolio as Record<string, { enabled: boolean }>)[pb].enabled).toBe(false)
    },
  )

  it('does not list a disabled balancer', () => {
    expect(byId(crit({ portfolio: { pb_sector: { enabled: false } } }), 'portfolio.pb_sector')).toBeUndefined()
  })
})

describe('activeCriteria — general contract', () => {
  it('returns nothing for an empty search', () => {
    expect(activeCriteria(crit({}))).toEqual([])
  })

  it('never mutates the criteria it was given', () => {
    const c = crit({ loan: { sector: 'Retail', sector_all_any_none: 'none' }, portfolio: { pb_sector: { enabled: true } } })
    const snapshot = JSON.stringify(c)
    for (const a of activeCriteria(c)) a.without(c)
    expect(JSON.stringify(c)).toBe(snapshot)
  })

  it('gives every active filter a unique id', () => {
    const items = activeCriteria(crit({
      loan: { sector: 'Retail', country_code: 'PE', age_min: 20, name: 'maria', limit_to: { enabled: true, count: 3 } },
      partner: { region: 'me', partner_risk_rating_min: 4 },
      portfolio: { exclude_portfolio_loans: 'true', pb_country: { enabled: true } },
    }))
    const ids = items.map((i) => i.id)
    expect(new Set(ids).size).toBe(ids.length)
    // sector, country, age, name, limit_to, MFI Only (an old search that filters on the
    // partner is read as MFI Only), region, risk-rating, exclude, pb_country
    expect(items.length).toBe(10)
  })

  it('removes a legacy region and its mode without a switch to MFI Only', () => {
    const c = crit({ partner: { direct: 'direct', region: 'af', region_all_any_none: 'none' } })
    const region = byId(c, 'loan.region')!
    expect(region.modifier).toBe('none')
    const cleared = region.without(c)
    expect(cleared.loan).not.toHaveProperty('region')
    expect(cleared.loan).not.toHaveProperty('region_all_any_none')
    expect(cleared.partner).toEqual({ direct: 'direct' })
  })

  it('lists free-text filters', () => {
    expect(byId(crit({ loan: { name: 'maria' } }), 'loan.name')!.value).toBe('maria')
    expect(byId(crit({ loan: { use: 'bakery' } }), 'loan.use')!.label).toBe('use_description_2')
    const c = crit({ loan: { use: 'beer alcohol', use_all_any_none: 'any', name: ',;', name_all_any_none: 'none' } })
    const use = byId(c, 'loan.use')!
    expect(use.modifier).toBe('any')
    expect(use.without(c).loan).not.toHaveProperty('use_all_any_none')
    expect(byId(c, 'loan.name')).toBeUndefined()
  })

  it('ignores blank free text', () => {
    expect(byId(crit({ loan: { name: '   ' } }), 'loan.name')).toBeUndefined()
  })
})

describe('activeCriteria — chip labels localize with their params', () => {
  // Each locale's REAL catalog is passed, the way I18nProvider's t() does it:
  // without it translate() only ever sees English, and every non-English case
  // here would pass vacuously through the raw-key + interpolation fallback.
  const catalogs: Record<Locale, Record<string, string>> = {
    en, es, fr, de, it: itCatalog, nl, 'pt-BR': ptBR, ja, 'zh-Hans': zhHans,
  }
  const locales = Object.keys(catalogs) as Locale[]
  const has = (loc: Locale, key: string) => (loc === 'en' ? en : catalogs[loc])[key] !== undefined

  it.each(locales)('renders the real cap (not a literal placeholder) in %s', (loc) => {
    const a = byId(crit({ loan: { limit_to: { enabled: true, count: 32, limit_by: 'Partner' } } }), 'loan.limit_to')!
    expect(has(loc, a.label), `${loc} lacks ${a.label}`).toBe(true)
    expect(has(loc, String(a.labelParams!.group)), `${loc} lacks ${a.labelParams!.group}`).toBe(true)
    const params = Object.fromEntries(
      Object.entries(a.labelParams!).map(([k, v]) => [k, typeof v === 'string' ? translate(loc, v, {}, catalogs[loc]) : v]),
    )
    const text = translate(loc, a.label, params, catalogs[loc])
    expect(text).toContain('32')
    expect(text).not.toContain('{count}')
    expect(text).not.toContain('{group}')
    expect(text).not.toContain('partner_2')
  })

  it.each(locales)('renders the exclude wrapper in %s', (loc) => {
    expect(has(loc, 'not_value')).toBe(true)
    const text = translate(loc, 'not_value', { value: 'Retail' }, catalogs[loc])
    expect(text).toContain('Retail')
    expect(text).not.toContain('{value}')
    expect(text).not.toBe('not_value')
  })

  it.each(locales)('renders the all-of wrapper in %s', (loc) => {
    expect(has(loc, 'all_value')).toBe(true)
    const text = translate(loc, 'all_value', { value: '#Parent' }, catalogs[loc])
    expect(text).toContain('#Parent')
    expect(text).not.toContain('{value}')
    expect(text).not.toBe('all_value')
  })
})

describe('activeCriteria — MFI or Direct', () => {
  it('does not list Both: it is no filter at all', () => {
    expect(byId(crit({ partner: { direct: 'both' } }), 'partner.direct')).toBeUndefined()
    expect(byId(crit({}), 'partner.direct')).toBeUndefined()
  })

  it('lists MFI Only and Direct Only by their English label, which the panel translates', () => {
    expect(byId(crit({ partner: { direct: 'mfi' } }), 'partner.direct')!.value).toBe('MFI Only')
    expect(byId(crit({ partner: { direct: 'direct' } }), 'partner.direct')!.value).toBe('Direct Only')
  })

  it('removes a mode by going back to Both, not by deleting the value', () => {
    // Deleting it from an old-style search that filters on the partner would resolve
    // straight back to MFI Only, and the suggestion would change nothing.
    const c = crit({ partner: { direct: 'mfi', religion: 'Secular' } })
    expect(byId(c, 'partner.direct')!.without(c).partner).toMatchObject({ direct: 'both', religion: 'Secular' })
  })

  it('reads an old search that filters on the partner as MFI Only', () => {
    const c = crit({ partner: { partner_risk_rating_min: 4 } })
    expect(byId(c, 'partner.direct')!.value).toBe('MFI Only')
    expect(byId(c, 'partner.direct')!.without(c).partner.direct).toBe('both')
  })

  it('does not offer to remove partner filters that are kept but not applied', () => {
    const kept = { religion: 'Secular', partner_risk_rating_min: 4 }
    for (const direct of ['both', 'direct']) {
      const c = crit({ partner: { direct, ...kept }, portfolio: { pb_partner: { enabled: true, hideshow: 'hide', values: [10] } } })
      expect(byId(c, 'partner.religion'), direct).toBeUndefined()
      expect(byId(c, 'partner.partner_risk_rating'), direct).toBeUndefined()
      expect(byId(c, 'portfolio.pb_partner'), direct).toBeUndefined()
    }
    const mfi = crit({ partner: { direct: 'mfi', ...kept } })
    expect(byId(mfi, 'partner.religion')).toBeDefined()
    expect(byId(mfi, 'partner.partner_risk_rating')).toBeDefined()
  })
})

describe('the filters in force are the filter module\'s one rule (activeFilterIds)', () => {
  // The assistant names the filters an edit turned off from activeFilterIds; the page lists
  // the removable filters from it. A filter one of them knows and the other does not would
  // let the two disagree on what is in force (Codex round 8, 2026-12-06).
  const crit = (loan: Record<string, unknown>, partner: Record<string, unknown> = {}): Criteria =>
    ({ loan, partner, portfolio: {} }) as unknown as Criteria
  const cases: Criteria[] = [
    crit({ sector: 'Services', country_code: 'JO', country_code_all_any_none: 'none', themes: ['Green'], tags: '' }),
    crit({ sector: 'Services', sector_all_any_none: 'bogus' }),
    crit({ loan_amount_min: 100, age_max: '', repaid_in_min: 'abc', still_needed_max: 0 }),
    crit({ use: '  ', name: 'Ana', repayment_interval: 'monthly', bonus_credit_eligibility: '' }),
    crit({ limit_to: { enabled: true, count: 2, limit_by: 'Sector' }, limit_results: 0 }),
    crit({ limit_to: { enabled: true, count: 1, limit_by: 'Region' }, limit_results: '3' }),
    crit({ limit_to: { enabled: false, limit_by: 'Partner' }, sort: 'newest' }),
    crit({}, { direct: 'mfi', region: 'me', religion: 'Secular', partners: [10], social_performance: ' ', charges_fees_and_interest: 'true', country_code: 'JO', partner_risk_rating_min: 3, average_loan_size_percent_per_capita_income_min: 5 }),
    crit({}, { direct: 'both', region: 'me', partner_risk_rating_min: 3 }),
    crit({}, { direct: 'direct', region: 'me' }),
    crit({}, { region: 'af' }),
    crit({ country_code: '  ', sector: [''], name: '山田', use: '!!!' }),
    crit({ country_code: 'JO, ', name: 'Ana!' }),
    crit({}, { direct: 'mfi', partners: ' , ', social_performance: ' ', country_code: '  ' }),
    crit({}, { direct: 'mfi', partners: 'abc,10', social_performance: '3' }),
  ]
  it.each(cases.map((c, i) => [i, c] as const))('case %i lists exactly the ids the filter module says are in force', (_i, c) => {
    const listed = activeCriteria(c).map((a) => a.id).filter((id) => !id.startsWith('portfolio.'))
    expect([...listed].sort()).toEqual([...activeFilterIds(c)].sort())
  })

  it('reads list entries without converting them, so an odd entry never throws', () => {
    // Codex round 10: listHasValues turned { toString: null } into text, and a legacy feed with
    // a valid country beside it failed with HTTP 500.
    const odd = { toString: null }
    expect(listHasValues([odd, 'JO'])).toBe(true)
    expect(listHasValues([' ', '', null])).toBe(false)
    expect(listHasValues(' , ')).toBe(false)
    expect(partnerIds([odd, '10', 12, ' ', 'abc'])).toEqual([10, 12])
    expect(partnerIds(' , ')).toEqual([])
    expect(partnerIds(0)).toEqual([])
    expect(socialPerformanceIds(' ,3, x')).toEqual([3])
  })

  it('reads a list given as an array as the text it joins to, leaving out an entry it cannot read', () => {
    // Codex round 11: partners [[10], 11] filtered by partner 11 alone, where the filter had read
    // "10,11"; a partner-country array was no filter at all; and an unreadable entry broke the
    // chips and the summary, which read the chips' values.
    const odd = { toString: null }
    expect(partnerIds([[10], 11])).toEqual([10, 11])
    expect(partnerIds(10)).toEqual([10])
    expect(listText([odd, 'JO', null, ['KE', 'UG']])).toBe('JO,,KE,UG')
    expect(listEntries(['JO', ' ', ['KE']])).toEqual(['JO', 'KE'])
    const c = crit({}, { direct: 'mfi', country_code: ['JO'], partners: [odd, 10], region: [odd, 'me'] })
    expect([...activeFilterIds(c)].sort()).toEqual(['loan.region', 'partner.country_code', 'partner.direct', 'partner.partners'])
    const chips = activeCriteria(c)
    expect(chips.find((a) => a.id === 'partner.country_code')?.value).toBe('JO')
    expect(chips.find((a) => a.id === 'partner.partners')?.value).toBe('10')
    expect(chips.find((a) => a.id === 'loan.region')?.value).toBe('me')
  })

  it('leaves out what filters nothing', () => {
    expect(activeFilterIds(cases[3])).toEqual(['loan.repayment_interval', 'loan.name'])
    expect(activeFilterIds(cases[4])).toEqual(['loan.limit_to'])
    expect(activeFilterIds(cases[5])).toEqual(['loan.limit_results'])
    expect(activeFilterIds(cases[8])).toEqual(['loan.region'])
    expect(activeFilterIds(cases[9])).toEqual(['loan.region', 'partner.direct'])
    expect(activeFilterIds(cases[10])).toEqual(['loan.region'])
    expect(activeFilterIds(cases[11])).toEqual([])
    expect(activeFilterIds(cases[12])).toEqual(['loan.country_code', 'loan.name'])
    expect(activeFilterIds(cases[13])).toEqual(['partner.direct'])
    expect(activeFilterIds(cases[14])).toEqual(['partner.direct', 'partner.social_performance', 'partner.partners'])
  })
})
