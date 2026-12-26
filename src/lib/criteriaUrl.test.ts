import { describe, it, expect } from 'vitest'
import {
  criteriaFromParams,
  criteriaToParams,
  criteriaToSearch,
  hasCriteriaParams,
  isCriteriaParam,
  withCriteria,
} from '../../server/criteriaUrl.mjs'
import { FIELD_GROUP, MAX_STRING_LENGTH } from '../../server/criteriaFields.mjs'
import { ACTIVITY_OPTIONS } from './criteriaOptions'
import { parseSearchPreset } from './searchPreset'
import { activeCriteria, partnerTerms } from './criteriaActive'
import { partnerIds, resolvePartnerMode, socialPerformanceIds } from '../../server/loanFilter.mjs'
import { sameSearch } from './arrival'
import type { Criteria } from '../types'

const read = (search: string) => criteriaFromParams(new URLSearchParams(search.replace(/^\?/, '')))
const roundTrip = (c: Criteria) => read(criteriaToSearch(c))

describe('a search written as an address', () => {
  it('names the fields, so the address says what it filters', () => {
    expect(
      criteriaToSearch({
        loan: { country_code: 'KE,UG', sector: 'Agriculture', age_min: 18, age_max: 40 },
        partner: { direct: 'mfi' },
        portfolio: {},
      }),
    ).toBe('?country_code=KE,UG&sector=Agriculture&age=18..40&direct=mfi')
  })

  it('writes `:` and `,` as themselves, which a query allows', () => {
    const search = criteriaToSearch({
      loan: { country_code: 'KE,UG', country_code_all_any_none: 'all' },
      partner: {},
      portfolio: {},
    })
    expect(search).toBe('?country_code=all:KE,UG')
    expect(search).not.toContain('%3A')
    expect(search).not.toContain('%2C')
  })

  it('round-trips keyword modes and keeps the text of old URLs literal', () => {
    const loan = { use: 'beer, alcohol', use_all_any_none: 'any', name: 'ana maria', name_all_any_none: 'none' }
    expect(roundTrip({ loan, partner: {}, portfolio: {} })?.loan).toEqual(loan)
    expect(read('?name=any:Ana&use=none:beer')?.loan).toEqual({ name: 'any:Ana', use: 'none:beer' })
    expect(read('?name_all_any_none=none')).toBeNull()
    expect(read('?use=beer&use_all_any_none=invalid')?.loan).toEqual({ use: 'beer' })
  })

  it('writes an untouched search as nothing at all', () => {
    expect(criteriaToSearch({ loan: {}, partner: {}, portfolio: {} })).toBe('')
    expect(criteriaToSearch(null)).toBe('')
  })

  it('leaves out a half-empty range end', () => {
    expect(criteriaToSearch({ loan: { still_needed_min: 25 }, partner: {}, portfolio: {} })).toBe(
      '?still_needed=25..',
    )
    expect(criteriaToSearch({ loan: { expiring_in_days_max: 3 }, partner: {}, portfolio: {} })).toBe(
      '?expiring_in_days=..3',
    )
  })

  it('writes a balancer only when it is on', () => {
    const on = { enabled: true, hideshow: 'show', ltgt: 'gt', percent: 15, allactive: 'active' }
    expect(criteriaToSearch({ loan: {}, partner: {}, portfolio: { pb_country: on } })).toBe(
      '?pb_country=show:gt:15:active',
    )
    expect(
      criteriaToSearch({ loan: {}, partner: {}, portfolio: { pb_country: { ...on, enabled: false } } }),
    ).toBe('')
  })
})

describe('the address read back', () => {
  const searches: Array<[string, Criteria]> = [
    [
      'the default Expiring Soon',
      {
        loan: { sort: 'expiring', still_needed_min: 25, expiring_in_days_max: 3 },
        partner: {},
        portfolio: { exclude_portfolio_loans: 'true' },
      },
    ],
    [
      'a list with a mode, a range and a partner mode',
      {
        loan: { country_code: 'KE,UG', country_code_all_any_none: 'all', age_min: 18, age_max: 40 },
        partner: { direct: 'mfi' },
        portfolio: {},
      },
    ],
    ['an exact amount', { loan: { still_needed_min: 25, still_needed_max: 25 }, partner: {}, portfolio: {} }],
    [
      'a negative partner range',
      { loan: {}, partner: { profit_min: -5, profit_max: 10 }, portfolio: {} },
    ],
    [
      'every balancer setting',
      {
        loan: {},
        partner: {},
        portfolio: {
          pb_country: { enabled: true, hideshow: 'show', ltgt: 'gt', percent: 15, allactive: 'active' },
          pb_sector: { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: 10, allactive: 'all' },
        },
      },
    ],
    [
      'a per-partner limit',
      { loan: { limit_to: { enabled: true, count: 3, limit_by: 'Partner' } }, partner: {}, portfolio: {} },
    ],
    ['free text that happens to contain both separators', { loan: { use: 'beads, thread: blue', name: 'Maria, Juan' }, partner: {}, portfolio: {} }],
    ['a free-text field beginning with a mode word', { loan: { use: 'all: weaving' }, partner: {}, portfolio: {} }],
  ]

  it.each(searches)('survives the round trip: %s', (_label, criteria) => {
    expect(roundTrip(criteria)).toEqual(criteria)
  })

  it('says an address with no search fields describes no search', () => {
    expect(read('')).toBeNull()
    expect(read('?utm_source=news&tab=partner')).toBeNull()
    expect(hasCriteriaParams(new URLSearchParams('utm_source=news'))).toBe(false)
    expect(hasCriteriaParams(new URLSearchParams('sector=Retail'))).toBe(true)
  })

  it('reads a bare number on a range as exactly that', () => {
    expect(read('?still_needed=25')).toEqual({
      loan: { still_needed_min: 25, still_needed_max: 25 },
      partner: {},
      portfolio: {},
    })
  })

  it('fills a balancer setting that was left out', () => {
    expect(read('?pb_sector=show')).toEqual({
      loan: {},
      partner: {},
      portfolio: {
        pb_sector: { enabled: true, hideshow: 'show', ltgt: 'lt', percent: 10, allactive: 'all' },
      },
    })
  })
})

describe('an address a lender typed, or that went stale', () => {
  it('ignores a parameter that names no field, rather than failing the address', () => {
    expect(read('?sector=Retail&utm_source=news&nonsense=1')).toEqual({
      loan: { sector: 'Retail' },
      partner: {},
      portfolio: {},
    })
  })

  it('drops one unreadable field and keeps the rest of the link', () => {
    // A range that is not numbers, a mode that is not a mode, a balancer part
    // that is not one of its values, a limit outside its bounds.
    expect(read('?sector=Retail&age=old..older&pb_country=sideways&limit_to=0:Partner&direct=sideways')).toEqual({
      loan: { sector: 'Retail' },
      partner: {},
      portfolio: {},
    })
  })

  it('drops a range whichever end is unreadable, never half of one', () => {
    // Half a range is a different filter from the one that was sent: a lender
    // would be shown results nobody asked for, with nothing to say so.
    expect(read('?sector=Retail&age=bad..40')).toEqual({ loan: { sector: 'Retail' }, partner: {}, portfolio: {} })
    expect(read('?sector=Retail&age=18..bad')).toEqual({ loan: { sector: 'Retail' }, partner: {}, portfolio: {} })
    expect(read('?sector=Retail&age=bad..bad')).toEqual({ loan: { sector: 'Retail' }, partner: {}, portfolio: {} })
    // An end left out on purpose is not unreadable.
    expect(read('?age=18..')).toEqual({ loan: { age_min: 18 }, partner: {}, portfolio: {} })
    expect(read('?age=..40')).toEqual({ loan: { age_max: 40 }, partner: {}, portfolio: {} })
  })

  it('refuses a percent outside its range and a limit_by that is not a thing', () => {
    expect(read('?pb_country=show:gt:900:all')).toBeNull()
    expect(read('?limit_to=3:Nonsense')).toBeNull()
  })

  it('refuses a value longer than a field may hold', () => {
    expect(read(`?use=${'x'.repeat(MAX_STRING_LENGTH + 1)}`)).toBeNull()
    expect(read(`?use=${'x'.repeat(MAX_STRING_LENGTH)}`)).not.toBeNull()
  })

  it('carries every list the panel can write, every activity at once included', () => {
    // At 1,000 characters a field could not hold a lender's choice of more than about half
    // the activities, and the address left the activity filter out.
    const every = ACTIVITY_OPTIONS.map((o) => o.value).join(',')
    expect(every.length).toBeGreaterThan(1000)
    expect(roundTrip({ loan: { activity: every }, partner: {}, portfolio: {} } as Criteria)?.loan.activity).toBe(every)
  })

  it('never puts a field in the wrong group, whatever the address claims', () => {
    const all = Object.fromEntries([...FIELD_GROUP.keys()].map((f) => [f, 'x']))
    const result = read(`?${new URLSearchParams(all).toString()}`)
    for (const group of ['loan', 'partner', 'portfolio'] as const) {
      for (const key of Object.keys(result?.[group] ?? {})) {
        const base = key.replace(/_(min|max)$/, '')
        expect(FIELD_GROUP.get(base) ?? FIELD_GROUP.get(key)).toBe(group)
      }
    }
  })
})

describe('what an address may write into the app', () => {
  it('produces only what the Lite handoff validator would also accept', () => {
    // The handoff validator (src/lib/searchPreset.ts) is the existing boundary on
    // what a link may set. Anything this decoder yields has to clear it too, so
    // two independent checks agree on the same shape.
    const addresses = [
      '?sort=expiring&still_needed=25..&expiring_in_days=..3&exclude_portfolio_loans=true',
      '?country_code=all:KE,UG&age=18..40&direct=mfi',
      '?pb_country=show:gt:15:active&pb_gender=hide:lt:10:all',
      '?limit_to=3:Partner&partner_risk_rating=2..5',
      '?nonsense=1&sector=Retail&__proto__=x&constructor=y',
      // What the panel can set past the old bounds: a limit above 100, a range past a million, every activity.
      `?limit_to=150:Country&loan_amount=..2000000&activity=none:${ACTIVITY_OPTIONS.map((o) => o.value).join(',')}`,
      // Codex cross-examination of c7fa6831: two fields near the length limit made a preset past
      // the Lite reader's old 8,000-character total, though a link could carry it.
      `?name=${'a'.repeat(MAX_STRING_LENGTH - 10)}&use=${'b'.repeat(MAX_STRING_LENGTH - 10)}`,
    ]
    for (const address of addresses) {
      const decoded = read(address)
      expect(decoded).not.toBeNull()
      expect(parseSearchPreset(JSON.stringify(decoded))).toEqual(decoded)
    }
  })

  it('cannot smuggle a prototype key into the search', () => {
    const decoded = read('?__proto__=x&constructor=y&prototype=z&sector=Retail')
    expect(decoded).toEqual({ loan: { sector: 'Retail' }, partner: {}, portfolio: {} })
    expect(Object.keys(decoded!.loan)).toEqual(['sector'])
  })
})

describe('an address that is not only a search', () => {
  it('keeps what does not belong to the search, and replaces what does', () => {
    const params = new URLSearchParams('utm_source=news&tab=partner&sector=OldValue')
    expect(withCriteria(params, { loan: { sector: 'Retail' }, partner: {}, portfolio: {} })).toBe(
      '?utm_source=news&tab=partner&sector=Retail',
    )
  })

  it('clears the search and keeps the rest when nothing is filtered', () => {
    const params = new URLSearchParams('utm_source=news&sector=Retail&age=18..40')
    expect(withCriteria(params, { loan: {}, partner: {}, portfolio: {} })).toBe('?utm_source=news')
  })

  it('knows which parameters are its own', () => {
    expect(isCriteriaParam('sector')).toBe(true)
    expect(isCriteriaParam('pb_country')).toBe(true)
    expect(isCriteriaParam('direct')).toBe(true)
    expect(isCriteriaParam('utm_source')).toBe(false)
    expect(isCriteriaParam('tab')).toBe(false)
    expect(isCriteriaParam('import')).toBe(false)
    expect(isCriteriaParam('lender')).toBe(false)
  })
})

describe('a list with an entry that cannot be read as text', () => {
  it('writes the entries it can read, as join would, and never throws', () => {
    // Codex round 11: { toString: null } beside partner 10 broke the address, where the filter
    // read partner 10 and the feed listed its loans.
    const odd = { toString: null }
    const params = criteriaToParams({
      loan: { sector: [odd, 'Retail', 'Food'] },
      partner: { direct: 'mfi', partners: [odd, 10] },
      portfolio: {},
    } as unknown as Criteria)
    expect(params.get('sector')).toBe('Retail,Food')
    expect(params.get('partners')).toBe('10')
  })
})

describe('a list the filter applies reaches the address as the filter reads it', () => {
  const read = (c: unknown) => criteriaFromParams(criteriaToParams(c as Criteria))

  it('writes partner ids the filter reads from a number', () => {
    // Codex round 13: partners: 10 restricted the page and the legacy feed to partner 10,
    // and the address left it out, so a feed read from the address listed every partner.
    const params = criteriaToParams({ loan: {}, partner: { direct: 'mfi', partners: 10 }, portfolio: {} } as unknown as Criteria)
    expect(params.get('partners')).toBe('10')
    expect(read({ loan: {}, partner: { direct: 'mfi', partners: 10 }, portfolio: {} })?.partner).toEqual({ partners: '10' })
    // Ids as the filter reads them (partnerIds): entries that are not numbers name none.
    expect(criteriaToParams({ loan: {}, partner: { direct: 'mfi', partners: 'abc,10, 11' }, portfolio: {} } as unknown as Criteria).get('partners')).toBe('10,11')
    expect(criteriaToParams({ loan: {}, partner: { direct: 'mfi', partners: 'abc' }, portfolio: {} } as unknown as Criteria).has('partners')).toBe(false)
  })

  it('gives a value written like a mode its own mode, so it is read back as itself', () => {
    // Codex round 13: a theme named any:Group was read back as the theme Group in Any mode.
    const themes = criteriaToParams({ loan: { themes: 'any:Group' }, partner: {}, portfolio: {} } as unknown as Criteria)
    expect(themes.get('themes')).toBe('all:any:Group')
    expect(read({ loan: { themes: 'any:Group' }, partner: {}, portfolio: {} })?.loan).toEqual({ themes: 'any:Group', themes_all_any_none: 'all' })
    expect(read({ loan: { sector: 'none:Retail', sector_all_any_none: 'none' }, partner: {}, portfolio: {} })?.loan).toEqual({ sector: 'none:Retail', sector_all_any_none: 'none' })
    expect(read({ loan: {}, partner: { direct: 'mfi', region: ['all:af', 'as'] }, portfolio: {} })?.loan).toEqual({ region: 'all:af,as', region_all_any_none: 'any' })
    // A value that does not start like a mode is written as before.
    const plain = criteriaToParams({ loan: { themes: 'Group', sector: 'odd:Retail' }, partner: {}, portfolio: {} } as unknown as Criteria)
    expect([plain.get('themes'), plain.get('sector')]).toEqual(['Group', 'odd:Retail'])
  })

  it('reads back a list as long as a field may hold, with the mode written before it', () => {
    // Codex review of fe74044c: the mode written before a theme of the longest length took the
    // parameter past the field's length, and the reader dropped the whole list.
    const long = 'x'.repeat(MAX_STRING_LENGTH - 'any:'.length)
    expect(roundTrip({ loan: { themes: `any:${long}` }, partner: {}, portfolio: {} } as unknown as Criteria)?.loan)
      .toEqual({ themes: `any:${long}`, themes_all_any_none: 'all' })
    expect(roundTrip({ loan: { sector: 'x'.repeat(MAX_STRING_LENGTH), sector_all_any_none: 'none' }, partner: {}, portfolio: {} } as unknown as Criteria)?.loan)
      .toEqual({ sector: 'x'.repeat(MAX_STRING_LENGTH), sector_all_any_none: 'none' })
  })

  it('writes a partner id of any size in digits, so it is read back as the same id', () => {
    // Codex review of fe74044c: 1e21 was written "1e+21", which the filter reads as partner 1.
    const c = { loan: {}, partner: { direct: 'mfi', partners: '1000000000000000000000,10' }, portfolio: {} } as unknown as Criteria
    expect(criteriaToParams(c).get('partners')).toBe('1000000000000000000000,10')
    expect(roundTrip(c)?.partner.partners).toBe('1000000000000000000000,10')
  })

  it('reads a partner id given as a number as the id it holds, not its text', () => {
    // Codex cross-examination of c7fa6831: partners 1e21 or [1e21] was read through "1e+21" as partner 1.
    expect(partnerIds(1e21)).toEqual([1e21])
    expect(partnerIds([1e21, '10', [20.7]])).toEqual([1e21, 10, 20])
    for (const partners of [1e21, [1e21]]) {
      const c = { loan: {}, partner: { direct: 'mfi', partners }, portfolio: {} } as unknown as Criteria
      expect(criteriaToParams(c).get('partners')).toBe('1000000000000000000000')
    }
  })

  it('names a large social performance id in digits, in the chips and the Partner tab', () => {
    // String(1e21) is "1e+21", which the filter reads as id 1; the Partner tab writes back what it shows.
    expect(partnerTerms('social_performance', '1000000000000000000000,2')).toEqual(['1000000000000000000000', '2'])
  })

  it('tells apart two searches that differ only in what an address does not carry', () => {
    // Codex cross-examination of c7fa6831: a cap of 1 result and one of 2 were the same search,
    // so a saved search with the other cap was called the search in force.
    const capped = (n: unknown, direct = 'both') => ({ loan: { limit_results: n }, partner: { direct }, portfolio: {} }) as unknown as Criteria
    expect(sameSearch(capped(1), capped(2))).toBe(false)
    expect(sameSearch(capped(1), capped('1'))).toBe(true)
    expect(sameSearch(capped(0), capped(null))).toBe(true)
    const countries = (country_code: string, direct: string) => ({ loan: {}, partner: { direct, country_code }, portfolio: {} }) as unknown as Criteria
    expect(sameSearch(countries('KE', 'mfi'), countries('PH', 'mfi'))).toBe(false)
    expect(sameSearch(countries('KE,PH', 'mfi'), countries('PH, KE', 'mfi'))).toBe(true)
    // In Both a partner filter applies nothing, so it does not make another search.
    expect(sameSearch(countries('KE', 'both'), countries('PH', 'both'))).toBe(true)
  })

  it('reads a partner-country list as the partner filter applies it: with a country, under its mode', () => {
    // Codex round 3 on 12945252: a mode with no country made another search (a false link arrival),
    // and "KE,KE" was another search than "KE".
    const mfi = (partner: Record<string, unknown>) => ({ loan: {}, partner: { direct: 'mfi', ...partner }, portfolio: {} }) as unknown as Criteria
    expect(sameSearch(mfi({ country_code_all_any_none: 'none' }), mfi({}))).toBe(true)
    expect(sameSearch(mfi({ country_code: 'KE,KE' }), mfi({ country_code: 'KE' }))).toBe(true)
    // An unknown mode is applied as Any (partnerCountryMode); None is another search.
    expect(sameSearch(mfi({ country_code: 'KE', country_code_all_any_none: 'garbage' }), mfi({ country_code: 'KE' }))).toBe(true)
    expect(sameSearch(mfi({ country_code: 'KE', country_code_all_any_none: ['none'] }), mfi({ country_code: 'KE', country_code_all_any_none: 'any' }))).toBe(true)
    expect(sameSearch(mfi({ country_code: 'KE', country_code_all_any_none: 'none' }), mfi({ country_code: 'KE' }))).toBe(false)
  })

  it('reads a partner list nested however deep without overflowing the stack', () => {
    // Codex round 3 on 12945252: 4,000 levels of JSON lists around one id threw RangeError; JSON.parse reads far deeper.
    let nested: unknown = 10
    for (let i = 0; i < 100_000; i++) nested = [nested]
    expect(partnerIds(nested)).toEqual([10])
    expect(partnerIds([nested, '20'])).toEqual([10, 20])
  })

  it('reads a social performance list as the text it joins to', () => {
    // Codex round 3 on 12945252: a legacy list ["1"] was read as nothing by the filter and as id 1
    // once fixUpgrades joined it, so a saved search counted one way and opened another.
    expect(socialPerformanceIds(['1'])).toEqual([1])
    expect(socialPerformanceIds([{ toString: null }, '1', 2])).toEqual([1, 2])
    expect(socialPerformanceIds(7)).toEqual([])
  })

  it('reads repayment choices written with spaces after the commas as the summary does', () => {
    // Codex review of fe74044c: ?repayment_interval=Monthly,+Irregularly was summarised as both
    // choices while the filter kept " Irregularly" and matched Monthly loans only.
    const back = read({ loan: { repayment_interval: 'Monthly, Irregularly' }, partner: {}, portfolio: {} })!
    expect(back.loan.repayment_interval).toBe('Monthly, Irregularly')
    expect(activeCriteria(back).find((c) => c.id === 'loan.repayment_interval')?.value).toBe('Monthly, Irregularly')
  })
})

describe('an address carries the numbers the search applies, however large', () => {
  it('keeps a limit per group above 100, which the panel can set', () => {
    const c = { loan: { limit_to: { enabled: true, count: 150, limit_by: 'Country' } }, partner: {}, portfolio: {} } as unknown as Criteria
    expect(roundTrip(c)?.loan.limit_to).toEqual({ enabled: true, count: 150, limit_by: 'Country' })
  })

  it('keeps a range end past a million', () => {
    const c = { loan: { loan_amount_min: 2_000_000 }, partner: {}, portfolio: {} } as unknown as Criteria
    expect(criteriaToSearch(c)).toBe('?loan_amount=2000000..')
    expect(roundTrip(c)?.loan.loan_amount_min).toBe(2_000_000)
    expect(roundTrip({ loan: { loan_amount_max: 1e21 }, partner: {}, portfolio: {} } as unknown as Criteria)?.loan.loan_amount_max).toBe(1e21)
  })
})

describe('the registry', () => {
  it('gives every field exactly one group, and no two groups a shared name', () => {
    const seen = new Map<string, string>()
    for (const [field, group] of FIELD_GROUP) {
      expect(seen.has(field)).toBe(false)
      seen.set(field, group)
    }
    expect(seen.size).toBe([...FIELD_GROUP.keys()].length)
  })

  it('writes and reads every field it knows', () => {
    // Anything in the registry has to be expressible; a field that cannot reach
    // an address is a field a lender cannot share.
    const params = criteriaToParams({
      loan: { sector: 'Retail', age_min: 1, limit_to: { enabled: true, count: 2, limit_by: 'Country' } },
      partner: { region: 'Africa', profit_min: 1, direct: 'both' },
      portfolio: {
        exclude_portfolio_loans: 'true',
        pb_gender: { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: 10, allactive: 'all' },
      },
    })
    for (const name of params.keys()) expect(isCriteriaParam(name)).toBe(true)
  })
})

describe('the MFI/Direct mode', () => {
  it('stays out of an address where leaving it out means the same thing', () => {
    // Unset, the engine reads Both.
    expect(criteriaToSearch({ loan: { sector: 'Retail' }, partner: { direct: 'both' }, portfolio: {} }))
      .toBe('?sector=Retail')
  })

  it('is written when leaving it out would mean something else', () => {
    // Unset WITH partner filters, the engine reads MFI Only, so a deliberate
    // Both has to survive the trip.
    const both: Criteria = { loan: {}, partner: { direct: 'both', religion: 'Secular' }, portfolio: {} }
    expect(criteriaToSearch(both)).toBe('?religion=Secular&direct=both')
    expect(roundTrip(both)).toEqual(both)
  })

  it('is always written when it is not Both', () => {
    expect(criteriaToSearch({ loan: {}, partner: { direct: 'mfi' }, portfolio: {} })).toBe('?direct=mfi')
    expect(criteriaToSearch({ loan: {}, partner: { direct: 'direct' }, portfolio: {} })).toBe('?direct=direct')
  })

  it('reads back the same mode the engine would apply, either way', () => {
    for (const criteria of [
      { loan: {}, partner: { direct: 'both' }, portfolio: {} },
      { loan: {}, partner: { direct: 'both', religion: 'Secular' }, portfolio: {} },
      { loan: {}, partner: { direct: 'mfi' }, portfolio: {} },
      { loan: {}, partner: { direct: 'direct' }, portfolio: {} },
      { loan: { sector: 'Retail' }, partner: {}, portfolio: {} },
    ] as Criteria[]) {
      const back = read(criteriaToSearch(criteria)) ?? { loan: {}, partner: {}, portfolio: {} }
      expect(resolvePartnerMode(back)).toBe(resolvePartnerMode(criteria))
    }
  })
})

describe('an address means the search it was written from', () => {
  // Codex review of the RSS settings summary, 2026-12-05: a feed's address must apply
  // what the search applies, or the RSS tab would describe one search and run another.
  it('writes a saved balancer without a percent as the filter reads it: 0, not the panel default', () => {
    const c = { loan: {}, partner: {}, portfolio: { pb_country: { enabled: true, ltgt: 'gt' } } } as unknown as Criteria
    expect(criteriaToSearch(c)).toBe('?pb_country=hide:gt:0:all')
  })

  it('writes a balancer with an odd setting as the filter applies it, so reading it back keeps the balancer', () => {
    // Codex round 3, 2026-12-06: an imported search with allactive "everything" balanced in
    // the browser and wrote pb_country=hide:gt:0:everything, which the reader drops.
    const c = { loan: {}, partner: {}, portfolio: { pb_country: { enabled: true, hideshow: 'sideways', ltgt: 'gt', percent: 150, allactive: 'everything' } } } as unknown as Criteria
    expect(criteriaToSearch(c)).toBe('?pb_country=hide:gt:100:all')
    expect(roundTrip(c)?.portfolio.pb_country).toEqual({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 100, allactive: 'all' })
  })

  it('writes a balancer imported as enabled "true", which the filter applies', () => {
    const c = { loan: {}, partner: {}, portfolio: { pb_country: { enabled: 'true', hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } } } as unknown as Criteria
    expect(criteriaToSearch(c)).toBe('?pb_country=hide:gt:0:all')
  })

  it('writes a limit per group as the count the filter keeps', () => {
    for (const [count, written] of [[0, 1], [-1, 1], ['abc', 1], [2.5, 2], [3, 3]] as const) {
      const c = { loan: { limit_to: { enabled: true, count, limit_by: 'Country' } }, partner: {}, portfolio: {} } as unknown as Criteria
      expect(criteriaToSearch(c), String(count)).toBe(`?limit_to=${written}:Country`)
    }
  })

  it('keeps MFI Only when only a filter the address cannot carry implied it', () => {
    // The Partners page's countries, in an imported search, read as MFI Only; read back
    // without them, the address would otherwise run Both and let Direct loans in.
    const c = { loan: {}, partner: { direct: 'mfi', country_code: 'KE' }, portfolio: {} } as Criteria
    expect(resolvePartnerMode(roundTrip(c)!)).toBe('mfi')
  })
})

describe('the MFI/Direct mode survives what the address cannot carry', () => {
  // Codex round 2, 2026-12-05: a setting the reader refuses implied MFI Only on the
  // search, so the address left the mode out and its feed ran Both.
  it('writes MFI Only when the setting that implied it is refused on reading', () => {
    const tooLong = { loan: {}, partner: { direct: 'mfi', religion: 'x'.repeat(MAX_STRING_LENGTH + 1) }, portfolio: {} } as unknown as Criteria
    expect(criteriaToSearch(tooLong)).toBe('?direct=mfi')
    expect(resolvePartnerMode(roundTrip(tooLong) ?? ({ loan: {}, partner: {}, portfolio: {} } as Criteria))).toBe('mfi')
  })

  it('keeps balance by partner, and with it MFI Only, when its percent is past 100', () => {
    // The address writes the percent the filter applies (balancerSettings: 100), which the
    // reader accepts, where it once wrote 101 and the reader dropped the balancer.
    const c = { loan: {}, partner: { direct: 'mfi' }, portfolio: { pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 101, allactive: 'all' } } } as unknown as Criteria
    const back = roundTrip(c)!
    expect(back.portfolio.pb_partner).toEqual({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 100, allactive: 'all' })
    expect(resolvePartnerMode(back)).toBe('mfi')
  })

  it('writes the MFI Only a search saved before the modes implies by a filter the address cannot carry', () => {
    const legacy = { loan: {}, partner: { country_code: 'KE' }, portfolio: {} } as Criteria
    expect(resolvePartnerMode(legacy)).toBe('mfi')
    expect(criteriaToSearch(legacy)).toBe('?direct=mfi')
  })

  it('still leaves the mode out where the address implies it', () => {
    expect(criteriaToSearch({ loan: {}, partner: { direct: 'mfi', religion: 'Secular' }, portfolio: {} } as Criteria)).toBe('?religion=Secular')
  })

  it('keeps a borrower region independent of the partner mode in old and new links', () => {
    expect(read('?region=na')).toEqual({ loan: { region: 'na' }, partner: {}, portfolio: {} })
    expect(criteriaToSearch({ loan: {}, partner: { direct: 'mfi', region: 'af' }, portfolio: {} } as Criteria)).toBe('?region=af&direct=mfi')
    expect(read('?region=none:af,as&direct=direct')).toEqual({
      loan: { region: 'af,as', region_all_any_none: 'none' }, partner: { direct: 'direct' }, portfolio: {},
    })
  })

  it('writes a blank balancer percent as the 0 the filter reads, not an empty part', () => {
    const c = { loan: {}, partner: {}, portfolio: { pb_sector: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: '', allactive: 'all' } } } as unknown as Criteria
    expect(criteriaToSearch(c)).toBe('?pb_sector=hide:gt:0:all')
  })
})
