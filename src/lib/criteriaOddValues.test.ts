import { describe, expect, it } from 'vitest'
// A search can arrive holding values no control writes (src/test/oddCriteria.ts). Every
// reader of a search (the filter, the chips, the summary, the address, the assistant and its
// edits, the Lite handoff, History, a search's identity, the MFI Only offer, the balancing
// line, a feed) takes each such value without throwing, and the readers agree on what it
// applies. The criteria panel is held to the same in src/components/criteriaPanelOddValues.test.tsx.
import {
  activeFilterIds,
  filterLoans,
  filterPartners,
  partnerModeGaps,
  rangeDistributions,
} from '../../server/loanFilter.mjs'
import { criteriaFromParams, criteriaToParams, criteriaToSearch } from '../../server/criteriaUrl.mjs'
import { ENGINE_ONLY_FIELDS } from '../../server/criteriaFields.mjs'
import { execTool, validateCriteria } from '../../server/aiChat.mjs'
import { createState, handleRss } from '../../server/klCore.mjs'
import { ODD_VALUES, slots } from '../test/oddCriteria'
import { EMPTY_HISTORY, changedPaths, criteriaKey, recordChange, recordStart } from './criteriaHistory'
import { sameSearch } from './arrival'
import { applyMfiOnly } from './mfiOnlyPrompt'
import { enabledBalancers, lenderIdNeeds } from './balancingStatus'
import { freshCriteria } from './freshCriteria'
import { activeCriteria } from './criteriaActive'
import { criteriaSummary, describeCriteria, type DescribeDeps } from './describeCriteria'
import { parseSearchPreset } from './searchPreset'
import { translate } from '../i18n'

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

const cases = slots().flatMap(({ slot, group, key, build }) => ODD_VALUES.map(([what, value]) => [slot, what, build, value, group, key] as const))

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

  it.each(cases)('%s as %s: History, its identity, the MFI Only offer and the balancing line read it', (_slot, _what, build, value) => {
    const c = build(value())
    const fresh = freshCriteria()
    expect(() => criteriaKey(c)).not.toThrow()
    expect(() => changedPaths(fresh, c)).not.toThrow()
    expect(() => recordChange(EMPTY_HISTORY, fresh, c, 1)).not.toThrow()
    expect(() => recordChange(recordStart(EMPTY_HISTORY, c, 1), c, fresh, 2)).not.toThrow()
    expect(() => sameSearch(c, fresh)).not.toThrow()
    expect(sameSearch(c, build(value()))).toBe(true)
    expect(() => applyMfiOnly(c)).not.toThrow()
    expect(() => enabledBalancers(c)).not.toThrow()
    expect(() => lenderIdNeeds(c, null)).not.toThrow()
  })

  it.each(cases)('%s as %s: a feed carrying it answers rather than failing', async (_slot, _what, build, value) => {
    const state = { ...createState(), rssReady: true, allLoans: loans, activePartners, atheistListProcessed: true }
    const url = '/rss/' + encodeURIComponent(JSON.stringify({ ...build(value()), feed: { name: value(), lender_id: value(), link_to: value() } }))
    const res = await handleRss(state, new Request(`http://www.kivalens.org${url}`))
    // 400 for a portfolio filter with no lender is an answer; 500 is the feed failing on the value.
    expect(res).toBeInstanceOf(Response)
    expect(res!.status).not.toBe(500)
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
    for (const tool of ['analyze_loans', 'list_results', 'generate_rss_feed', 'bulk_add_to_basket']) {
      const sctx = { state, lenderId: null, criteria: build(value()), basket: [] }
      await expect(execTool(tool, {}, sctx, () => {})).resolves.toBeDefined()
    }
  })

  it.each(cases)('%s as %s: the assistant edits a search holding it', async (_slot, _what, build, value, group, key) => {
    // The model changes, previews or removes the very field holding the value: each tool compares
    // its edit with what the lender's search holds there (sameValue), which must read it.
    const state = { batch: 1, ready: true, rssReady: true, filterableLoans: true, optionsGz: null, atheistListProcessed: true, activePartners, allLoans: loans }
    const edit = { criteria: { [group]: { [key]: '20' } } }
    const calls: Array<[string, Record<string, unknown>]> = [
      ['set_criteria', edit],
      ['set_criteria', { remove: [key, 'x'] }],
      ['analyze_loans', edit],
      ['list_results', edit],
      ['generate_rss_feed', edit],
    ]
    for (const [tool, args] of calls) {
      const sctx = { state, lenderId: null, criteria: build(value()), basket: [] }
      await expect(execTool(tool, args, sctx, () => {})).resolves.toBeDefined()
    }
  })
})
