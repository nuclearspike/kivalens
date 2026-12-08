import { describe, expect, it } from 'vitest'
// A search can arrive holding values no control writes: an imported or saved search is
// JSON, and JSON.parse gives numbers, arrays, nested arrays and objects whose toString is
// not a function ({"toString": null}), which String() and a template refuse with "Cannot
// convert object to primitive value". Every reader of a search (the filter, the chips, the
// summary, the address, the assistant, the Lite handoff) takes each such value without
// throwing, and the readers agree on what it applies.
import {
  activeFilterIds,
  filterLoans,
  filterPartners,
  partnerModeGaps,
  rangeDistributions,
} from '../../server/loanFilter.mjs'
import { criteriaFromParams, criteriaToParams, criteriaToSearch } from '../../server/criteriaUrl.mjs'
import {
  BALANCER_FIELDS,
  ENGINE_ONLY_FIELDS,
  FIELD_GROUP,
  RANGE_FIELDS,
} from '../../server/criteriaFields.mjs'
import { execTool, validateCriteria } from '../../server/aiChat.mjs'
import { activeCriteria } from './criteriaActive'
import { criteriaSummary, describeCriteria, type DescribeDeps } from './describeCriteria'
import { parseSearchPreset } from './searchPreset'
import { translate } from '../i18n'
import type { Criteria } from '../types'

const t = (key: string, params?: Record<string, string | number>) => translate('en', key, params)
const deps: DescribeDeps = { t, data: (s) => s, partnerName: () => undefined }

const mkLoan = (o: Record<string, unknown>) => ({
  status: 'fundraising',
  funded_amount: 0,
  loan_amount: 1000,
  location: { country_code: 'KE', country: 'Kenya' },
  terms: { repayment_interval: 'monthly', loss_liability: { currency_exchange: 'shared' } },
  kls_tags: ['#Animals'],
  themes: ['Green'],
  borrower_count: 1,
  kl_percent_women: 100,
  kl_still_needed: 500,
  kl_percent_funded: 50,
  kl_name_arr: ['ANA'],
  kls_use_or_descr_arr: ['TO', 'BUY', 'SEEDS'],
  kl_newest_sort: 0,
  posted_date: '2026-06-01',
  sector: 'Agriculture',
  activity: 'Farming',
  ...o,
})
const loans = [
  mkLoan({ id: 1, partner_id: 10 }),
  mkLoan({ id: 2, partner_id: 20, sector: 'Retail', location: { country_code: 'PH', country: 'Philippines' } }),
  mkLoan({ id: 3, partner_id: null }),
]
const activePartners = [
  { id: 10, status: 'active', kl_regions: ['af'], kl_sp: [1], countries: [{ iso_code: 'KE', region: 'Africa' }], rating: 5 },
  { id: 20, status: 'active', kl_regions: ['as'], kl_sp: [], countries: [{ iso_code: 'PH', region: 'Asia' }], rating: 3 },
]
const ctx = { loans, activePartners, atheistListProcessed: true }

const odd = () => ({ toString: null })
/** Values JSON can hold that no control writes. */
const ODD_VALUES: Array<[string, () => unknown]> = [
  ['an object whose toString is null', odd],
  ['an empty object', () => ({})],
  ['a list holding such an object', () => [odd(), 'x']],
  ['a nested list', () => [['a', 'b'], odd()]],
  ['a number', () => 5],
  ['a very large number', () => 1e21],
  ['true', () => true],
]

type Group = 'loan' | 'partner' | 'portfolio'
/** Each place a search holds a value: every registry field, a range's two ends, a list's mode, the engine-only fields, and the settings inside limit_to and a balancer. */
function slots(): Array<[string, (v: unknown) => Criteria]> {
  const at = (group: Group, key: string) => (v: unknown) => {
    const c = { loan: {}, partner: { direct: 'mfi' }, portfolio: {} } as Record<Group, Record<string, unknown>>
    c[group][key] = v
    return c as unknown as Criteria
  }
  const out: Array<[string, (v: unknown) => Criteria]> = []
  for (const [field, group] of FIELD_GROUP as Map<string, Group>) {
    if (RANGE_FIELDS.has(field)) {
      out.push([`${group}.${field}_min`, at(group, `${field}_min`)], [`${group}.${field}_max`, at(group, `${field}_max`)])
    } else if (field === 'limit_to') {
      out.push(['loan.limit_to', at('loan', 'limit_to')])
      for (const k of ['enabled', 'count', 'limit_by']) {
        out.push([`loan.limit_to.${k}`, (v) => at('loan', 'limit_to')({ enabled: true, count: 1, limit_by: 'Country', [k]: v })])
      }
    } else if (BALANCER_FIELDS.includes(field)) {
      out.push([`portfolio.${field}`, at('portfolio', field)])
      for (const k of ['enabled', 'hideshow', 'ltgt', 'percent', 'allactive', 'values']) {
        out.push([`portfolio.${field}.${k}`, (v) => at('portfolio', field)({ enabled: true, [k]: v })])
      }
    } else {
      out.push([`${group}.${field}`, at(group, field)])
    }
  }
  for (const id of ENGINE_ONLY_FIELDS) {
    const [group, key] = id.split('.') as [Group, string]
    out.push([id, at(group, key)])
  }
  return out
}

const cases = slots().flatMap(([slot, build]) => ODD_VALUES.map(([what, value]) => [slot, what, build, value] as const))

describe('a search holding values no control writes', () => {
  it.each(cases)('%s as %s: the filter, the chips, the summary and the address all read it', (_slot, _what, build, value) => {
    const c = build(value())
    expect(() => filterLoans(c, ctx)).not.toThrow()
    expect(() => filterPartners(c, ctx)).not.toThrow()
    expect(() => partnerModeGaps(c, ctx)).not.toThrow()
    expect(() => rangeDistributions(c, ctx, { loan: { loan_amount: { min: 0, max: 2000, count: 4 } }, partner: {} })).not.toThrow()
    expect(() => activeFilterIds(c)).not.toThrow()
    expect(() => activeCriteria(c)).not.toThrow()
    expect(() => criteriaSummary(describeCriteria(c, deps), t)).not.toThrow()
    expect(() => criteriaFromParams(criteriaToParams(c))).not.toThrow()
    expect(() => parseSearchPreset(JSON.stringify(c))).not.toThrow()
  })

  it.each(cases)('%s as %s: the address reopens the search with the same results and filters', (_slot, _what, build, value) => {
    const c = build(value())
    const reopened = criteriaFromParams(new URLSearchParams(criteriaToSearch(c))) ?? { loan: {}, partner: {}, portfolio: {} }
    const ids = (x: unknown) => filterLoans(x, ctx).map((l: { id: number }) => l.id)
    // limit_results and the Partners page's country filter are not carried by an address (ENGINE_ONLY_FIELDS).
    const carried = (x: unknown) => activeFilterIds(x).filter((id: string) => !ENGINE_ONLY_FIELDS.includes(id))
    if (ENGINE_ONLY_FIELDS.some((f) => _slot === f)) return
    expect(ids(reopened)).toEqual(ids(c))
    expect(carried(reopened)).toEqual(carried(c))
  })

  it.each(cases)('%s as %s: the assistant reads it', async (_slot, _what, build, value) => {
    const c = build(value())
    const vocab = { sectors: ['Agriculture', 'Retail'], activities: ['Farming'], countryCodes: ['KE', 'PH'], themes: ['Green'], tags: ['#Animals'] }
    expect(() => validateCriteria(c, vocab)).not.toThrow()
    expect(() => validateCriteria(c, {})).not.toThrow()
    const state = { batch: 1, ready: true, rssReady: true, filterableLoans: true, optionsGz: null, atheistListProcessed: true, activePartners, allLoans: loans }
    for (const tool of ['analyze_loans', 'list_results', 'generate_rss_feed']) {
      const sctx = { state, lenderId: null, criteria: build(value()), basket: [] }
      await expect(execTool(tool, {}, sctx, () => {})).resolves.toBeDefined()
    }
  })
})
