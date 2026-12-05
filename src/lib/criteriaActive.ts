import { PORTFOLIO_BALANCERS, type Criteria, type BalancerConfig } from '../types'
import en from '../i18n/locales/en'
import { limitToCount, resolvePartnerMode } from '../../server/loanFilter.mjs'
import { FIELD_GROUP, INERT_FIELDS, LIMIT_BY_VALUES, LOAN_RANGE_FIELDS, PARTNER_RANGE_FIELDS, listModeDefault } from '../../server/criteriaFields.mjs'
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
  modifier?: 'all' | 'none'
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

/**
 * A list's mode as the filter reads it (addAnyAllNoneTester): no mode of its own (or
 * any other empty value) is the default, and otherwise only these three words; with
 * anything else, a list or a number included, the filter applies nothing (null).
 */
export function listModeOf(field: string, raw: unknown): 'any' | 'all' | 'none' | null {
  if (!raw) return listModeDefault(field)
  return raw === 'any' || raw === 'all' || raw === 'none' ? raw : null
}

/** A list's values as the filter reads them: text, or a list of them, with something in it. */
const listHasValues = (v: unknown) => (typeof v === 'string' && v.trim() !== '') || (Array.isArray(v) && v.length > 0)

const listCount = (v: unknown) => (Array.isArray(v) ? v.length : String(v ?? '').split(',').filter((p) => p.trim()).length)

/** A range bound as the filter reads it; an absent or empty one leaves that end open. */
function bound(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// Values are catalog keys (src/i18n/locales/en.ts), rendered via t(label).
// Every field of the registry (server/criteriaFields.mjs) has a label here or in
// PARTNER_SLIDERS; describeCriteria.test.ts fails for one that has none.
const LOAN_MULTI: Record<string, string> = {
  sector: 'sector_2',
  activity: 'activity_2',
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
  region: 'region_2',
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

function fmt(v: unknown): string {
  if (Array.isArray(v)) return v.join(', ')
  return String(v)
}

/** Enumerate the filters currently constraining the search, most-specific first. */
export function activeCriteria(c: Criteria): ActiveCrit[] {
  const out: ActiveCrit[] = []
  const loan = c.loan || {}
  const partner = c.partner || {}
  const portfolio = c.portfolio || {}

  // loan multi-selects
  for (const [k, label] of Object.entries(LOAN_MULTI)) {
    const v = loan[k]
    if (listHasValues(v) && listModeOf(k, loan[`${k}_all_any_none`]) !== null) {
      out.push({
        id: `loan.${k}`,
        label,
        value: fmt(Array.isArray(v) ? v : String(v).split(',')),
        modifier: modifierOf(k, loan[`${k}_all_any_none`], listCount(v)),
        without: (cc) => {
          const n = clone(cc)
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
    if (min != null || max != null) {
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

  // loan singles + free text
  for (const [k, label] of Object.entries(LOAN_SINGLE)) {
    const v = loan[k]
    if (v != null && v !== '') {
      out.push({ id: `loan.${k}`, label, value: fmt(v), without: (cc) => { const n = clone(cc); delete n.loan[k]; return n } })
    }
  }
  for (const k of ['name', 'use']) {
    const v = loan[k]
    if (typeof v === 'string' && v.trim()) {
      out.push({ id: `loan.${k}`, label: k === 'name' ? 'name' : 'use_description_2', value: v, without: (cc) => { const n = clone(cc); delete n.loan[k]; return n } })
    }
  }

  // limit_to (diversification cap). The cap is user-set — read it as the filter does
  // (limitToCount: a whole number, at least 1), never assume 1. Unset, the group is
  // Partner, as the panel shows it; a group the filter does not know limits nothing.
  const lt = loan.limit_to as { enabled?: boolean; count?: number; limit_by?: string } | undefined
  const limitBy = lt?.limit_by ?? 'Partner'
  if (lt && lt.enabled && LIMIT_BY_VALUES.includes(limitBy)) {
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
  const limitResults = Number(loan.limit_results)
  if (loan.limit_results != null && loan.limit_results !== '' && Number.isFinite(limitResults) && limitResults >= 1) {
    const count = Math.floor(limitResults)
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
  if (mode !== 'both') {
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
  // Partner criteria apply only in MFI Only. In Both and Direct Only they are kept
  // but change nothing, so offering to remove one would promise results it cannot give.
  const partnerApplies = mode === 'mfi'

  // partner fields
  for (const [k, label] of Object.entries(PARTNER_FIELD)) {
    if (!partnerApplies) break
    const v = partner[k]
    // A list (partners, regions, social performance, religion) filters only with values
    // the filter reads and a mode it knows; social performance is read from text only.
    const isList = FIELD_GROUP.get(`${k}_all_any_none`) === 'partner'
    const applies = !isList
      ? v != null && v !== ''
      : (k === 'social_performance' ? typeof v === 'string' && v.trim() !== '' : listHasValues(v)) &&
        listModeOf(k, partner[`${k}_all_any_none`]) !== null
    if (applies) {
      out.push({ id: `partner.${k}`, label, value: fmt(v), modifier: modifierOf(k, partner[`${k}_all_any_none`], listCount(v)), without: (cc) => { const n = clone(cc); delete n.partner[k]; delete n.partner[`${k}_all_any_none`]; return n } })
    }
  }
  // The countries a partner works in: the Partners page's filter, which reaches a
  // search only in an imported one. The filter applies it in MFI Only, like the rest.
  const partnerCountries = partner.country_code
  if (partnerApplies && typeof partnerCountries === 'string' && partnerCountries.trim()) {
    out.push({
      id: 'partner.country_code',
      // Not "Country", which is the borrower's: this is where the partner works.
      label: 'partner_countries',
      value: partnerCountries.split(',').join(', '),
      modifier: modifierOf('country_code', partner.country_code_all_any_none, listCount(partnerCountries)),
      without: (cc) => { const n = clone(cc); delete n.partner.country_code; delete n.partner.country_code_all_any_none; return n },
    })
  }

  // partner ranges: the ones the filter applies, labelled as their sliders are.
  // An inert field (INERT_FIELDS) is carried but filters nothing, so it is not listed.
  for (const base of partnerApplies ? PARTNER_RANGE_FIELDS : []) {
    if (INERT_FIELDS.includes(base)) continue
    const min = bound(partner[`${base}_min`])
    const max = bound(partner[`${base}_max`])
    // Match the loan-range guard: a present-but-empty bound is not a filter.
    if (min == null && max == null) continue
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
