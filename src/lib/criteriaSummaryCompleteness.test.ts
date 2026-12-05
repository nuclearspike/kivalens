import { describe, expect, it } from 'vitest'
import {
  BALANCER_SET,
  FEED_FIELDS,
  FIELD_GROUP,
  INERT_FIELDS,
  LIMIT_BY_VALUES,
  PARTNER_MODES,
  RANGE_FIELDS,
  listModeDefault,
} from '../../server/criteriaFields.mjs'
import { filterLoans } from '../../server/loanFilter.mjs'
import { describeCriteria, describeFeed, type CriteriaLine, type DescribeDeps } from './describeCriteria'
import { FIELD_CHOICES } from './criteriaOptions'
import { LOAN_SLIDERS, PARTNER_SLIDERS } from './sliderConfig'
import { freshCriteria } from './freshCriteria'
import { translate, type Locale } from '../i18n'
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

function oneLine(c: Criteria, why: string, base?: Criteria): CriteriaLine {
  const lines = added(c, base)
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
    expect(valueOf('none')).toMatch(/^⟦not /)
    expect(valueOf('any')).not.toMatch(/^⟦(not|all of) /)
    if (base !== 'partners') expect(valueOf('all')).toMatch(/^⟦all of /)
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
    expect(range({ min: 2 }).value).toBe(`${OPEN}at least #2${CLOSE}`)
    expect(range({ max: 40 }).value).toBe(`${OPEN}up to #40${CLOSE}`)
    expect(range({ min: 2, max: 40 }).value).toBe(`${OPEN}#2 – #40${CLOSE}`)
    expect(range({ min: 3, max: 3 }).value).toBe('#3')
    // Zero is a bound, not an open end.
    expect(range({ min: 0 }).value).toBe(`${OPEN}at least #0${CLOSE}`)
    expect(range({ max: 0 }).value).toBe(`${OPEN}up to #0${CLOSE}`)
    // Bounds left empty are no filter.
    expect(added(search({ [groupOf(field)]: { [`${field}_min`]: null, [`${field}_max`]: '' } }))).toEqual([])
    // Partner ranges read as the panel's sliders do; loan ranges keep their short summary names.
    if (groupOf(field) === 'partner') expect(range({ min: 2 }).label).toBe(label(PARTNER_SLIDERS[field].label))
    else expect(LOAN_SLIDERS[field], `${field} has no slider`).toBeDefined()
  })

  it.each([...BALANCER_SET])('%s: says what the balancer does', (field) => {
    const line = oneLine(withField(field, { enabled: true, hideshow: 'show', ltgt: 'lt', percent: 5, allactive: 'active' }), field)
    expect(line.value!.startsWith(OPEN)).toBe(true)
    expect(line.value!.replace(/[⟦⟧]/g, '')).toBe('only those with less than 5% of my active portfolio')
    expect(added(withField(field, { enabled: false, hideshow: 'show' }))).toEqual([])
  })

  it.each(INERT_FIELDS)('%s: the filter ignores it, so it is not listed as a filter', (field) => {
    expect(added(search({ [groupOf(field)]: { [`${field}_min`]: 2, [`${field}_max`]: 9 } }))).toEqual([])
  })

  it('keeps partner settings out where they apply to nothing', () => {
    for (const direct of ['both', 'direct']) {
      const c = search({ partner: { region: 'af', profit_min: 2 }, portfolio: { pb_partner: { enabled: true } } }, direct)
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

describe('the summary says what the filter does', () => {
  // The lists that need every value by default must read that way, because that
  // is how the filter applies them (listModeDefault, read by both).
  const loan = (id: number, tags: string[]) => ({
    id, status: 'fundraising', funded_amount: 0, loan_amount: 100, partner_id: 1, sector: 'Food',
    location: { country_code: 'KE', country: 'Kenya' }, terms: {}, kls_tags: tags, themes: [],
  })
  it('a tag list with no mode needs every tag, and says so', () => {
    const c = { loan: { tags: '#Parent,#Vegan' }, partner: { direct: 'both' }, portfolio: {} }
    const found = filterLoans(c, { loans: [loan(1, ['#Parent']), loan(2, ['#Parent', '#Vegan'])], activePartners: [] })
    expect(found.map((l: { id: number }) => l.id)).toEqual([2])
    expect(describeCriteria(c as Criteria, marked)[0].value).toMatch(/^⟦all of /)
  })
})

describe('the summary in every language', () => {
  const catalogs: Record<Locale, Record<string, string>> = {
    en, de, es, fr, it: itCatalog, ja, nl, 'pt-BR': ptBR, 'zh-Hans': zhHans,
  }
  // Every setting at once, in MFI Only.
  const everything = search({
    loan: {
      sort: 'newest', name: 'maria', use: 'cows', country_code: 'KE,UG', sector: 'Food', activity: 'Bakery',
      themes: 'Youth,Green', tags: 'user_favorite,#Parent', repayment_interval: 'Monthly',
      currency_exchange_loss_liability: 'shared', bonus_credit_eligibility: 'false',
      limit_to: { enabled: true, count: 2, limit_by: 'Activity' },
      ...Object.fromEntries([...RANGE_FIELDS].filter((f) => groupOf(f) === 'loan').map((f) => [`${f}_min`, 1.5])),
    },
    partner: {
      partners: '246', region: 'na,af', region_all_any_none: 'none', social_performance: '1,3',
      charges_fees_and_interest: 'true', religion: 'Secular',
      ...Object.fromEntries([...RANGE_FIELDS].filter((f) => groupOf(f) === 'partner').map((f) => [`${f}_max`, 1000])),
    },
    portfolio: { exclude_portfolio_loans: 'false', ...Object.fromEntries([...BALANCER_SET].map((f) => [f, { enabled: true }])) },
  })
  const keysWithUnderscores = new Set(Object.keys(en).filter((k) => k.includes('_')))

  it.each(Object.keys(catalogs) as Locale[])('%s: no key, code or placeholder shows through', (locale) => {
    const deps: DescribeDeps = {
      t: (key, params) => translate(locale, key, params, catalogs[locale]),
      data: (s) => s,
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
  })
})
