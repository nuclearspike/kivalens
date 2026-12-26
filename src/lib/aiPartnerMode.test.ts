import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
// The assistant reads and edits the lender's live search. In Both, partner values
// the lender kept are greyed and change nothing, on purpose. The assistant must
// leave them that way: only a partner filter the assistant itself sets or changes
// means "apply partner filters", which needs MFI Only. Otherwise a plain question
// ("break down my search") or a loan-only edit switched the lender to MFI Only and
// every Direct loan quietly left their results.
import { buildSystemPrompt, execTool, validateCriteria } from '../../server/aiChat.mjs'
import { filterLoans } from '../../server/loanFilter.mjs'
import { INERT_FIELDS, LOAN_RANGE_FIELDS, PARTNER_RANGE_FIELDS } from '../../server/criteriaFields.mjs'

const mkLoan = (o: Record<string, unknown>) => ({
  status: 'fundraising',
  funded_amount: 0,
  loan_amount: 1000,
  location: { country_code: 'JO', country: 'Jordan' },
  terms: { repayment_interval: 'monthly' },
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
  sector: 'Services',
  ...o,
})

// Partner 10 has a secular affiliation. Loans 1 and 2 are through it; loan 3 is Direct.
const state = {
  batch: 1,
  ready: true,
  rssReady: true,
  filterableLoans: true,
  optionsGz: null,
  atheistListProcessed: true,
  activePartners: [{ id: 10, status: 'active', normalizedReligions: ['Secular'], kl_regions: ['me'], kl_sp: [], countries: [{ iso_code: 'JO' }], rating: 5 }],
  allLoans: [
    mkLoan({ id: 1, partner_id: 10 }),
    mkLoan({ id: 2, partner_id: 10, sector: 'Retail' }),
    mkLoan({ id: 3 }),
  ],
}

type Crit = { loan: Record<string, unknown>; partner: Record<string, unknown>; portfolio: Record<string, unknown> }
// Both, with a Christian affiliation filter kept from an earlier MFI Only search. Applied,
// it would match no loan at all (partner 10 is secular); in Both it is inert.
const keptInBoth = (): Crit => ({ loan: {}, partner: { direct: 'both', religion: 'Christian' }, portfolio: {} })

it('applies the borrower region to Direct loans and accepts the old key without a mode switch', async () => {
  for (const patch of [{ loan: { region: 'me' } }, { partner: { region: 'me' } }]) {
    const { applied, result } = await tool('set_criteria', { criteria: patch }, { loan: {}, partner: { direct: 'direct' }, portfolio: {} })
    expect(applied?.loan.region).toBe('me')
    expect(applied?.partner).toEqual({ direct: 'direct' })
    expect(result.count).toBe(1)
  }
})

async function tool(name: string, args: Record<string, unknown>, lender: Crit, lenderId: string | null = null) {
  const events: Array<{ type: string; criteria?: Crit; items?: unknown[] }> = []
  const sctx = { state, lenderId, criteria: lender, basket: [] }
  const result = await execTool(name, args, sctx, (e: { type: string }) => events.push(e))
  const applied = events.find((e) => e.type === 'apply_criteria')?.criteria
  return { result, applied }
}

describe('the assistant leaves kept partner values inert in Both', () => {
  it('a breakdown of the current search counts what the lender sees', async () => {
    const { result } = await tool('analyze_loans', { criteria: {} }, keptInBoth())
    expect(result.count).toBe(3)
    // …and is recognised as the applied search, so the model is not told to re-apply it.
    expect(result.applied_to_search).toBe(true)
  })

  it('a loan-only question merged onto kept values stays Both', async () => {
    const { result } = await tool('analyze_loans', { criteria: { loan: { sector: 'Services' } } }, keptInBoth())
    expect(result.count).toBe(2)
  })

  it('listing results counts every loan the lender sees', async () => {
    const { result } = await tool('list_results', {}, keptInBoth())
    expect(result.count).toBe(3)
  })

  it('"add them all to my basket" adds the loans on screen, Direct ones included', async () => {
    const { result } = await tool('bulk_add_to_basket', { perLoan: 25, maxTotal: 1000 }, keptInBoth())
    expect(result.matched).toBe(3)
    expect(result.added).toBe(3)
  })

  it('a loan-only edit keeps Both and keeps the kept values', async () => {
    const { applied } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } } }, keptInBoth())
    expect(applied?.partner).toEqual({ direct: 'both', religion: 'Christian' })
  })

  it('repeating the kept value back is not asking for it', async () => {
    const { applied, result } = await tool('set_criteria', { criteria: { partner: { religion: 'Christian' } } }, keptInBoth())
    expect(applied?.partner.direct).toBe('both')
    expect(result.count).toBe(3)
  })

  it('a wholesale replace that repeats the kept values keeps the lender\'s mode', async () => {
    const { applied } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' }, partner: { religion: 'Christian' } }, replace: true }, keptInBoth())
    expect(applied?.partner.direct).toBe('both')
  })

  it('validation alone never changes the mode', () => {
    expect(validateCriteria({ partner: { direct: 'both', religion: 'Christian' } }, {}).partner.direct).toBe('both')
  })
})

describe('a partner filter the assistant asks for is applied (MFI Only)', () => {
  it('setting a new partner filter switches to MFI Only', async () => {
    const { applied, result } = await tool('set_criteria', { criteria: { partner: { religion: 'Secular' } } }, keptInBoth())
    expect(applied?.partner.direct).toBe('mfi')
    expect(result.count).toBe(2)
  })

  it('a preview of a new partner filter counts it applied', async () => {
    const empty: Crit = { loan: {}, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('analyze_loans', { criteria: { partner: { religion: 'Secular' } } }, empty)
    expect(result.count).toBe(2)
    expect(result.applied_to_search).toBe(false)
  })

  it('changing Any/All/None on a kept filter asks for that filter', async () => {
    const { applied, result } = await tool('set_criteria', { criteria: { partner: { religion_all_any_none: 'none' } } }, keptInBoth())
    expect(applied?.partner.direct).toBe('mfi')
    expect(result.count).toBe(2) // partner 10 is secular, so "exclude Christian" keeps it
  })

  it('turning on balance-by-partner asks for a partner-side filter', async () => {
    const empty: Crit = { loan: {}, partner: { direct: 'both' }, portfolio: {} }
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 10, allactive: 'all' }
    const { applied } = await tool('set_criteria', { criteria: { portfolio: { pb_partner: pb } } }, empty)
    expect(applied?.partner.direct).toBe('mfi')
  })

  it('repeating a balance-by-partner the lender already has is not asking', async () => {
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 10, allactive: 'all', values: [10] }
    const lender: Crit = { loan: {}, partner: { direct: 'both' }, portfolio: { pb_partner: pb } }
    const { applied } = await tool('set_criteria', { criteria: { portfolio: { pb_partner: { ...pb, values: undefined } } } }, lender)
    expect(applied?.partner.direct).toBe('both')
  })

  it('an explicit Direct Only is left alone', async () => {
    const { applied } = await tool('set_criteria', { criteria: { partner: { direct: 'direct', religion: 'Secular' } } }, keptInBoth())
    expect(applied?.partner.direct).toBe('direct')
  })
})

describe('the assistant never carries a balancer list', () => {
  // A list in the search the browser sent was worked out from some lender's portfolio, and
  // the turn can end after the lender has changed or cleared the ID. The browser works each
  // list out from the current lender's own figures (portfolioBalancer), so the assistant
  // neither counts with one nor hands one back.
  const showOnlyNone = (): Crit => ({
    loan: {},
    partner: { direct: 'both' },
    portfolio: { pb_country: { enabled: true, hideshow: 'show', ltgt: 'gt', percent: 0, allactive: 'all', values: [] } },
  })

  it('says a count leaves the portfolio filters out, never as an exact number', async () => {
    const { result } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } } }, showOnlyNone(), 'somelender')
    expect(result.note).toMatch(/^Up to 2 loans match this filter/)
    expect(result.note).toMatch(/can hide some or all of these/)
    expect(result.note).not.toMatch(/State this exact number/)
    // The portfolio filters can hide every loan counted, and the page says so itself.
    expect(result.note).not.toMatch(/NEVER tell them there are no\/zero\/none/)
  })

  it('with no lender ID a balancer hides nothing, so the count is exact and the note asks for the ID', async () => {
    const { result } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } } }, showOnlyNone())
    expect(result.note).toMatch(/^2 loans match this filter\. State this exact number/)
    expect(result.note).toMatch(/PORTFOLIO BALANCING by country is ON but NOT applied/)
  })

  it('balance by partner in Both applies nothing, so it leaves the count exact', async () => {
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' }
    const lender: Crit = { loan: {}, partner: { direct: 'both' }, portfolio: { pb_partner: pb } }
    const { result, applied } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } } }, lender, 'somelender')
    expect(applied?.partner.direct).toBe('both')
    expect(result.note).toMatch(/^2 loans match this filter\. State this exact number/)
  })

  it('says when an edit turns a balancer off, which shows loans no count here measures', async () => {
    const { result, applied } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } }, remove: ['pb_country'] }, showOnlyNone(), 'somelender')
    expect(applied?.portfolio.pb_country).toBeUndefined()
    expect(result.note).toMatch(/turned off balancing by country\. Loans it was hiding may now show, which no count here measures/)
    expect(result.note).not.toMatch(/BROADER/)
  })

  it('turning off a balancer that hid nothing (no lender ID) claims no loans came back', async () => {
    const { result } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } }, remove: ['pb_country'] }, showOnlyNone())
    expect(result.note).toMatch(/^2 loans match this filter/)
    expect(result.note).not.toMatch(/turned off|may now show|hiding/)
  })

  it('turning a balancer off with nothing left to match says only what was turned off', async () => {
    const { result } = await tool('set_criteria', { criteria: { loan: { sector: 'Agriculture' } }, remove: ['pb_country'] }, showOnlyNone(), 'somelender')
    expect(result.note).toMatch(/^No loans match this filter/)
    expect(result.note).toMatch(/This also turned off balancing by country\./)
    expect(result.note).not.toMatch(/may now show/)
  })

  it('says when an edit turns a balancer on, which can hide some or all of the loans counted', async () => {
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' }
    const { result } = await tool('set_criteria', { criteria: { portfolio: { pb_country: pb } } }, { loan: {}, partner: { direct: 'both' }, portfolio: {} }, 'somelender')
    expect(result.note).toMatch(/^Up to 3 loans/)
    expect(result.note).toMatch(/also set balancing by country, which the browser applies with the lender's portfolio\. It can hide some or all/)
  })

  it('turning a balancer on with no lender ID says it is not applied, never that the browser applies it', async () => {
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' }
    const { result } = await tool('set_criteria', { criteria: { portfolio: { pb_country: pb } } }, { loan: {}, partner: { direct: 'both' }, portfolio: {} })
    expect(result.note).toMatch(/PORTFOLIO BALANCING by country is ON but NOT applied/)
    expect(result.note).not.toMatch(/which the browser applies/)
  })

  it('a dropped loan filter beside a new balancer is named, without saying the lender sees more', async () => {
    // Services alone matches 2. Dropping it and hiding by country counts 3 here, while the
    // balancer may hide every one of them in the browser.
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' }
    const lender: Crit = { loan: { sector: 'Services' }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { portfolio: { pb_country: pb } }, remove: ['sector'] }, lender, 'somelender')
    expect(result.countBefore).toBe(2)
    expect(result.count).toBe(3)
    expect(result.note).toMatch(/the loan and partner filters now let MORE loans through: 2 -> 3, counted before the portfolio filters/)
    expect(result.note).toMatch(/It stopped applying loan\.sector .*: unless the user asked for that, say so and offer to put it back/)
    expect(result.note).not.toMatch(/BROADER|result set grew/)
  })

  it('the standing instructions let the assistant say "up to N", and never call those loans the results', () => {
    // Codex round 4, 2026-12-06: the tool note said "up to 3" while the system prompt still
    // told the model to quote the returned count exactly and that matching loans are the results.
    const prompt = buildSystemPrompt(state, 'somelender', null)
    expect(prompt).toMatch(/said as "up to N" when the result's note says so/)
    expect(prompt).toMatch(/when a tool result note says "up to N", the portfolio filters .* decide how many of those show, possibly none/)
    expect(prompt).not.toMatch(/quote the resulting count as approximate/)
    // Codex round 7: the MFI/Direct rule still sent the model to analyze_loans for "exact numbers".
    expect(prompt).toMatch(/use analyze_loans for the numbers, said the way its note says \(exact, or "up to N"\)/)
    expect(prompt).not.toMatch(/analyze_loans for exact numbers/)
  })

  it('a raised cap grows the count without claiming a filter was dropped', async () => {
    // Codex round 4: raising "one per sector" to two triggered "name the filter that is now
    // missing" with every filter still there.
    const lender: Crit = { loan: { limit_to: { enabled: true, count: 1, limit_by: 'Sector' } }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { limit_to: { enabled: true, count: 2, limit_by: 'Sector' } } } }, lender)
    expect(result.count).toBeGreaterThan(result.countBefore)
    expect(result.note).toMatch(/BROADER, not narrower/)
    expect(result.note).toMatch(/Every filter still applies/)
    expect(result.note).not.toMatch(/stopped applying|name the filter that is now missing/)
  })

  it('adding a filter while raising a cap names no dropped filter', async () => {
    // Codex round 5: a filter added and a cap raised in one call grew the count with every
    // filter kept, and the note still said one was dropped.
    const lender: Crit = { loan: { limit_to: { enabled: true, count: 1, limit_by: 'Sector' } }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { country_code: 'JO', limit_to: { enabled: true, count: 2, limit_by: 'Sector' } } } }, lender)
    expect(result.criteria.loan.country_code).toBe('JO')
    expect(result.countBefore).toBe(2)
    expect(result.count).toBe(3)
    expect(result.note).toMatch(/Every filter still applies/)
  })

  it('names only filters that applied: not sort, not a partner filter kept inert in Both', async () => {
    // Codex round 6: clearing sort and an inert religion beside a raised cap was named "dropped sort, religion".
    const lender: Crit = { loan: { sort: 'newest', limit_to: { enabled: true, count: 1, limit_by: 'Sector' } }, partner: { direct: 'both', religion: 'Christian' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { limit_to: { enabled: true, count: 2, limit_by: 'Sector' } } }, remove: ['sort', 'religion'] }, lender)
    expect(result.count).toBeGreaterThan(result.countBefore)
    expect(result.note).toMatch(/Every filter still applies/)
    expect(result.note).not.toMatch(/stopped applying/)
  })

  it('names a partner filter that stopped applying when the mode left MFI Only, though it is still stored', async () => {
    // Codex round 6: MFI Only with a Christian affiliation (no loans) switched to Both, 0 -> 3, said no filter was dropped.
    const lender: Crit = { loan: {}, partner: { direct: 'mfi', religion: 'Christian' }, portfolio: {} }
    const { result, applied } = await tool('set_criteria', { criteria: { partner: { direct: 'both' } } }, lender)
    expect(applied?.partner.religion).toBe('Christian')
    expect([result.countBefore, result.count]).toEqual([0, 3])
    expect(result.note).toMatch(/It stopped applying partner\.direct="mfi", partner\.religion /)
  })

  it('names a filter an edit dropped even when the count did not grow', async () => {
    // Codex round 6: a filter swapped for another changed the results with no word, since the
    // warning ran only on growth.
    const lender: Crit = { loan: { sector: 'Services' }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: {}, partner: { direct: 'direct' } }, replace: true }, lender)
    expect([result.countBefore, result.count]).toEqual([2, 1])
    expect(result.note).toMatch(/It stopped applying loan\.sector /)
    expect(result.note).not.toMatch(/BROADER/)
  })

  it('does not name a filter that is still set when another filter covers it', async () => {
    // Direct loans here are all Services, so after the switch the sector filter narrows
    // nothing; it still applies, and calling it dropped would be false.
    const lender: Crit = { loan: { sector: 'Services' }, partner: { direct: 'both' }, portfolio: {} }
    const { result, applied } = await tool('set_criteria', { criteria: { partner: { direct: 'direct' } } }, lender)
    expect(applied?.loan.sector).toBe('Services')
    expect([result.countBefore, result.count]).toEqual([2, 1])
    expect(result.note).not.toMatch(/stopped applying/)
  })

  it('names every filter an edit cleared, though neither narrowed the search alone', async () => {
    // Codex round 7: Jordan and a one-per-sector cap cleared together grew the count while
    // taking out either alone did not, and the note said every filter still applied.
    const lender: Crit = { loan: { country_code: 'JO', limit_to: { enabled: true, count: 1, limit_by: 'Sector' } }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { country_code: '', limit_to: { enabled: false, count: 1, limit_by: 'Sector' } } } }, lender)
    expect(result.note).toMatch(/It stopped applying loan\.country_code, loan\.limit_to /)
    expect(result.note).not.toMatch(/Every filter still applies/)
  })

  it('does not call a list whose match mode was cleared a dropped filter', async () => {
    // Codex round 7: clearing country_code_all_any_none turned "not Jordan" into "Jordan",
    // and the note said the country filter had stopped applying.
    const lender: Crit = { loan: { country_code: 'JO', country_code_all_any_none: 'none' }, partner: { direct: 'both' }, portfolio: {} }
    const { result, applied } = await tool('set_criteria', { criteria: { loan: { country_code_all_any_none: '' } } }, lender)
    expect(applied?.loan.country_code).toBe('JO')
    expect([result.countBefore, result.count]).toEqual([0, 3])
    expect(result.note).toMatch(/Every filter still applies/)
    expect(result.note).not.toMatch(/stopped applying/)
  })

  it('names only filters in force: not blank search text, and not a cap on results of 0', async () => {
    // Codex round 8: whitespace-only text and limit_results 0 filter nothing, and clearing
    // them was called dropping a filter.
    for (const loan of [{ use: '  ' }, { limit_results: 0 }]) {
      const lender: Crit = { loan, partner: { direct: 'both' }, portfolio: {} }
      const { result } = await tool('set_criteria', { criteria: { loan: { country_code: 'JO' } }, replace: true }, lender)
      expect(result.note).not.toMatch(/stopped applying/)
    }
  })

  it('names the partner country that stopped applying, and not the borrower country that still applies', async () => {
    // Codex round 8: "stopped applying country_code" could not say which of the two it was.
    const lender: Crit = { loan: { country_code: 'JO' }, partner: { direct: 'mfi', country_code: 'JO' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { partner: { direct: 'both' } } }, lender)
    expect(result.note).toMatch(/It stopped applying partner\.direct="mfi", partner\.country_code /)
    expect(result.note).not.toMatch(/loan\.country_code/)
  })

  it('names MFI Only when an edit leaves it, though a filter was added', async () => {
    // Codex round 8: adding Jordan while going from MFI Only to Both let a Direct loan in, and
    // the note said every filter still applied.
    const lender: Crit = { loan: {}, partner: { direct: 'mfi' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { country_code: 'JO' }, partner: { direct: 'both' } } }, lender)
    expect([result.countBefore, result.count]).toEqual([2, 3])
    expect(result.note).toMatch(/It stopped applying partner\.direct="mfi" /)
    expect(result.note).not.toMatch(/Every filter still applies/)
  })

  it('names a cap whose group the filter does not know, since it caps nothing', async () => {
    // Codex round 8: limit_by "Region" is accepted and the filter stops capping.
    const lender: Crit = { loan: { limit_to: { enabled: true, count: 1, limit_by: 'Sector' } }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { limit_to: { enabled: true, count: 1, limit_by: 'Region' } } } }, lender)
    expect([result.countBefore, result.count]).toEqual([2, 3])
    expect(result.note).toMatch(/It stopped applying loan\.limit_to /)
  })

  it('says MFI Only takes Direct loans out, with no number and no count to look at', async () => {
    // Codex rounds 8-11: every number the server gave could disagree with the browser's list. Its
    // copy of the catalog can be older or newer, it cannot apply the lender's portfolio filters,
    // and a cap picks among the loans it has. Codex round 12: the count bar is no stand-in, since
    // it counts matches before a cap and is hidden when no loan matches.
    const capByCountry = { enabled: true, count: 1, limit_by: 'Country' }
    const searches: Array<[Crit, Record<string, unknown>, string | null]> = [
      [{ loan: {}, partner: { direct: 'both' }, portfolio: {} }, { partner: { religion: 'Secular' } }, null],
      [{ loan: { sector: 'Retail' }, partner: { direct: 'both' }, portfolio: {} }, { partner: { religion: 'Secular' } }, null],
      [{ loan: { country_code: 'JO', limit_to: capByCountry }, partner: { direct: 'both' }, portfolio: {} }, { partner: { religion: 'Secular' } }, null],
      [{ loan: { limit_results: 1 }, partner: { direct: 'both' }, portfolio: {} }, { partner: { religion: 'Secular' } }, null],
      [{ loan: { sector: 'Retail' }, partner: { direct: 'both' }, portfolio: {} }, { loan: { sector: 'Services' }, partner: { religion: 'Secular' } }, null],
      [{ loan: { limit_to: capByCountry }, partner: { direct: 'both' }, portfolio: { exclude_portfolio_loans: 'true' } }, { partner: { religion: 'Secular' } }, 'somelender'],
      // A portfolio filter that starts with the edit did not shape the list the lender saw.
      [{ loan: {}, partner: { direct: 'both' }, portfolio: {} }, { partner: { religion: 'Secular' }, portfolio: { exclude_portfolio_loans: 'true' } }, 'somelender'],
      // No loan matches, so the page shows no count bar at all.
      [{ loan: { sector: 'Nothing Has This' }, partner: { direct: 'both' }, portfolio: {} }, { partner: { religion: 'Secular' } }, null],
    ]
    for (const [lender, edit, lenderId] of searches) {
      const { result } = await tool('set_criteria', { criteria: edit }, lender, lenderId)
      expect(result.criteria.partner.direct).toBe('mfi')
      expect(result.note).toMatch(/The search shows MFI loans only from here, so Direct loans are not in the results\. Give no number of Direct loans taken out and point the user to no count of them/)
      expect(result.note).not.toMatch(/shows how many Direct loans|point the user there/)
      expect(result.note).not.toMatch(/took no loan out|took out the \d|\d+ Direct loans? (taken|the list)|decide which loans the lender saw/)
    }
    const { result: none } = await tool('set_criteria', { criteria: searches[7][1] }, searches[7][0], searches[7][2])
    expect(none.count).toBe(0)
    const prompt = buildSystemPrompt(state, 'somelender', null)
    expect(prompt).toMatch(/so Direct loans are not in the results\. Never give a number of Direct loans taken out and never point the user to a count of them/)
    expect(prompt).not.toMatch(/shows how many Direct loans that leaves out|as the set_criteria note counts it|\d+ Direct loans drop out/)
  })

  it('explains fewer loans shown by the search itself, never by sending the lender to the count bar', () => {
    // Codex round 13: the standing instructions said the count bar "already says it", beside
    // the rule to point to no count of Direct loans. The bar counts matches before any cap on
    // results and is not shown when no loan matches, so its figures need not add up to the
    // difference: under a one-per-country cap the list kept two loans while the bar counted two
    // Direct loans, and with no results there was no bar.
    const prompt = buildSystemPrompt(state, 'somelender', null)
    const at = prompt.indexOf('When the user asks why the shown count is below the total')
    expect(at).toBeGreaterThan(-1)
    const why = prompt.slice(at, prompt.indexOf('\n', at) === -1 ? undefined : prompt.indexOf('\n', at))
    expect(why).not.toMatch(/already says it/)
    expect(why).toMatch(/Do not send them to the count bar for the difference: its figures count loans that match before any cap on results, and it is not shown when no loan matches/)
    for (const reason of [/under MFI Only Direct loans are not in the results/, /under Direct Only MFI loans are not/, /exclude-funded filter/, /portfolio balancing/, /a cap on results/, /the criteria they set/]) {
      expect(why).toMatch(reason)
    }
    expect(why).toMatch(/give no number of Direct loans taken out/)
  })

  it('a reset is the search a later edit in the same reply starts from', async () => {
    // Codex round 11: reset_criteria left the server's copy of the search as it was, so a
    // set_criteria after it merged onto the search before the reset and brought Retail back.
    const events: Array<{ type: string; criteria?: Crit }> = []
    const sctx = { state, lenderId: null, criteria: { loan: { sector: 'Retail' }, partner: { direct: 'both' }, portfolio: {} }, basket: [] }
    const send = (e: { type: string }) => events.push(e)
    await execTool('reset_criteria', {}, sctx, send)
    const result = await execTool('set_criteria', { criteria: { partner: { religion: 'Secular' } } }, sctx, send)
    const applied = events.find((e) => e.type === 'apply_criteria')?.criteria
    expect(applied?.loan.sector).toBeUndefined()
    expect(applied?.partner).toMatchObject({ direct: 'mfi', religion: 'Secular' })
    expect(applied?.portfolio).toMatchObject({ exclude_portfolio_loans: 'true' })
    expect(result.countBefore).toBe(3)
    expect(result.note).not.toMatch(/stopped applying/)
  })

  it('a partner country given as an array filters, as the same countries as text do', async () => {
    // Codex round 11: ["KE"] was no filter at all, and a feed that asked for Kenya listed Jordan.
    for (const country_code of ['KE', ['KE']]) {
      const lender: Crit = { loan: {}, partner: { direct: 'mfi', country_code }, portfolio: {} }
      const { result } = await tool('set_criteria', { criteria: { loan: { sector: 'Retail' } } }, lender)
      expect([result.countBefore, result.count]).toEqual([0, 0])
    }
  })

  it('treats blank or unreadable partner ids, social performance and partner countries as no filter, as the filter does', async () => {
    // Codex round 10: partners " , " hid every loan in MFI Only while no filter showed.
    for (const partner of [{ partners: ' , ' }, { partners: 'abc' }, { social_performance: ' ' }, { country_code: '  ' }]) {
      const lender: Crit = { loan: {}, partner: { direct: 'mfi', ...partner }, portfolio: {} }
      const { result } = await tool('set_criteria', { criteria: { loan: { sector: 'Retail' } } }, lender)
      expect(result.countBefore).toBe(2)
      expect(result.note).not.toMatch(/stopped applying/)
    }
  })

  it('treats a blank list and text with no word to search as no filter, as the filter does', async () => {
    // Codex round 9: a country list of spaces hid every loan with no filter shown, and a name
    // in a script the search does not read, or punctuation, showed as a filter and hid nothing.
    const lender: Crit = { loan: { country_code: '  ', name: '山田', use: '!!!' }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } }, replace: true }, lender)
    expect([result.countBefore, result.count]).toEqual([3, 2])
    expect(result.note).not.toMatch(/stopped applying|BROADER/)
  })

  it('names a cap that was turned off, though its settings are still stored', async () => {
    const lender: Crit = { loan: { limit_to: { enabled: true, count: 1, limit_by: 'Sector' } }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { limit_to: { enabled: false, count: 1, limit_by: 'Sector' } } } }, lender)
    expect([result.countBefore, result.count]).toEqual([2, 3])
    expect(result.note).toMatch(/It stopped applying loan\.limit_to /)
    expect(result.note).not.toMatch(/Every filter still applies/)
  })

  it('a breakdown says "up to N" where a portfolio filter applies, and an exact number where none does', async () => {
    // Codex round 5: set_criteria said "up to 3" and analyze_loans, on the same search, said
    // to state exactly 3 and never zero.
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' }
    const lender: Crit = { loan: {}, partner: { direct: 'both' }, portfolio: { pb_country: pb } }
    const gated = (await tool('analyze_loans', { criteria: {} }, lender, 'somelender')).result
    expect(gated.note).toMatch(/^Up to 3 loans match: the portfolio filters/)
    expect(gated.note).not.toMatch(/State this exact number/)
    const exact = (await tool('analyze_loans', { criteria: {} }, lender)).result
    expect(exact.note).toMatch(/^3 loans match/)
  })

  it('the standing instructions call a capped count exact and a balanced one "up to N"', () => {
    const prompt = buildSystemPrompt(state, 'somelender', null)
    expect(prompt).toMatch(/The cap applies on the server, so its count is exact; balancers need the lender id/)
    expect(prompt).not.toMatch(/Both need the lender id/)
  })

  it('a loan-only edit hands the balancer back on and without its list, and counts every loan it applies to', async () => {
    const { applied, result } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } } }, showOnlyNone())
    expect(applied?.portfolio.pb_country).toEqual({ enabled: true, hideshow: 'show', ltgt: 'gt', percent: 0, allactive: 'all' })
    // A "show only" list of none would have hidden every loan; the browser's own figures decide.
    expect(result.count).toBe(2)
  })
})

describe('a search saved before the modes existed keeps its partner filters', () => {
  // No mode, one partner filter: the engine reads it as MFI Only (resolvePartnerMode),
  // so the Christian filter applies and matches nothing here. Read as Both, the filter
  // would be inert and all 3 loans would come back.
  const legacy = (): Crit => ({ loan: {}, partner: { religion: 'Christian' }, portfolio: {} })

  it('a breakdown applies them', async () => {
    const { result } = await tool('analyze_loans', { criteria: {} }, legacy())
    expect(result.count).toBe(0)
    expect(result.applied_to_search).toBe(true)
  })

  it('a list applies them', async () => {
    const { result } = await tool('list_results', {}, legacy())
    expect(result.count).toBe(0)
  })

  it('a loan-only edit keeps applying them', async () => {
    const { result, applied } = await tool('set_criteria', { criteria: { loan: { sector: 'Services' } } }, legacy())
    expect(result.count).toBe(0)
    expect(applied?.partner.religion).toBe('Christian')
  })

  it('a feed carries them as MFI Only', async () => {
    const { result } = await tool('generate_rss_feed', {}, legacy())
    expect(JSON.parse(decodeURIComponent(String(result.url).split('/rss/')[1])).partner).toEqual({ religion: 'Christian', direct: 'mfi' })
  })
})

describe('an RSS feed made by the assistant carries partner filters only in MFI Only', () => {
  const feedPartner = async (lender: Crit, args: Record<string, unknown> = {}) => {
    const { result } = await tool('generate_rss_feed', args, lender)
    return JSON.parse(decodeURIComponent(String(result.url).split('/rss/')[1])).partner
  }

  it('Both: the kept values stay out and the mode is written, so the feed cannot turn MFI-only', async () => {
    expect(await feedPartner(keptInBoth())).toEqual({ direct: 'both' })
  })

  it('MFI Only: the partner filters go in', async () => {
    expect(await feedPartner({ loan: {}, partner: { direct: 'mfi', religion: 'Secular' }, portfolio: {} })).toEqual({ direct: 'mfi', religion: 'Secular' })
  })

  it('Direct Only: just the mode', async () => {
    expect(await feedPartner({ loan: {}, partner: { direct: 'direct', religion: 'Secular' }, portfolio: {} })).toEqual({ direct: 'direct' })
  })

  it('a feed the assistant describes with a new partner filter is MFI Only', async () => {
    expect(await feedPartner(keptInBoth(), { criteria: { partner: { religion: 'Secular' } } })).toEqual({ direct: 'mfi', religion: 'Secular' })
  })
})

describe('the assistant counts the search the lender sees', () => {
  // Loan 1 carries #Animals and repays monthly; loans 2 and 3 repay irregularly.
  const seen = {
    ...state,
    allLoans: [
      mkLoan({ id: 1, kls_tags: ['#Animals'] }),
      mkLoan({ id: 2, kls_tags: ['#Parent'], terms: { repayment_interval: 'irregular' } }),
      mkLoan({ id: 3, kls_tags: ['#Parent'], terms: { repayment_interval: 'irregular' } }),
    ],
  }
  async function on(name: string, args: Record<string, unknown>, lender: Crit) {
    const events: Array<{ type: string; criteria?: Crit }> = []
    const result = await execTool(name, args, { state: seen, lenderId: null, criteria: lender, basket: [] }, (e: { type: string }) => events.push(e))
    return { result, applied: events.find((e) => e.type === 'apply_criteria')?.criteria }
  }
  const page = (lender: Crit) => filterLoans(lender, { loans: seen.allLoans, activePartners: seen.activePartners, atheistListProcessed: true }).length

  it('reads an imported list holding an unreadable entry as the page does', async () => {
    // Codex review of fe74044c: tags [{toString: null}, "#Animals"] threw in analyze_loans,
    // list_results and generate_rss_feed, while the page filtered to #Animals.
    const lender = { loan: { tags: [{ toString: null }, '#Animals'] }, partner: { direct: 'both' }, portfolio: {} } as unknown as Crit
    expect(page(lender)).toBe(1)
    expect((await on('analyze_loans', {}, lender)).result.count).toBe(1)
    expect((await on('list_results', {}, lender)).result.count).toBe(1)
    expect(String((await on('generate_rss_feed', {}, lender)).result.url)).toContain('%23Animals')
  })

  it('keeps an imported cap on results, so its figure is the one the page shows', async () => {
    // Codex review of fe74044c: analyze_loans dropped limit_results and called the uncapped
    // count exact, and the instructions send the lender to it for the reasons a count is low.
    const lender = { loan: { limit_results: 1 }, partner: { direct: 'both' }, portfolio: {} } as unknown as Crit
    expect(page(lender)).toBe(1)
    const { result } = await on('analyze_loans', {}, lender)
    expect(result.count).toBe(1)
    expect(JSON.stringify(result)).not.toContain('did NOT change')
    expect((await on('list_results', {}, lender)).result.count).toBe(1)
  })

  it('removes a repayment choice named on its own, and a list goes with its mode', async () => {
    // Codex review of fe74044c: remove ["Monthly"] left both repayment choices in place.
    const lender = { loan: { repayment_interval: 'Monthly, Irregularly', tags: '#Parent', tags_all_any_none: 'none' }, partner: { direct: 'both' }, portfolio: {} } as unknown as Crit
    const { applied } = await on('set_criteria', { remove: ['monthly', 'tags'] }, lender)
    expect(applied?.loan.repayment_interval).toBe('Irregularly')
    expect(applied?.loan).not.toHaveProperty('tags')
    expect(applied?.loan).not.toHaveProperty('tags_all_any_none')
  })
})

describe('the assistant reads partner filters and every range as the page does', () => {
  // Partner 10 holds social performance 1 and the A+ Team's secular score 4; partner 20 scores 2;
  // partner 30 has no A+ score, which passes either A+ range (RANGES_PASSING_UNRATED).
  const scoredPartners = [
    { id: 10, status: 'active', kl_regions: ['me'], kl_sp: [1], countries: [{ iso_code: 'JO' }], rating: 5, atheistScore: { secularRating: 4, socialRating: 4 } },
    { id: 20, status: 'active', kl_regions: ['me'], kl_sp: [], countries: [{ iso_code: 'JO' }], rating: 5, atheistScore: { secularRating: 2, socialRating: 2 } },
    { id: 30, status: 'active', kl_regions: ['me'], kl_sp: [], countries: [{ iso_code: 'JO' }], rating: 5 },
  ]
  const scored = {
    ...state,
    activePartners: scoredPartners,
    partners: scoredPartners,
    allLoans: [mkLoan({ id: 1, partner_id: 10 }), mkLoan({ id: 2, partner_id: 20 }), mkLoan({ id: 3, partner_id: 30 })],
  }
  async function on(name: string, args: Record<string, unknown>, lender: Crit) {
    const events: Array<{ type: string; criteria?: Crit; items?: Array<{ loanId: number }> }> = []
    const result = await execTool(name, args, { state: scored, lenderId: null, criteria: lender, basket: [] }, (e: { type: string }) => events.push(e))
    return { result, events }
  }
  const page = (lender: unknown) => filterLoans(lender, { loans: scored.allLoans, activePartners: scored.activePartners, atheistListProcessed: true }).map((l: { id: number }) => l.id)

  it('keeps a large social performance id the id it is', async () => {
    // Codex cross-examination of c7fa6831: the assistant wrote 1000000000000000000000 as
    // "1e+21", which the filter reads as id 1, so its count and every edit it applied matched
    // partner 10's loans where the page matched none.
    const lender = { loan: {}, partner: { direct: 'mfi', social_performance: '1000000000000000000000' }, portfolio: {} }
    expect(page(lender)).toEqual([])
    expect((await on('analyze_loans', {}, lender)).result.count).toBe(0)
    const { events } = await on('set_criteria', { remove: ['name'] }, lender)
    const applied = events.find((e) => e.type === 'apply_criteria')!.criteria!
    expect(page(applied)).toEqual([])
    expect(applied.partner.social_performance).toBe('1000000000000000000000')
  })

  it("applies the A+ Team's sliders, in its counts, a feed and a bulk add", async () => {
    // Codex cross-examination of c7fa6831: validateCriteria left secular_rating and social_rating
    // out, so the counts, a feed and a bulk add ran without them.
    for (const field of ['secular_rating', 'social_rating']) {
      const lender = { loan: {}, partner: { direct: 'mfi', [`${field}_min`]: 3 }, portfolio: {} }
      expect(page(lender)).toEqual([1, 3])
      expect((await on('analyze_loans', {}, lender)).result.count).toBe(2)
      expect((await on('list_results', {}, lender)).result.count).toBe(2)
      expect(decodeURIComponent(String((await on('generate_rss_feed', {}, lender)).result.url))).toContain(`"${field}_min":3`)
      const added = (await on('bulk_add_to_basket', {}, lender)).events.find((e) => e.type === 'bulk_add')!.items!
      expect(added.map((i) => i.loanId).sort()).toEqual([1, 3])
    }
  })

  it('keeps every range the filter applies', () => {
    // The ranges the assistant knew were a list of their own, which left the A+ sliders out.
    for (const group of ['loan', 'partner'] as const) {
      for (const field of group === 'loan' ? LOAN_RANGE_FIELDS : PARTNER_RANGE_FIELDS) {
        const kept = validateCriteria({ [group]: { [`${field}_min`]: 1, [`${field}_max`]: 2 } }, {})[group]
        expect([field, kept]).toEqual([field, INERT_FIELDS.includes(field) ? {} : { [`${field}_min`]: 1, [`${field}_max`]: 2 }])
      }
    }
  })

  it('searches partners by a name the model gave as something other than text', async () => {
    // The model's arguments are JSON too; a name String() refuses searched for nothing rather than failing.
    const { result } = await on('search_partners', { name: { toString: null } }, { loan: {}, partner: {}, portfolio: {} })
    expect(result.count).toBe(3)
  })

  it('edits a partner list it cannot read every entry of', async () => {
    // Codex cross-examination of c7fa6831: comparing the edit with partners [{toString: null}, 10]
    // threw in analyze_loans, list_results, generate_rss_feed and set_criteria.
    const lender = { loan: {}, partner: { direct: 'mfi', partners: [{ toString: null }, 10] }, portfolio: {} } as unknown as Crit
    const edit = { criteria: { partner: { partners: '20' } } }
    expect((await on('analyze_loans', edit, lender)).result.count).toBe(1)
    expect((await on('list_results', edit, lender)).result.count).toBe(1)
    expect(decodeURIComponent(String((await on('generate_rss_feed', edit, lender)).result.url))).toContain('"partners":"20"')
    const { events } = await on('set_criteria', edit, lender)
    expect(events.find((e) => e.type === 'apply_criteria')!.criteria!.partner.partners).toBe('20')
  })
})

describe('the assistant reads the lender’s search as the page does (Codex round 3)', () => {
  // Partner 10 works in Jordan and scores 4 with the A+ Team; partner 20 scores 2; loan 3 is Direct.
  const partners = [
    { id: 10, status: 'active', kl_regions: ['me'], kl_sp: [], countries: [{ iso_code: 'JO' }], rating: 5, atheistScore: { secularRating: 4, socialRating: 4 } },
    { id: 20, status: 'active', kl_regions: ['me'], kl_sp: [], countries: [{ iso_code: 'JO' }], rating: 5, atheistScore: { secularRating: 2, socialRating: 2 } },
  ]
  const loans = [mkLoan({ id: 1, partner_id: 10 }), mkLoan({ id: 2, partner_id: 20, sector: 'Retail' }), mkLoan({ id: 3 })]
  // A sector vocabulary of its own (a batch of its own, so the taxonomy is read from it).
  const optionsGz = gzipSync(JSON.stringify({ sectors: ['Services', 'Retail'], activities: [], themes: [], tags: [] }))
  const loaded = { ...state, batch: 13, optionsGz, activePartners: partners, partners, allLoans: loans }
  // The warm start publishes filterable loans before the A+ Team's scores are merged (klCore).
  const scoresLoading = { ...loaded, atheistListProcessed: false }
  async function on(st: unknown, name: string, args: Record<string, unknown>, lender: unknown) {
    const events: Array<{ type: string; criteria?: Crit; items?: unknown[] }> = []
    const result = await execTool(name, args, { state: st, lenderId: null, criteria: lender, basket: [] }, (e: { type: string }) => events.push(e))
    return { result, applied: events.find((e) => e.type === 'apply_criteria')?.criteria, events }
  }
  const page = (lender: unknown) => filterLoans(lender, { loans, activePartners: partners, atheistListProcessed: true }).map((l: { id: number }) => l.id)

  it('repeating a partner choice in another spelling leaves the search in Both', async () => {
    // Both values name the same partners as the filter reads them; only a change asks for MFI Only.
    const cases: Array<[unknown, unknown]> = [
      [1e21, '1000000000000000000000'],
      [[[{ toString: null }, 10], 20], '10,20'],
      ['10, 20, 10', [20, 10]],
    ]
    for (const [kept, repeated] of cases) {
      const lender = { loan: {}, partner: { direct: 'both', partners: kept }, portfolio: {} }
      const { applied } = await on(loaded, 'set_criteria', { criteria: { partner: { partners: repeated } } }, lender)
      expect([repeated, applied!.partner.direct]).toEqual([repeated, 'both'])
    }
    // A different partner is a request for partner filters.
    const lender = { loan: {}, partner: { direct: 'both', partners: '10' }, portfolio: {} }
    expect((await on(loaded, 'set_criteria', { criteria: { partner: { partners: '20' } } }, lender)).applied!.partner.direct).toBe('mfi')
  })

  it('keeps a partner id the model gives as a number in a list', async () => {
    // modelCriteria wrote [1e21] as "1e+21", which the filter reads as partner 1.
    const lender = { loan: {}, partner: { direct: 'mfi' }, portfolio: {} }
    const { applied } = await on(loaded, 'set_criteria', { criteria: { partner: { partners: [1e21] } } }, lender)
    expect(applied!.partner.partners).toBe('1000000000000000000000')
    expect(page(applied)).toEqual([])
  })

  it('gives no count for an A+ search before the scores are merged', async () => {
    // Until they are, the filter applies no A+ range, so a count would include every partner.
    const lender = { loan: {}, partner: { direct: 'mfi', secular_rating_min: 3 }, portfolio: {} }
    expect(page(lender)).toEqual([1])
    for (const name of ['analyze_loans', 'list_results']) {
      const { result } = await on(scoresLoading, name, {}, lender)
      expect([name, result.ready, result.count]).toEqual([name, false, undefined])
    }
    const bulk = await on(scoresLoading, 'bulk_add_to_basket', {}, lender)
    expect(bulk.events.some((e) => e.type === 'bulk_add')).toBe(false)
    const set = await on(scoresLoading, 'set_criteria', { criteria: { partner: { secular_rating_min: 3 } } }, { loan: {}, partner: { direct: 'mfi' }, portfolio: {} })
    expect(set.result.count ?? null).toBe(null)
    const found = await on(scoresLoading, 'search_partners', { partner: { secular_rating_min: 3 } }, lender)
    expect([found.result.ready, found.result.count]).toEqual([false, undefined])
    // With the scores merged, the same search is counted as the page counts it.
    expect((await on(loaded, 'analyze_loans', {}, lender)).result.count).toBe(1)
    expect((await on(loaded, 'search_partners', { partner: { secular_rating_min: 3 } }, lender)).result.count).toBe(1)
    // A search with no A+ range is counted while the scores load.
    expect((await on(scoresLoading, 'analyze_loans', {}, { loan: { sector: 'Retail' }, partner: {}, portfolio: {} })).result.count).toBe(1)
  })

  it('counts a stored partner-country list, an All and a value outside the vocabulary as the page does', async () => {
    // validateCriteria held the lender's search to the model's rules: it dropped the partner-country
    // list, turned All into Any and dropped a value outside the loaded vocabulary.
    const searches = [
      { loan: {}, partner: { direct: 'mfi', country_code: 'PH' }, portfolio: {} },
      { loan: {}, partner: { direct: 'mfi', country_code: 'PH', country_code_all_any_none: 'garbage' }, portfolio: {} },
      { loan: {}, partner: { direct: 'mfi', country_code: 'JO,PH', country_code_all_any_none: 'all' }, portfolio: {} },
      { loan: { sector: 'Services,Retail', sector_all_any_none: 'all' }, partner: {}, portfolio: {} },
      { loan: { sector: 'Nonsense' }, partner: {}, portfolio: {} },
    ]
    for (const lender of searches) {
      expect([lender, page(lender)]).toEqual([lender, []])
      const analyzed = (await on(loaded, 'analyze_loans', {}, lender)).result
      // Asked about the search in force, it reports on that search, not a preview of another.
      expect([lender, analyzed.count, analyzed.applied_to_search]).toEqual([lender, 0, true])
      expect([lender, (await on(loaded, 'list_results', {}, lender)).result.count]).toEqual([lender, 0])
      expect([lender, (await on(loaded, 'bulk_add_to_basket', {}, lender)).events.some((e) => e.type === 'bulk_add')]).toEqual([lender, false])
    }
    // A feed of the search carries the partner-country list the page applies.
    const feed = decodeURIComponent(String((await on(loaded, 'generate_rss_feed', {}, searches[0])).result.url))
    expect(feed).toContain('"country_code":"PH"')
    // A loan list under a mode the filter does not know applies nothing, on the page and here.
    const unknownMode = { loan: { sector: 'Retail', sector_all_any_none: 'garbage' }, partner: {}, portfolio: {} }
    expect(page(unknownMode)).toEqual([1, 2, 3])
    expect((await on(loaded, 'analyze_loans', {}, unknownMode)).result.count).toBe(3)
    // The partner-country list under an unknown mode is applied as Any, as the page applies it.
    const anyMode = { loan: {}, partner: { direct: 'mfi', country_code: 'JO', country_code_all_any_none: 'garbage' }, portfolio: {} }
    expect(page(anyMode)).toEqual([1, 2])
    expect((await on(loaded, 'analyze_loans', {}, anyMode)).result.count).toBe(2)
  })

  it('reads the lender’s lists as they are and holds the model’s to the vocabulary', () => {
    const vocab = { sectors: ['Retail'] }
    expect(validateCriteria({ loan: { sector: 'Nonsense' } }, vocab, { lender: true }).loan.sector).toBe('Nonsense')
    expect(validateCriteria({ loan: { sector: 'Nonsense' } }, vocab).loan.sector).toBeUndefined()
  })

  it('still holds the model’s own edits to the vocabulary and to Any on a single-value field', async () => {
    const { applied } = await on(loaded, 'set_criteria', { criteria: { loan: { sector: 'Nonsense,Retail', sector_all_any_none: 'all' } } }, { loan: {}, partner: {}, portfolio: {} })
    expect([applied!.loan.sector, applied!.loan.sector_all_any_none]).toEqual(['Retail', 'any'])
  })
})

describe('the assistant reads the lender’s search as the page does (Codex round 4)', () => {
  // Partner 10 scores 4 with the A+ Team and partner 20 scores 2; loan 3 is Direct.
  const partners = [
    { id: 10, status: 'active', kl_regions: ['me'], kl_sp: [], countries: [{ iso_code: 'JO' }], rating: 5, atheistScore: { secularRating: 4, socialRating: 4 } },
    { id: 20, status: 'active', kl_regions: ['me'], kl_sp: [], countries: [{ iso_code: 'JO' }], rating: 5, atheistScore: { secularRating: 2, socialRating: 2 } },
  ]
  const loans = [
    mkLoan({ id: 1, partner_id: 10 }),
    mkLoan({ id: 2, partner_id: 20, sector: 'Retail', terms: { repayment_interval: 'irregular' } }),
    mkLoan({ id: 3 }),
  ]
  const optionsGz = gzipSync(JSON.stringify({ sectors: ['Services', 'Retail'], activities: [], themes: [], tags: [] }))
  const loaded = { ...state, batch: 14, optionsGz, activePartners: partners, partners, allLoans: loans }
  const scoresLoading = { ...loaded, atheistListProcessed: false }
  async function on(st: unknown, name: string, args: Record<string, unknown>, lender: unknown) {
    const events: Array<{ type: string; criteria?: Crit }> = []
    const result = await execTool(name, args, { state: st, lenderId: null, criteria: lender, basket: [] }, (e: { type: string }) => events.push(e))
    return { result, applied: events.find((e) => e.type === 'apply_criteria')?.criteria }
  }
  const page = (lender: unknown) => filterLoans(lender, { loans, activePartners: partners, atheistListProcessed: true }).map((l: { id: number }) => l.id)
  // A value nested more deeply than JSON.stringify writes (it throws a RangeError at 10,000 levels).
  const deep = (inner: unknown) => {
    let d = inner
    for (let i = 0; i < 12_000; i++) d = { a: d }
    return d
  }

  it('keeps a mode and an A+ bound beside a mode key that is not a list’s', async () => {
    // The lender cleanup read direct_all_any_none and secular_rating_min_all_any_none as list
    // modes, and dropped Direct Only's MFI side and the A+ bound with them.
    const lender = {
      loan: {},
      partner: { direct: 'mfi', direct_all_any_none: {}, secular_rating_min: 3, secular_rating_min_all_any_none: 'garbage' },
      portfolio: {},
    }
    expect(page(lender)).toEqual([1])
    expect((await on(loaded, 'analyze_loans', {}, lender)).result.count).toBe(1)
    expect((await on(loaded, 'list_results', {}, lender)).result.count).toBe(1)
  })

  it('counts an edit that clears the only A+ bound while the scores load', async () => {
    // The search after the edit has no A+ range, so it is counted; the one before it is not.
    const lender = { loan: {}, partner: { direct: 'mfi', secular_rating_min: 3 }, portfolio: {} }
    const { result, applied } = await on(scoresLoading, 'set_criteria', { criteria: { partner: { secular_rating_min: '' } } }, lender)
    expect(page(applied)).toEqual([1, 2])
    expect([result.count, result.countBefore]).toEqual([2, null])
  })

  it('reads a yes/no partner filter as the filter does when it compares the lender’s with the model’s', async () => {
    // ["true"] is not a value the filter applies (threeStateSet), so "true" from the model is a
    // request for a partner filter, and the search moves to MFI Only.
    const kept = { loan: {}, partner: { direct: 'both', charges_fees_and_interest: ['true'] }, portfolio: {} }
    const asked = await on(loaded, 'set_criteria', { criteria: { partner: { charges_fees_and_interest: 'true' } } }, kept)
    expect(asked.applied!.partner.direct).toBe('mfi')
    // Repeating the value the lender kept in Both is no request.
    const same = { loan: {}, partner: { direct: 'both', charges_fees_and_interest: 'true' }, portfolio: {} }
    const repeated = await on(loaded, 'set_criteria', { criteria: { partner: { charges_fees_and_interest: 'true' } } }, same)
    expect(repeated.applied!.partner.direct).toBe('both')
  })

  it('reads a group a cap does not know, nested too deeply to write, as a group that limits nothing', async () => {
    // criteriaSignature, the feed and the prompt wrote the group as JSON and threw.
    const lender = { loan: { limit_to: { enabled: true, count: 1, limit_by: deep('Country') } }, partner: {}, portfolio: {} }
    expect(page(lender)).toEqual([1, 2, 3])
    const analyzed = (await on(loaded, 'analyze_loans', {}, lender)).result
    expect([analyzed.count, analyzed.applied_to_search]).toEqual([3, true])
    const feed = decodeURIComponent(String((await on(loaded, 'generate_rss_feed', {}, lender)).result.url))
    expect(feed).toContain('"limit_to":{"enabled":true,"count":1,"limit_by":""}')
    const prompt = buildSystemPrompt(loaded, null, lender)
    expect(prompt).toContain('Current criteria: {"loan":{"limit_to":{"enabled":true,"count":1,"limit_by":""}}')
    // A search that can be written is shown as the browser sent it.
    const plain = { loan: { sector: 'Retail', limit_to: { enabled: true, count: 1, limit_by: 'Nowhere' } }, partner: {}, portfolio: {} }
    expect(buildSystemPrompt(loaded, null, plain)).toContain(`Current criteria: ${JSON.stringify(plain)}`)
  })

  it('reports on the search in force when the model gives its lists in another order', async () => {
    // The lists are sets to the filter; criteriaSignature compared them as text.
    const lender = { loan: { sector: 'Services,Retail', repayment_interval: 'monthly,irregular' }, partner: {}, portfolio: {} }
    const analyzed = (await on(loaded, 'analyze_loans', { criteria: { loan: { sector: 'Retail,Services', repayment_interval: 'irregular,monthly' } } }, lender)).result
    expect([analyzed.count, analyzed.applied_to_search]).toEqual([3, true])
    // A different list is a preview of another search.
    const other = (await on(loaded, 'analyze_loans', { criteria: { loan: { sector: 'Retail' } } }, lender)).result
    expect([other.count, other.applied_to_search]).toEqual([1, false])
  })

  it('reports on the search in force when the model writes out the mode a list has by default (Codex round 5)', async () => {
    const lender = { loan: { sector: 'Services,Retail' }, partner: {}, portfolio: {} }
    const analyzed = (await on(loaded, 'analyze_loans', { criteria: { loan: { sector: 'Retail,Services', sector_all_any_none: 'any' } } }, lender)).result
    expect([analyzed.count, analyzed.applied_to_search]).toEqual([3, true])
    // Another mode is another search.
    const all = (await on(loaded, 'analyze_loans', { criteria: { loan: { sector: 'Retail,Services', sector_all_any_none: 'none' } } }, lender)).result
    expect([all.count, all.applied_to_search]).toEqual([0, false])
    // A mode with no list to apply it to applies nothing: the same search.
    const modeOnly = (await on(loaded, 'analyze_loans', { criteria: { loan: { sector: 'Retail,Services', tags_all_any_none: 'none' } } }, lender)).result
    expect([modeOnly.count, modeOnly.applied_to_search]).toEqual([3, true])
  })

  it('sends the page an edit of a search holding a value nested too deeply to write (Codex round 5)', async () => {
    // set_criteria changed its criteria and then threw writing the apply_criteria event, so the
    // page never received the edit.
    const lender = { loan: { limit_to: { enabled: true, count: 1, limit_by: deep('Sector') } }, partner: {}, portfolio: {} }
    const { applied } = await on(loaded, 'set_criteria', { criteria: { loan: { sector: 'Retail' } } }, lender)
    expect(() => JSON.stringify(applied)).not.toThrow()
    expect(applied!.loan).toEqual({ sector: 'Retail', limit_to: { enabled: true, count: 1, limit_by: '' } })
    expect(page(applied)).toEqual(page({ loan: { sector: 'Retail', limit_to: lender.loan.limit_to }, partner: {}, portfolio: {} }))
  })
})
