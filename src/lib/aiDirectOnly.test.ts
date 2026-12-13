import { describe, expect, it } from 'vitest'
// A Direct loan has no field partner, so no partner criterion can find, widen or narrow a
// Direct Only search. On 2026-12-12 a lender asked "Are direct loans more risky", said yes to
// comparing them, and the assistant switched an MFI Only search with risk sliders to Direct
// Only. Nothing matched, so on "relax" it set the partner sliders to 0 and 100 (which applied
// to nothing, and wiped the lender's own settings), blamed "repayment and disbursal
// conditions" that were never set, and the lender found the loans by switching to Both by hand.
// Paul: "those two things don't go together ... that's not a valid way of handling that."
import { buildSystemPrompt, execTool } from '../../server/aiChat.mjs'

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

// Partner 10 passes the lender's risk sliders. Loans 1 and 2 are through it; loans 3 and 4
// are Direct (no partner_id), in Agriculture, which the lender's sector filter leaves out.
const state = {
  batch: 1,
  ready: true,
  rssReady: true,
  filterableLoans: true,
  optionsGz: null,
  atheistListProcessed: true,
  activePartners: [
    { id: 10, status: 'active', kl_regions: ['me'], kl_sp: [], countries: [{ iso_code: 'JO' }], rating: 4.5, delinquency_rate: 8, loans_at_risk_rate: 5, default_rate: 1 },
  ],
  allLoans: [
    mkLoan({ id: 1, partner_id: 10 }),
    mkLoan({ id: 2, partner_id: 10 }),
    mkLoan({ id: 3, sector: 'Agriculture', location: { country_code: 'US', country: 'United States' } }),
    mkLoan({ id: 4, sector: 'Agriculture', location: { country_code: 'US', country: 'United States' } }),
  ],
}

type Crit = { loan: Record<string, unknown>; partner: Record<string, unknown>; portfolio: Record<string, unknown> }
// The production lender's risk sliders, as the digest showed them.
const riskSliders = {
  partner_risk_rating_min: 3.5,
  partner_arrears_min: 6.3,
  partner_arrears_max: 13.9,
  loans_at_risk_rate_max: 10,
  partner_default_max: 4,
}
const lenderSearch = (direct: string): Crit => ({ loan: { sector: 'Services' }, partner: { direct, ...riskSliders }, portfolio: {} })
// The "relax" the assistant sent in Direct Only.
const relaxed = {
  partner_risk_rating_min: 0,
  partner_arrears_min: 0,
  partner_arrears_max: 100,
  loans_at_risk_rate_max: 100,
  partner_default_min: 0,
  partner_default_max: 100,
}

type Result = Record<string, unknown> & { note?: string; count?: number }
async function tool(name: string, args: Record<string, unknown>, lender: Crit) {
  const events: Array<{ type: string; criteria?: Crit }> = []
  const sctx = { state, lenderId: null, criteria: lender, basket: [] }
  const result = (await execTool(name, args, sctx, (e: { type: string }) => events.push(e))) as Result
  const applied = events.find((e) => e.type === 'apply_criteria')?.criteria
  return { result, applied, sctx }
}

describe('Direct Only: the assistant never treats partner criteria as a way to find Direct loans', () => {
  it('switching an MFI Only search with risk sliders to Direct Only says the sliders are not applied, and keeps them', async () => {
    const { result, applied } = await tool('set_criteria', { criteria: { partner: { direct: 'direct' } } }, lenderSearch('mfi'))
    expect(applied?.partner).toEqual({ direct: 'direct', ...riskSliders })
    expect(result.count).toBe(0)
    expect(result.partner_filters_not_applied).toEqual(
      expect.arrayContaining(['partner.partner_risk_rating', 'partner.partner_arrears', 'partner.loans_at_risk_rate', 'partner.partner_default']),
    )
    expect(result.note).toMatch(/no field partner/i)
    expect(result.note).toMatch(/did not (?:change|limit|affect) this count/i)
  })

  it('says the sliders stopped applying because of Direct Only, and does not offer them back there', async () => {
    const { result } = await tool('set_criteria', { criteria: { partner: { direct: 'direct' } } }, lenderSearch('mfi'))
    // Direct Only is a mode filter in force as MFI Only was, so only the sliders stopped applying.
    expect(result.note).toMatch(/It stopped applying partner\.partner_risk_rating, partner\.partner_arrears, partner\.loans_at_risk_rate, partner\.partner_default /)
    expect(result.note).toMatch(/stopped applying because Direct Only has no field partner to judge/)
    expect(result.note).not.toMatch(/say so and offer to put/)
  })

  it('still offers back a loan filter an edit dropped beside them, by name', async () => {
    const lender: Crit = { ...lenderSearch('mfi'), loan: { sector: 'Services', country_code: 'JO' } }
    const { result } = await tool('set_criteria', { criteria: { partner: { direct: 'direct' } }, remove: ['country_code'] }, lender)
    expect(result.note).toMatch(/say so and offer to put it back \(loan\.country_code\)\./)
    expect(result.note).toMatch(/partner\.partner_risk_rating, partner\.partner_arrears, partner\.loans_at_risk_rate, partner\.partner_default stopped applying because Direct Only/)
  })

  it('names what actually keeps every Direct loan out, and never a partner slider', async () => {
    const { result } = await tool('set_criteria', { criteria: { partner: { direct: 'direct' } } }, lenderSearch('mfi'))
    const limiting = result.limiting_filters as Array<{ filter: string; loans_without_it: number }>
    expect(limiting).toEqual([
      { filter: 'loan.sector', loans_without_it: 2 },
      { filter: 'partner.direct', loans_without_it: 2 },
    ])
    expect(limiting.some((l) => /partner_risk|arrears|default|loans_at_risk/.test(l.filter))).toBe(false)
    expect(result.note).toMatch(/loan\.sector/)
    expect(result.note).toMatch(/never (?:blame|name) a filter not (?:listed|named) here/i)
  })

  it('a "relax" of the partner sliders in Direct Only is not made, and the lender keeps theirs', async () => {
    const { result, applied } = await tool('set_criteria', { criteria: { partner: { direct: 'direct', ...relaxed } } }, lenderSearch('direct'))
    expect(applied?.partner).toEqual({ direct: 'direct', ...riskSliders })
    expect(result.partner_changes_not_made).toEqual(
      expect.arrayContaining(['partner_risk_rating_min', 'partner_arrears_min', 'partner_arrears_max', 'loans_at_risk_rate_max', 'partner_default_min', 'partner_default_max']),
    )
    expect(result.note).toMatch(/NOT made/)
    expect(result.note).toMatch(/Clear them/)
  })

  it('a loan change made beside the refused partner change still applies', async () => {
    const { result, applied } = await tool(
      'set_criteria',
      { criteria: { loan: { sector: 'Agriculture' }, partner: { direct: 'direct', partner_risk_rating_min: 0 } } },
      lenderSearch('direct'),
    )
    expect(applied?.loan.sector).toBe('Agriculture')
    expect(applied?.partner).toEqual({ direct: 'direct', ...riskSliders })
    expect(result.count).toBe(2)
  })

  it('removing a partner slider in Direct Only is not made either', async () => {
    const { result, applied } = await tool('set_criteria', { remove: ['partner_risk_rating_min'] }, lenderSearch('direct'))
    expect(applied?.partner).toEqual({ direct: 'direct', ...riskSliders })
    expect(result.partner_changes_not_made).toEqual(['partner_risk_rating_min'])
  })

  it('a wholesale replace in Direct Only keeps the lender\'s partner values', async () => {
    const { applied } = await tool('set_criteria', { criteria: { loan: { sector: 'Agriculture' }, partner: { direct: 'direct' } }, replace: true }, lenderSearch('mfi'))
    expect(applied?.partner).toEqual({ direct: 'direct', ...riskSliders })
    expect(applied?.loan).toEqual({ sector: 'Agriculture' })
  })

  it('balance by partner is not turned on in Direct Only', async () => {
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 10, allactive: 'all' }
    const { result, applied } = await tool('set_criteria', { criteria: { partner: { direct: 'direct' }, portfolio: { pb_partner: pb } } }, lenderSearch('direct'))
    expect(applied?.portfolio.pb_partner).toBeUndefined()
    expect(result.partner_changes_not_made).toEqual(['portfolio.pb_partner'])
  })

  it('repeating the lender\'s own values back reports no change refused', async () => {
    const { result } = await tool('set_criteria', { criteria: { partner: { direct: 'direct', partner_risk_rating_min: '3.5' } } }, lenderSearch('direct'))
    expect(result.partner_changes_not_made).toBeUndefined()
  })

  it('a preview of relaxed sliders in Direct Only counts the search the lender has, and asks nothing to be applied', async () => {
    const { result } = await tool('analyze_loans', { criteria: { partner: { direct: 'direct', ...relaxed } } }, lenderSearch('direct'))
    expect(result.count).toBe(0)
    expect(result.applied_to_search).toBe(true)
    expect(result.partner_changes_not_made).toEqual(expect.arrayContaining(['partner_risk_rating_min']))
    expect(result.limiting_filters).toEqual([
      { filter: 'loan.sector', loans_without_it: 2 },
      { filter: 'partner.direct', loans_without_it: 2 },
    ])
  })

  it('a list in Direct Only says its partner values are not applied', async () => {
    const { result } = await tool('list_results', { criteria: { partner: relaxed } }, lenderSearch('direct'))
    // A partner change without Direct Only asks for partner filters, which is MFI Only (the
    // rule for every mode): the two MFI loans pass the relaxed sliders.
    expect(result.count).toBe(2)
    const { result: kept } = await tool('list_results', {}, lenderSearch('direct'))
    expect(kept.count).toBe(0)
    expect(kept.partner_filters_not_applied).toEqual(expect.arrayContaining(['partner.partner_risk_rating']))
    expect(kept.limiting_filters).toEqual([
      { filter: 'loan.sector', loans_without_it: 2 },
      { filter: 'partner.direct', loans_without_it: 2 },
    ])
  })

  it('in MFI Only the partner sliders apply, so a search they empty names them', async () => {
    const strict: Crit = { loan: {}, partner: { direct: 'mfi', partner_risk_rating_min: 5 }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { partner: { partner_default_max: 4 } } }, strict)
    expect(result.count).toBe(0)
    expect(result.partner_filters_not_applied).toBeUndefined()
    expect(result.limiting_filters).toEqual([
      { filter: 'partner.direct', loans_without_it: 4 },
      { filter: 'partner.partner_risk_rating', loans_without_it: 2 },
    ])
  })

  it('when no single filter lets a loan through, it says several together exclude every loan', async () => {
    const both: Crit = { loan: { sector: 'Retail', country_code: 'PE' }, partner: { direct: 'both' }, portfolio: {} }
    const { result } = await tool('set_criteria', { criteria: { loan: { sector: 'Retail' } } }, both)
    expect(result.count).toBe(0)
    expect(result.limiting_filters).toEqual([])
    expect(result.note).toMatch(/several filters together/i)
  })

  it('a search that matches gets no diagnosis', async () => {
    const { result } = await tool('set_criteria', { criteria: { partner: { direct: 'mfi' } } }, lenderSearch('both'))
    expect(result.count).toBe(2)
    expect(result.limiting_filters).toBeUndefined()
  })
})

describe('the standing instructions keep Direct loans and partner criteria apart', () => {
  const prompt = (c: Crit) => buildSystemPrompt(state, null, c, { shown: 0, total: 4, page: 'the Search page', basket: [], savedSearches: [] })

  it('says partner criteria never find, widen or narrow Direct loans, and the tool result names what limits a search', () => {
    const text = prompt(lenderSearch('both'))
    expect(text).toMatch(/NEVER set, change, relax or remove a partner criterion to find, widen or narrow Direct loans/)
    expect(text).toMatch(/limiting_filters/)
  })

  it('gives Direct loans no partner risk figures and no default claims', () => {
    const text = prompt(lenderSearch('both'))
    expect(text).toMatch(/A Direct loan has no star rating, delinquency, default rate or loans at risk/)
    expect(text).toMatch(/never offer to compare the risk ratings of Direct and MFI loans/i)
    expect(text).toMatch(/never say Direct loans default more/i)
  })

  it('tells the assistant which partner filters its current Direct Only search holds but does not apply', () => {
    const text = prompt(lenderSearch('direct'))
    expect(text).toMatch(/Partner mode is Direct Only/)
    expect(text).toMatch(/partner\.partner_risk_rating/)
    expect(prompt(lenderSearch('mfi'))).not.toMatch(/Partner mode is Direct Only/)
  })
})
