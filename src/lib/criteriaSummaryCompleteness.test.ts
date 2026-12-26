import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BALANCER_SET,
  ENGINE_ONLY_FIELDS,
  FEED_FIELDS,
  FIELD_GROUP,
  INERT_FIELDS,
  LIMIT_BY_VALUES,
  PARTNER_MODES,
  RANGE_FIELDS,
  RANGES_PASSING_UNRATED,
  listModeDefault,
} from '../../server/criteriaFields.mjs'
import { filterLoans, filterPartnerIds } from '../../server/loanFilter.mjs'
import { criteriaFromParams, criteriaToParams } from '../../server/criteriaUrl.mjs'
import { describeCriteria, describeFeed, type CriteriaLine, type DescribeDeps } from './describeCriteria'
import { FIELD_CHOICES } from './criteriaOptions'
import { LOAN_SLIDERS, PARTNER_SLIDERS } from './sliderConfig'
import { freshCriteria } from './freshCriteria'
import { translate, translateData, type Locale } from '../i18n'
import type { Criteria } from '../types'
import en from '../i18n/locales/en'
import de from '../i18n/locales/de'
import es from '../i18n/locales/es'
import fr from '../i18n/locales/fr'
import itCatalog from '../i18n/locales/it'
import ja from '../i18n/locales/ja'
import nl from '../i18n/locales/nl'
import ptBR from '../i18n/locales/pt-BR'
import zhHans from '../i18n/locales/zh-Hans'

/**
 * Every setting a search or a feed can hold is said in words by the summary
 * routine (describeCriteria, describeFeed), which the Saved tab's Criteria Summary
 * and the RSS tab's settings both show. The fields come from the registry
 * (server/criteriaFields.mjs), so a field added there fails here until the summary
 * says it: a line, a translated label, and its value by name, never by code.
 */

// Text the lender types. Every other text field has a fixed vocabulary in
// FIELD_CHOICES, or names a field partner.
const FREE_TEXT = new Set(['loan.name', 'loan.use'])
const PARTNER_NAMES = new Map([['246', 'ADICLA'], ['999', 'Fundación Sample']])

// Each piece of text that went through t() is marked, so a label or value that
// skipped translation (a raw code, a humanized field name) is caught; a key the
// English catalog lacks fails outright.
const OPEN = '⟦'
const CLOSE = '⟧'
const marked: DescribeDeps = {
  t: (key, params) => {
    if (!(key in en)) throw new Error(`no catalog entry for ${key}`)
    return `${OPEN}${translate('en', key, params)}${CLOSE}`
  },
  data: (english) => english,
  partnerName: (id) => PARTNER_NAMES.get(id),
  number: (n) => `#${n}`,
}

type Groups = Record<'loan' | 'partner' | 'portfolio', Record<string, unknown>>
/** Reset, in MFI Only so partner settings apply, plus `set`. */
function search(set: Partial<Groups>, direct = 'mfi'): Criteria {
  const f = freshCriteria()
  return {
    loan: { ...f.loan, ...set.loan },
    partner: { ...f.partner, direct, ...set.partner },
    portfolio: { ...f.portfolio, ...set.portfolio },
  } as Criteria
}
const groupOf = (field: string) => FIELD_GROUP.get(field)! as keyof Groups
const withField = (field: string, value: unknown, direct?: string) => search({ [groupOf(field)]: { [field]: value } }, direct)

/** The lines a search has beyond those of the search it is compared to. */
function added(c: Criteria, base: Criteria = search({}), deps: DescribeDeps = marked): CriteriaLine[] {
  const before = new Set(describeCriteria(base, deps).map((l) => `${l.id}|${l.label}|${l.value}`))
  return describeCriteria(c, deps).filter((l) => !before.has(`${l.id}|${l.label}|${l.value}`))
}

function oneLine(c: Criteria, why: string, base?: Criteria, deps: DescribeDeps = marked): CriteriaLine {
  const lines = added(c, base, deps)
  expect(lines, `${why}: expected one line, got ${JSON.stringify(lines)}`).toHaveLength(1)
  const [line] = lines
  expect(line.label.startsWith(OPEN), `${why}: label "${line.label}" was not translated`).toBe(true)
  return line
}

const isCompanion = (field: string) => field.endsWith('_all_any_none')
const baseOf = (field: string) => field.replace(/_all_any_none$/, '')
const choicesOf = (field: string) => FIELD_CHOICES[`${groupOf(field)}.${field}`]
const label = (key: string) => `${OPEN}${en[key]}${CLOSE}`

/** Two values of a list, the way the panel stores them. */
function twoValues(field: string): string {
  if (FREE_TEXT.has(`loan.${field}`)) return 'Food,Retail'
  if (field === 'partners') return '246,999'
  const choices = choicesOf(field)?.filter((o) => o.value)
  if (!choices || choices.length < 2) throw new Error(`no sample values for ${field}`)
  return `${choices[0].value},${choices[1].value}`
}

describe('the summary says every setting a search can hold', () => {
  const fields = [...FIELD_GROUP.keys()]

  it('reads the registry', () => {
    // A registry that stopped exporting fields would pass every test below vacuously.
    expect(fields.length).toBeGreaterThan(50)
  })

  it.each(fields.filter((f) => !isCompanion(f) && !RANGE_FIELDS.has(f) && !BALANCER_SET.has(f) && !INERT_FIELDS.includes(f)))(
    '%s: says every value by its name',
    (field) => {
      const id = `${groupOf(field)}.${field}`
      if (field === 'limit_to') {
        for (const by of LIMIT_BY_VALUES) {
          const line = oneLine(withField(field, { enabled: true, count: 3, limit_by: by }), `limit_to ${by}`)
          expect(line.label).toContain('Limit to 3 per')
          expect(line.label).toContain(label({ Partner: 'partner_2', Country: 'country_2', Sector: 'sector_2', Activity: 'activity_2' }[by]!))
        }
        expect(added(withField(field, { enabled: false, count: 3, limit_by: 'Partner' }))).toEqual([])
        return
      }
      if (field === 'direct') {
        for (const mode of PARTNER_MODES) {
          const lines = added(withField(field, mode, mode), search({}, 'both'))
          if (mode === 'both') expect(lines, 'Both is no filter').toEqual([])
          else {
            expect(lines).toHaveLength(1)
            expect(lines[0].value).toContain(en[mode === 'mfi' ? 'mfi_only' : 'direct_only'])
          }
        }
        return
      }
      if (field === 'exclude_portfolio_loans') {
        // Reset leaves the lender's own loans out; letting them in is what is said.
        expect(oneLine(withField(field, 'false'), 'include my loans').value).toBe(label('no_include_loans_ive_made'))
        expect(added(withField(field, 'true'))).toEqual([])
        // A feed starts with no portfolio, so there leaving them out is said too.
        const feedLines = describeCriteria(withField(field, 'true'), marked, { sayExcludeOwnLoans: true })
        expect(feedLines.map((l) => l.label)).toContain(label('exclude_loans_i_funded'))
        return
      }
      if (FREE_TEXT.has(id)) {
        expect(oneLine(withField(field, 'maria'), id).value).toBe('maria')
        // Translate the mode, but leave the lender’s words intact.
        expect(oneLine(withField(field, 'on'), id).value).toBe('on')
        expect(oneLine(withField(field, 'Food, Retail'), id, undefined, { ...marked, data: () => 'translated' }).value).toBe('⟦all of Food, Retail⟧')
        return
      }
      if (field === 'partners') {
        expect(oneLine(withField(field, '246'), id).value).toBe('ADICLA')
        // A partner Kiva no longer lists is named by its number rather than dropped.
        expect(oneLine(withField(field, '12345'), id).value).toBe('#12345')
        return
      }
      const choices = choicesOf(field)
      expect(choices, `${id} has no vocabulary: give it one in FIELD_CHOICES, or list it as free text here`).toBeDefined()
      for (const option of choices!) {
        if (!option.value) {
          // "Show all" / the default sort: nothing set, nothing said.
          expect(added(withField(field, option.value)), `${id} = ""`).toEqual([])
          continue
        }
        const line = oneLine(withField(field, option.value), `${id} = ${option.value}`)
        expect(line.value, `${id} = ${option.value}`).toContain(label(option.label))
      }
    },
  )

  it.each(fields.filter(isCompanion))('%s: says whether the list excludes, needs all, or needs any', (field) => {
    const base = baseOf(field)
    const values = twoValues(base)
    const valueOf = (mode?: string) =>
      oneLine(search({ [groupOf(base)]: { [base]: values, ...(mode ? { [field]: mode } : {}) } }), `${field} = ${mode}`).value!
    if (FREE_TEXT.has(`loan.${base}`)) expect(valueOf('any')).toBe('⟦any of Food, Retail⟧')
    expect(valueOf('none')).toMatch(/^⟦not /)
    expect(valueOf('any')).not.toMatch(/^⟦(not|all of) /)
    expect(valueOf('all')).toMatch(/^⟦all of /)
    // Unset, a list combines as the filter reads it.
    if (listModeDefault(base) === 'all') expect(valueOf()).toMatch(/^⟦all of /)
    else expect(valueOf()).not.toMatch(/^⟦(not|all of) /)
    // Of one value, all and any are the same filter, so it is not said.
    const one = values.split(',')[0]
    expect(oneLine(search({ [groupOf(base)]: { [base]: one, [field]: 'all' } }), `${field} one value`).value).not.toMatch(/^⟦all of /)
  })

  it.each([...RANGE_FIELDS].filter((f) => !INERT_FIELDS.includes(f)))('%s: says the end or ends it holds, under its slider name', (field) => {
    const range = (bounds: Record<string, number>) =>
      oneLine(search({ [groupOf(field)]: Object.fromEntries(Object.entries(bounds).map(([end, v]) => [`${field}_${end}`, v])) }), field)
    // A partner range that lets in partners without a value of their own says so.
    const unrated = groupOf(field) === 'partner' ? RANGES_PASSING_UNRATED[field] : undefined
    const said = (text: string, hasMin: boolean) =>
      unrated === 'always' || (unrated === 'without_min' && !hasMin)
        ? `${OPEN}${en[unrated === 'always' ? 'range_or_not_scored' : 'range_or_not_rated'].replace('{range}', text)}${CLOSE}`
        : text
    expect(range({ min: 2 }).value).toBe(said(`${OPEN}at least #2${CLOSE}`, true))
    expect(range({ max: 40 }).value).toBe(said(`${OPEN}up to #40${CLOSE}`, false))
    expect(range({ min: 2, max: 40 }).value).toBe(said(`${OPEN}#2 – #40${CLOSE}`, true))
    expect(range({ min: 3, max: 3 }).value).toBe(said('#3', true))
    // Zero is a bound, not an open end.
    expect(range({ min: 0 }).value).toBe(said(`${OPEN}at least #0${CLOSE}`, true))
    expect(range({ max: 0 }).value).toBe(said(`${OPEN}up to #0${CLOSE}`, false))
    // Bounds left empty are no filter.
    expect(added(search({ [groupOf(field)]: { [`${field}_min`]: null, [`${field}_max`]: '' } }))).toEqual([])
    // Partner ranges read as the panel's sliders do; loan ranges keep their short summary names.
    if (groupOf(field) === 'partner') expect(range({ min: 2 }).label).toBe(label(PARTNER_SLIDERS[field].label))
    else expect(LOAN_SLIDERS[field], `${field} has no slider`).toBeDefined()
  })

  it.each([...BALANCER_SET])('%s: says what the balancer does', (field) => {
    const line = oneLine(withField(field, { enabled: true, hideshow: 'show', ltgt: 'lt', percent: 5, allactive: 'active' }), field)
    expect(line.value!.startsWith(OPEN)).toBe(true)
    expect(line.value!.replace(/[⟦⟧]/g, '')).toBe('only those already in my active portfolio, at less than 5% of it')
    expect(added(withField(field, { enabled: false, hideshow: 'show' }))).toEqual([])
  })

  it.each(INERT_FIELDS)('%s: the filter ignores it, so it is not listed as a filter', (field) => {
    expect(added(search({ [groupOf(field)]: { [`${field}_min`]: 2, [`${field}_max`]: 9 } }))).toEqual([])
  })

  it('keeps partner settings out where they apply to nothing', () => {
    for (const direct of ['both', 'direct']) {
      const c = search({ partner: { religion: 'Secular', profit_min: 2 }, portfolio: { pb_partner: { enabled: true } } }, direct)
      expect(describeCriteria(c, marked).filter((l) => l.id !== 'partner.direct')).toEqual([])
    }
  })
})

describe("a feed's own settings", () => {
  it.each(FEED_FIELDS)('%s: is said', (field) => {
    const lines = describeFeed({ name: 'Kenya farmers', link_to: 'kivalens', lender_id: 'examplelender' }, marked)
    const line = lines.find((l) => l.id === `feed.${field}`)
    expect(line, `feed.${field}`).toBeDefined()
    expect(line!.label.startsWith(OPEN)).toBe(true)
  })

  it('names the feed as a reader will show it, and says where its links go', () => {
    const text = (feed: Parameters<typeof describeFeed>[0]) => describeFeed(feed, marked).map((l) => `${l.label}: ${l.value}`)
    expect(text({ name: '  ', link_to: 'kiva' })).toEqual([`${label('feed_name')}: KivaLens Feed`, `${label('links_rss_go')}: Kiva`])
    expect(text({ name: 'Kenya farmers', link_to: 'kivalens', lender_id: 'examplelender' })).toEqual([
      `${label('feed_name')}: Kenya farmers`,
      `${label('links_rss_go')}: KivaLens`,
      `${label('lender_id')}: examplelender`,
    ])
  })
})

// Every setting at once, in MFI Only.
const everything = search({
  loan: {
    region: 'na,af', region_all_any_none: 'none',
    sort: 'newest', name: 'maria', use: 'Food', country_code: 'KE,UG', sector: 'Food', activity: 'Bakery',
    themes: 'Youth,Green', tags: 'user_favorite,#Parent', repayment_interval: 'Monthly',
    currency_exchange_loss_liability: 'shared', bonus_credit_eligibility: 'false',
    limit_to: { enabled: true, count: 2, limit_by: 'Activity' },
    ...Object.fromEntries([...RANGE_FIELDS].filter((f) => groupOf(f) === 'loan').map((f) => [`${f}_min`, 1.5])),
  },
  partner: {
    partners: '246', social_performance: '1,3',
    charges_fees_and_interest: 'true', religion: 'Secular',
    ...Object.fromEntries([...RANGE_FIELDS].filter((f) => groupOf(f) === 'partner').map((f) => [`${f}_max`, 1000])),
  },
  portfolio: { exclude_portfolio_loans: 'false', ...Object.fromEntries([...BALANCER_SET].map((f) => [f, { enabled: true }])) },
})

describe('the summary says what the filter does', () => {
  const loan = (id: number, o: Record<string, unknown> = {}) => ({
    id, status: 'fundraising', funded_amount: 0, loan_amount: 100, partner_id: 1, sector: 'Food',
    location: { country_code: 'KE', country: 'Kenya' }, terms: {}, kls_tags: [], themes: [], ...o,
  })
  const found = (c: object, loans: object[]) => filterLoans(c, { loans, activePartners: [] }).map((l: { id: number }) => l.id)

  it('a tag list with no mode needs every tag, and says so', () => {
    // The lists that need every value by default read that way, as the filter applies them (listModeDefault).
    const c = { loan: { tags: '#Parent,#Vegan' }, partner: { direct: 'both' }, portfolio: {} }
    expect(found(c, [loan(1, { kls_tags: ['#Parent'] }), loan(2, { kls_tags: ['#Parent', '#Vegan'] })])).toEqual([2])
    expect(describeCriteria(c as Criteria, marked)[0].value).toMatch(/^⟦all of /)
  })

  it('all of one field partner is that partner, as the summary says it', () => {
    const loans = [loan(1, { partner_id: 246 }), loan(2, { partner_id: 999 })]
    const partners = [{ id: 246, status: 'active' }, { id: 999, status: 'active' }]
    const ids = (p: Record<string, unknown>) =>
      filterLoans({ loan: {}, partner: { direct: 'mfi', ...p }, portfolio: {} }, { loans, activePartners: partners }).map((l: { id: number }) => l.id)
    expect(ids({ partners: '246', partners_all_any_none: 'all' })).toEqual(ids({ partners: '246' }))
    expect(ids({ partners: '246' })).toEqual([1])
    // Two partners at once is a loan nobody can have, and "all of" says as much.
    expect(ids({ partners: '246,999', partners_all_any_none: 'all' })).toEqual([])
    // A one-value field is matched whole, never as part of its text.
    expect(found({ loan: { sector: 'Foo', sector_all_any_none: 'all' }, partner: {}, portfolio: {} }, [loan(1)])).toEqual([])
  })

  it('a limit per group keeps the number the summary says', () => {
    const loans = [1, 2, 3, 4, 5].map((id) => loan(id))
    for (const count of [3, 2.5, 1, 0, -1, 'abc', undefined]) {
      const c = search({ loan: { limit_to: { enabled: true, count, limit_by: 'Sector' } } }, 'both')
      const line = describeCriteria(c, marked).find((l) => l.id === 'loan.limit_to')!
      const said = Number(line.label.match(/Limit to (\d+) per/)![1])
      expect(filterLoans(c, { loans, activePartners: [] }), `count ${String(count)}`).toHaveLength(said)
    }
    // Unset, the group is Partner, as the panel shows it.
    const unset = search({ loan: { limit_to: { enabled: true, count: 1 } } }, 'both')
    expect(describeCriteria(unset, marked).find((l) => l.id === 'loan.limit_to')!.label).toContain(label('partner_2'))
    expect(filterLoans(unset, { loans: [loan(1), loan(2, { partner_id: 2 }), loan(3)], activePartners: [] })).toHaveLength(2)
    // A group the filter does not know limits nothing, so nothing is said.
    const unknown = search({ loan: { limit_to: { enabled: true, count: 1, limit_by: 'Region' } } }, 'both')
    expect(describeCriteria(unknown, marked).some((l) => l.id === 'loan.limit_to')).toBe(false)
    expect(filterLoans(unknown, { loans, activePartners: [] })).toHaveLength(5)
  })

  it('a result cap keeps the number the summary says, and an odd one keeps everything', () => {
    const loans = [1, 2, 3, 4].map((id) => loan(id))
    for (const cap of [-1, 0, 0.5, 'abc', 2.7, 3]) {
      const c = search({ loan: { limit_results: cap } }, 'both')
      const line = describeCriteria(c, marked).find((l) => l.id === 'loan.limit_results')
      const kept = filterLoans(c, { loans, activePartners: [] }).length
      if (!line) expect(kept, `cap ${String(cap)}`).toBe(4)
      else expect(kept, `cap ${String(cap)}`).toBe(Number(line.label.match(/first (\d+) results/)![1]))
    }
  })

  it('a partner range lets in partners without a value exactly when the summary says so', () => {
    const partners = [
      { id: 1, status: 'active', rating: 'Not Rated', countries: [], kl_regions: [], kl_sp: [] },
      { id: 2, status: 'active', rating: 4, countries: [], kl_regions: [], kl_sp: [], atheistScore: { secularRating: 3, socialRating: 3 } },
    ]
    for (const [field, value] of [['partner_risk_rating', 4], ['secular_rating', 3], ['social_rating', 3]] as const) {
      for (const bounds of [{ min: value }, { max: value }, { min: value, max: value }]) {
        const partner = Object.fromEntries(Object.entries(bounds).map(([end, v]) => [`${field}_${end}`, v]))
        const c = search({ partner })
        const unratedPasses = filterPartnerIds(c, { loans: [], activePartners: partners, atheistListProcessed: true }).includes(1)
        const line = describeCriteria(c, marked).find((l) => l.id === `partner.${field}`)!
        expect(/, or not /.test(line.value!), `${field} ${JSON.stringify(bounds)}: ${line.value}`).toBe(unratedPasses)
      }
    }
    // A bound left blank is no bound in the filter, as the summary (which lists nothing) reads it.
    for (const blank of [{ secular_rating_max: '' }, { partner_risk_rating_min: '' }]) {
      const c = search({ partner: blank })
      expect(describeCriteria(c, marked).filter((l) => l.id !== 'partner.direct'), JSON.stringify(blank)).toEqual([])
      expect(filterPartnerIds(c, { loans: [], activePartners: partners, atheistListProcessed: true }).sort(), JSON.stringify(blank)).toEqual([1, 2])
    }
    // A blank minimum is no minimum for the unrated rule too, as the summary says it.
    const blankMin = search({ partner: { partner_risk_rating_min: '', partner_risk_rating_max: 4 } })
    expect(filterPartnerIds(blankMin, { loans: [], activePartners: partners, atheistListProcessed: true })).toContain(1)
    expect(describeCriteria(blankMin, marked).find((l) => l.id === 'partner.partner_risk_rating')!.value).toMatch(/, or not rated/)
    // "Not in the A+ Team's research" is exactly who passes: a partner the sheet lists with
    // that score left blank does not.
    const listedBlank = { id: 3, status: 'active', rating: 4, countries: [], kl_regions: [], kl_sp: [], atheistScore: { socialRating: 3 } }
    const c = search({ partner: { secular_rating_min: 3 } })
    expect(filterPartnerIds(c, { loans: [], activePartners: [...partners, listedBlank], atheistListProcessed: true })).not.toContain(3)
  })

  it('says an A+ score applies nothing until the A+ Team\'s data is merged', () => {
    for (const field of ['secular_rating', 'social_rating']) {
      const c = search({ partner: { [`${field}_min`]: 3 } })
      // Without the data, the filter adds no test for the score: every partner passes.
      const partners = [{ id: 1, status: 'active', countries: [], kl_regions: [], kl_sp: [], atheistScore: { secularRating: 1, socialRating: 1 } }]
      expect(filterPartnerIds(c, { loans: [], activePartners: partners, atheistListProcessed: false })).toEqual([1])
      const line = (loaded: boolean) => describeCriteria(c, { ...marked, aplusApplied: () => loaded }).find((l) => l.id === `partner.${field}`)!.value
      expect(line(false)).toBe(`${OPEN}${en.range_until_aplus_loads.replace('{range}', `${OPEN}at least #3${CLOSE}`)}${CLOSE}`)
      expect(line(true)).toBe(`${OPEN}${en.range_or_not_scored.replace('{range}', `${OPEN}at least #3${CLOSE}`)}${CLOSE}`)
    }
  })

  it('a list with a mode the filter does not know filters nothing, and is neither said nor written', () => {
    for (const field of [...FIELD_GROUP.keys()].filter(isCompanion).map(baseOf)) {
      const c = search({ [groupOf(field)]: { [field]: twoValues(field), [`${field}_all_any_none`]: 'some' } })
      if (FREE_TEXT.has(`loan.${field}`)) {
        // An unknown text mode uses All. A shared link keeps the words and omits the mode.
        expect(oneLine(c, field).value).toBe('⟦all of Food, Retail⟧')
        expect(criteriaToParams(c).get(field)).toBe('Food,Retail')
        expect(criteriaToParams(c).has(`${field}_all_any_none`)).toBe(false)
        continue
      }
      expect(added(c), field).toEqual([])
      expect(criteriaToParams(c).has(field), field).toBe(false)
    }
    const loans = [loan(1, { sector: 'Food' }), loan(2, { sector: 'Retail' })]
    expect(found({ loan: { sector: 'Food', sector_all_any_none: 'some' }, partner: {}, portfolio: {} }, loans)).toEqual([1, 2])
  })

  it('an imported list is said, and written, exactly where the filter applies it', () => {
    // Imported JSON can hold any value. Each case: is the religion or partner list said,
    // does the filter apply it, and does the feed address carry it?
    const partners = [
      { id: 1, status: 'active', countries: [], kl_regions: ['af'], kl_sp: [1], normalizedReligions: ['Secular'] },
      { id: 2, status: 'active', countries: [], kl_regions: ['as'], kl_sp: [], normalizedReligions: ['Christian'] },
    ]
    const cases: Array<[string, Record<string, unknown>]> = [
      ['religion, mode false', { religion: 'Secular', religion_all_any_none: false }],
      ['religion, mode 0', { religion: 'Secular', religion_all_any_none: 0 }],
      ['religion, mode as a list', { religion: 'Secular', religion_all_any_none: ['any'] }],
      ['religion as a number', { religion: 1 }],
      ['religion as a list', { religion: ['Secular'] }],
      ['region, mode some', { region: 'af', region_all_any_none: 'some' }],
      ['social performance as a list', { social_performance: ['1'] }],
      ['partners as a list', { partners: ['1'] }],
      ['fees, with a stray mode', { charges_fees_and_interest: 'true', charges_fees_and_interest_all_any_none: 'some' }],
    ]
    for (const [why, partner] of cases) {
      const c = search({ partner })
      const applied = filterPartnerIds(c, { loans: [], activePartners: [...partners, { id: 3, status: 'active', countries: [], kl_regions: [], kl_sp: [], charges_fees_and_interest: false }], atheistListProcessed: true }).length < 3
      const said = added(c, search({})).length > 0
      expect(said, why).toBe(applied)
      // The address carries it exactly when it applies (the fees rule always travels).
      const back = criteriaFromParams(criteriaToParams(c)) ?? { loan: {}, partner: {}, portfolio: {} }
      const appliedBack = filterPartnerIds(back, { loans: [], activePartners: [...partners, { id: 3, status: 'active', countries: [], kl_regions: [], kl_sp: [], charges_fees_and_interest: false }], atheistListProcessed: true }).length < 3
      expect(appliedBack, `${why}, read back`).toBe(applied)
    }
  })

  it('says a sort the menu does not offer but the filter applies', () => {
    expect(oneLine(withField('sort', 'none'), 'sort none').value).toBe(label('sort_unsorted'))
    // Any other value sorts by the default, which is never said.
    expect(added(withField('sort', 'popular'))).toEqual([])
  })
})

describe('what the filter reads that a search address does not carry', () => {
  const PARTNERS_PAGE_ONLY = new Set(['status', 'region']) // read only with the Partners page's partner pool

  it('every field the filter reads is in the registry or listed as filter-only', () => {
    const source = readFileSync(join(__dirname, '../../server/loanFilter.mjs'), 'utf8')
    const known = (group: string, field: string) =>
      FIELD_GROUP.get(field) === group || ENGINE_ONLY_FIELDS.includes(`${group}.${field}`) || INERT_FIELDS.includes(field)
    const partnerTester = source.slice(source.indexOf('function buildPartnerTester'), source.indexOf('\n}\n', source.indexOf('function buildPartnerTester')))
    const loanTester = source.slice(source.indexOf('function buildLoanTester'), source.indexOf('\n}\n', source.indexOf('function buildLoanTester')))
    const reads: Array<[string, string]> = [
      ...[...partnerTester.matchAll(/add(?:Range|AnyAllNone)Testers?\(\s*'(\w+)'/g)].map((m) => ['partner', m[1]] as [string, string]),
      ...[...partnerTester.matchAll(/\bpartner\.(\w+)/g)].map((m) => ['partner', m[1]] as [string, string]),
      ...[...loanTester.matchAll(/add(?:Range|AnyAllNone)Testers?\(\s*'(\w+)'/g)].map((m) => ['loan', m[1]] as [string, string]),
      ...[...source.matchAll(/criteria\.(loan|partner|portfolio)\.(\w+)/g)].map((m) => [m[1], m[2]] as [string, string]),
    ]
    expect(reads.length).toBeGreaterThan(30)
    const unknown = reads.filter(([group, field]) => !known(group, field) && !(group === 'partner' && PARTNERS_PAGE_ONLY.has(field)))
    expect(unknown, 'add each to criteriaFields.mjs (and the summary), or to ENGINE_ONLY_FIELDS').toEqual([])
  })

  it('says the partner countries and the result cap an imported search carries', () => {
    const countries = added(search({ partner: { country_code: 'KE,UG', country_code_all_any_none: 'none' } }))
    expect(countries.map((l) => [l.id, l.value])).toEqual([['partner.country_code', `${OPEN}not ${label('kenya')}, ${label('uganda')}${CLOSE}`]])
    expect(oneLine(search({ loan: { limit_results: 20 } }), 'limit_results').label).toBe(`${OPEN}Only the first 20 results${CLOSE}`)
    expect(oneLine(search({ loan: { limit_results: 1 } }), 'limit_results').label).toBe(label('first_count_results_one'))
  })

  it('a feed address carries every other setting the summary says', () => {
    const variants = [
      everything,
      search({ loan: { sector: 'Food,Retail', sector_all_any_none: 'none', tags: '#Parent', tags_all_any_none: 'any', sort: 'none' } }),
      search({ partner: { partners: '246,999', partners_all_any_none: 'all', social_performance: '1', social_performance_all_any_none: 'any' } }),
      search({ loan: { limit_to: { enabled: true, count: 0 } }, portfolio: { pb_country: { enabled: true, hideshow: 'show' } } }),
      search({ partner: { region: 'af' } }, 'both'),
      search({}, 'direct'),
    ]
    for (const c of variants) {
      const back = (criteriaFromParams(criteriaToParams(c)) ?? { loan: {}, partner: {}, portfolio: {} }) as Criteria
      expect(describeCriteria(back, marked)).toEqual(describeCriteria(c, marked))
    }
    // The fields only the filter reads are the ones an address leaves out.
    const imported = search({ partner: { country_code: 'KE' }, loan: { limit_results: 5 } })
    const back = criteriaFromParams(criteriaToParams(imported)) as Criteria
    expect(describeCriteria(back, marked).map((l) => l.id)).toEqual(['partner.direct'])
  })
})

describe('the summary in every language', () => {
  const catalogs: Record<Locale, Record<string, string>> = {
    en, de, es, fr, it: itCatalog, ja, nl, 'pt-BR': ptBR, 'zh-Hans': zhHans,
  }
  const keysWithUnderscores = new Set(Object.keys(en).filter((k) => k.includes('_')))

  it.each(Object.keys(catalogs) as Locale[])('%s: no key, code or placeholder shows through', (locale) => {
    const deps: DescribeDeps = {
      t: (key, params) => translate(locale, key, params, catalogs[locale]),
      // Kiva's vocabulary in the lender's language, as the page translates it.
      data: (s) => translateData(locale, s, catalogs[locale]),
      partnerName: (id) => PARTNER_NAMES.get(id),
    }
    const lines = [
      ...describeCriteria(everything, deps),
      ...describeFeed({ name: '', link_to: 'kivalens', lender_id: 'examplelender' }, deps),
    ]
    expect(lines.length).toBeGreaterThan(40)
    for (const l of lines) {
      const text = `${l.label} ${l.value ?? ''}`
      expect(text, `${locale} ${l.id}`).not.toMatch(/[{}]/)
      const leaked = text.split(/[^\w]+/).filter((w) => keysWithUnderscores.has(w))
      expect(leaked, `${locale} ${l.id}: ${text}`).toEqual([])
    }
    // The words the lender typed are searched as typed, so they are shown as typed.
    expect(lines.find((l) => l.id === 'loan.use')!.value).toBe('Food')
    if (locale !== 'en') expect(lines.find((l) => l.id === 'loan.sector')!.value).not.toBe('Food')
  })
})
