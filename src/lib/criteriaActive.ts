import { PORTFOLIO_BALANCERS, type Criteria, type BalancerConfig } from '../types'
import en from '../i18n/locales/en'
import { activeFilterIds, loanSearchTerms, entryTexts, limitToCount, listEntries, listModeOf, partnerIdTexts, rangeBound as bound, resolvePartnerMode, resultsCap, socialPerformanceIdTexts } from '../../server/loanFilter.mjs'
import { withBorrowerRegion, FIELD_GROUP, LOAN_TEXT_FIELDS, LOAN_RANGE_FIELDS, PARTNER_RANGE_FIELDS } from '../../server/criteriaFields.mjs'

export { listModeOf }
import { PARTNER_SLIDERS } from './sliderConfig'

// `limit_by`'s VALUE ('Partner' / 'Country' / 'Sector' / 'Activity') is persisted
// criteria data and must stay exactly as-is; this maps it to the catalog key
// for its DISPLAY label. Shared with CriteriaTabs' LimitResultRow so the two
// can't drift.
export const LIMIT_BY_LABEL_KEY: Record<string, string> = {
  Partner: 'partner_2', Country: 'country_2', Sector: 'sector_2', Activity: 'activity_2',
}

/**
 * One active filter the user can remove with a single click. `without` returns a
 * NEW Criteria with this filter dropped, so the caller can both preview the
 * resulting count (filter on it) and apply it (setCriteria).
 */
export interface ActiveCrit {
  id: string
  /** Translation key. May be parameterized (see labelParams). */
  label: string
  /**
   * Params for a parameterized `label` (e.g. "Limit to {count} per {group}").
   * String params are themselves translation keys — the renderer translates them.
   */
  labelParams?: Record<string, string | number>
  value: string
  /**
   * How the listed values combine. Without this the summary cannot tell an
   * INCLUDE filter from an EXCLUDE one: "Sector: Retail" rendered identically
   * whether the user was filtering TO Retail or hiding it.
   */
  modifier?: 'all' | 'any' | 'none'
  /** A range's bounds, for a filter that is one; null is an end left open. */
  range?: { min: number | null; max: number | null }
  without: (c: Criteria) => Criteria
}

/**
 * 'none' (exclude) and 'all' (must have every value) change what the filter MEANS.
 * A list with no mode of its own combines as the filter reads it (listModeDefault):
 * tags, themes and social performance need every value. 'all' says something only
 * for two values or more; of one value, all and any are the same filter.
 */
function modifierOf(field: string, raw: unknown, count: number): 'all' | 'none' | undefined {
  const m = listModeOf(field, raw)
  if (m === 'none') return 'none'
  return m === 'all' && count > 1 ? 'all' : undefined
}

const listCount = (v: unknown) => listEntries(v).length

/**
 * The entries a partner list applies, as the partner tester reads them: partner and social
 * performance ids that read as numbers, in digits (partnerIdTexts, socialPerformanceIdTexts), and the list's
 * entries for the rest (listEntries). A chip names these and counts them for "All", and the
 * Partner tab's dropdowns show them, so both say what the filter applies.
 */
export function partnerTerms(k: string, v: unknown): string[] {
  if (k === 'partners') return partnerIdTexts(v)
  if (k === 'social_performance') return socialPerformanceIdTexts(v)
  return listEntries(v)
}

// Values are catalog keys (src/i18n/locales/en.ts), rendered via t(label).
// Every field of the registry (server/criteriaFields.mjs) has a label here or in
// PARTNER_SLIDERS; describeCriteria.test.ts fails for one that has none.
const LOAN_MULTI: Record<string, string> = {
  sector: 'sector_2',
  activity: 'activity_2',
  region: 'region_2',
  country_code: 'country_2',
  themes: 'theme',
  tags: 'tag',
}
const LOAN_RANGE: Record<string, string> = {
  age: 'age',
  percent_female: 'percent_women',
  still_needed: 'still_needed_dollar',
  loan_amount: 'loan_amount_dollar',
  repaid_in: 'repaid_mo',
  borrower_count: 'borrowers',
  percent_funded: 'percent_funded',
  expiring_in_days: 'expiring_days',
  disbursal_in_days: 'disbursal_days',
  dollars_per_hour: 'dollar_hour',
}
const LOAN_SINGLE: Record<string, string> = {
  bonus_credit_eligibility: 'bonus_credit',
  repayment_interval: 'repayment',
  currency_exchange_loss_liability: 'currency_loss',
}
const PARTNER_FIELD: Record<string, string> = {
  social_performance: 'social_performance',
  religion: 'religion',
  partners: 'field_partner',
  charges_fees_and_interest: 'charges_fees',
}
// The value shown for the MFI/Direct mode is the ENGLISH label text, because the
// panel translates every value by its English text (translateData).
const MODE_VALUE: Record<string, string> = { mfi: en.mfi_only, direct: en.direct_only }

function clone(c: Criteria): Criteria {
  return {
    loan: { ...c.loan },
    partner: { ...c.partner },
    portfolio: { ...c.portfolio },
  }
}

// A value that cannot be read as text (an object whose toString throws) shows as nothing
// rather than breaking every chip; a list leaves such entries out (entryTexts).
function fmt(v: unknown): string {
  if (Array.isArray(v)) return entryTexts(v).join(', ')
  try {
    return String(v)
  } catch {
    return ''
  }
}

/** Enumerate the filters currently constraining the search, most-specific first. */
export function activeCriteria(c: Criteria): ActiveCrit[] {
  c = withBorrowerRegion(c)
  const out: ActiveCrit[] = []
  // Which filters are in force is the filter module's rule (activeFilterIds), shared with
  // the assistant; this adds how each is shown and removed.
  const on = new Set(activeFilterIds(c))
  const loan = c.loan || {}
  const partner = c.partner || {}
  const portfolio = c.portfolio || {}

  // loan multi-selects
  for (const [k, label] of Object.entries(LOAN_MULTI)) {
    const v = loan[k]
    if (on.has(`loan.${k}`)) {
      out.push({
        id: `loan.${k}`,
        label,
        value: listEntries(v).join(', '),
        modifier: modifierOf(k, loan[`${k}_all_any_none`], listCount(v)),
        without: (cc) => {
          const n = clone(withBorrowerRegion(cc))
          delete n.loan[k]
          delete n.loan[`${k}_all_any_none`]
          return n
        },
      })
    }
  }

  // loan ranges (group min/max into one removable filter)
  for (const base of LOAN_RANGE_FIELDS) {
    const min = bound(loan[`${base}_min`])
    const max = bound(loan[`${base}_max`])
    if (on.has(`loan.${base}`)) {
      out.push({
        id: `loan.${base}`,
        label: LOAN_RANGE[base] ?? base,
        value: `${min ?? '–'} – ${max ?? '–'}`,
        range: { min, max },
        without: (cc) => {
          const n = clone(cc)
          delete n.loan[`${base}_min`]
          delete n.loan[`${base}_max`]
          return n
        },
      })
    }
  }

  // loan singles + free text; repayment interval and currency loss are lists, named by the
  // entries the filter applies (listEntries), as the other lists are.
  for (const [k, label] of Object.entries(LOAN_SINGLE)) {
    const v = loan[k]
    if (on.has(`loan.${k}`)) {
      const value = k === 'bonus_credit_eligibility' ? fmt(v) : listEntries(v).join(', ')
      out.push({ id: `loan.${k}`, label, value, without: (cc) => { const n = clone(cc); delete n.loan[k]; return n } })
    }
  }
  for (const key of LOAN_TEXT_FIELDS) {
    const terms = loanSearchTerms(loan[key])
    if (terms.length === 0) continue

    const modeKey = `${key}_all_any_none`
    const mode = loan[modeKey]
    out.push({
      id: `loan.${key}`,
      label: key === 'name' ? 'name' : 'use_description_2',
      value: terms.join(', '),
      modifier: mode === 'any' ? 'any' : mode === 'none' ? 'none' : (terms.length > 1 ? 'all' : undefined),
      without: (cc) => {
        const next = clone(cc)
        delete next.loan[key]
        delete next.loan[modeKey]
        return next
      },
    })
  }

  // limit_to (diversification cap). The cap is user-set — read it as the filter does
  // (limitToCount: a whole number, at least 1), never assume 1. Unset, the group is
  // Partner, as the panel shows it; a group the filter does not know limits nothing.
  const lt = loan.limit_to as { enabled?: boolean; count?: number; limit_by?: string } | undefined
  const limitBy = lt?.limit_by ?? 'Partner'
  if (lt && on.has('loan.limit_to')) {
    out.push({
      id: 'loan.limit_to',
      label: 'limit_count_per_group',
      labelParams: { count: limitToCount(lt), group: LIMIT_BY_LABEL_KEY[limitBy] },
      value: 'on',
      without: (cc) => { const c2 = clone(cc); delete c2.loan.limit_to; return c2 },
    })
  }

  // A cap on the number of results: KivaLens sets it for its own searches, so a lender's
  // search has one only when it was imported with one. The filter keeps that many.
  // A whole number of at least 1, as the filter reads it; anything else caps nothing.
  if (on.has('loan.limit_results')) {
    const count = resultsCap(loan.limit_results) ?? 1
    out.push({
      id: 'loan.limit_results',
      label: count === 1 ? 'first_count_results_one' : 'first_count_results',
      labelParams: { count },
      value: 'on',
      without: (cc) => { const n = clone(cc); delete n.loan.limit_results; return n },
    })
  }

  // MFI or Direct. Both is no filter at all. MFI Only and Direct Only are, and
  // removing either means going back to Both — not deleting the value, which on a
  // search saved before the modes existed would resolve straight back to MFI Only.
  const mode = resolvePartnerMode(c)
  if (on.has('partner.direct')) {
    out.push({
      id: 'partner.direct',
      label: 'mfi_direct',
      value: MODE_VALUE[mode],
      without: (cc) => {
        const n = clone(cc)
        n.partner = { ...n.partner, direct: 'both' }
        return n
      },
    })
  }
  // Partner criteria apply only in MFI Only (activeFilterIds leaves them out elsewhere). In
  // Both and Direct Only they are kept but change nothing, so offering to remove one would
  // promise results it cannot give; balance by partner, below, follows the same rule.
  const partnerApplies = mode === 'mfi'

  // partner fields
  for (const [k, label] of Object.entries(PARTNER_FIELD)) {
    const v = partner[k]
    if (on.has(`partner.${k}`)) {
      const terms = FIELD_GROUP.has(`${k}_all_any_none`) ? partnerTerms(k, v) : null
      out.push({
        id: `partner.${k}`,
        label,
        value: terms ? terms.join(', ') : fmt(v),
        modifier: terms ? modifierOf(k, partner[`${k}_all_any_none`], terms.length) : undefined,
        without: (cc) => { const n = clone(cc); delete n.partner[k]; delete n.partner[`${k}_all_any_none`]; return n },
      })
    }
  }
  // The countries a partner works in: the Partners page's filter, which reaches a
  // search only in an imported one. The filter applies it in MFI Only, like the rest.
  const partnerCountries = partner.country_code
  if (on.has('partner.country_code')) {
    out.push({
      id: 'partner.country_code',
      // Not "Country", which is the borrower's: this is where the partner works.
      label: 'partner_countries',
      value: listEntries(partnerCountries).join(', '),
      modifier: modifierOf('country_code', partner.country_code_all_any_none, listCount(partnerCountries)),
      without: (cc) => { const n = clone(cc); delete n.partner.country_code; delete n.partner.country_code_all_any_none; return n },
    })
  }

  // partner ranges: the ones the filter applies, labelled as their sliders are.
  // An inert field (INERT_FIELDS) is carried but filters nothing, so it is not listed.
  for (const base of PARTNER_RANGE_FIELDS) {
    if (!on.has(`partner.${base}`)) continue
    const min = bound(partner[`${base}_min`])
    const max = bound(partner[`${base}_max`])
    out.push({ id: `partner.${base}`, label: PARTNER_SLIDERS[base]?.label ?? base, value: `${min ?? '–'} – ${max ?? '–'}`, range: { min, max }, without: (cc) => { const n = clone(cc); delete n.partner[`${base}_min`]; delete n.partner[`${base}_max`]; return n } })
  }

  // portfolio: exclude loans I funded
  if (portfolio.exclude_portfolio_loans === 'true') {
    out.push({ id: 'portfolio.exclude', label: 'exclude_loans_i_funded', value: 'on', without: (cc) => { const n = clone(cc); n.portfolio = { ...n.portfolio, exclude_portfolio_loans: 'false' }; return n } })
  }
  // portfolio balancers
  // In the Portfolio tab's order (PORTFOLIO_BALANCERS), so every list of them agrees.
  for (const pb of PORTFOLIO_BALANCERS) {
    const b = portfolio[pb] as BalancerConfig | undefined
    // Balance by partner is partner-side: kept but inert outside MFI Only.
    if (pb === 'pb_partner' && !partnerApplies) continue
    if (b && b.enabled) {
      out.push({ id: `portfolio.${pb}`, label: `balancer_${pb.replace('pb_', '')}`, value: 'on', without: (cc) => { const n = clone(cc); n.portfolio = { ...n.portfolio, [pb]: { ...b, enabled: false } }; return n } })
    }
  }

  return out
}
