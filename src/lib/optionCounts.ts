// What the dropdown graphs on Search count. Each loan is counted under the option
// VALUES it matches: the same strings the filter engine compares. It is never
// counted under a displayed label, because labels change with the language and a
// count keyed by a label silently vanishes wherever the two spellings differ.
import { borrowerRegions } from '../../server/regions.mjs'
import { cappedCount, cappedOptionCounts, resultCaps, type ResultCaps } from '../../server/loanFilter.mjs'
import type { Criteria, KivaLoan, Partner } from '../types'

export type PartnerOf = (loan: KivaLoan) => Partner | null | undefined

type Facet = (loan: KivaLoan, partnerOf: PartnerOf) => readonly unknown[]

// One entry per multi-select on the Search criteria tabs. Each mirrors the
// selector server/loanFilter.mjs tests that criterion with, so a count is the
// number of loans choosing that option alone would return.
const LOAN_FACETS: Record<string, Facet> = {
  country_code: (loan) => [loan.location?.country_code],
  sector: (loan) => [loan.sector],
  activity: (loan) => [loan.activity],
  themes: (loan) => loan.themes ?? [],
  tags: (loan) => loan.kls_tags ?? [],
  repayment_interval: (loan) => [loan.terms?.repayment_interval],
  currency_exchange_loss_liability: (loan) => [loan.terms?.loss_liability?.currency_exchange],
  partners: (loan) => [loan.partner_id],
  social_performance: (loan, partnerOf) => {
    const partner = partnerOf(loan)
    return partner?.kl_sp ?? (partner?.social_performance_strengths ?? []).map((strength) => strength.id)
  },
  religion: (loan, partnerOf) => {
    const partner = partnerOf(loan)
    return partner ? partner.normalizedReligions ?? ['Unknown'] : []
  },
}

/** Dropdown keys whose options are counted loan by loan. */
export const LOAN_FACET_KEYS = ['region', ...Object.keys(LOAN_FACETS)]

/**
 * option value -> number of loans choosing it would return, for the dropdown `key`;
 * null for a key that is not counted this way. `loans` are the loans that match
 * every other criterion, before the search's result caps; `caps` (resultCaps of the
 * search) then keep what the result list would keep ("Limit to N per ...", the
 * first N), so a count is the list's length, not the matches'. A loan with several
 * values (themes, tags) counts once under each.
 */
export function loanOptionCounts(
  loans: readonly KivaLoan[],
  key: string,
  partnerOf: PartnerOf,
  caps: ResultCaps | null = null,
  partners?: readonly Partner[],
): Record<string, number> | null {
  if (key === 'region') {
    const { codeOf } = borrowerRegions(partners)
    return cappedOptionCounts(loans, loan => {
      const code = codeOf(loan)
      return code ? [code] : []
    }, caps)
  }
  const facet = LOAN_FACETS[key]
  if (!facet) return null
  const optionsOf = (loan: KivaLoan) => {
    const options = new Set<string>()
    for (const value of facet(loan, partnerOf)) if (value != null && value !== '') options.add(String(value))
    return [...options]
  }
  return cappedOptionCounts(loans, optionsOf, caps)
}

/** A dropdown whose options are counted, as the Search panel names it. */
export interface CountedDropdown {
  group: 'loan' | 'partner'
  key: string
  /** The dropdown has an All mode (its Any / All / None switch offers All). */
  canAll?: boolean
}

/** The search engine as the dropdown counts reach it (KivaLoans on the page). */
export interface CountingSearch {
  /** The search as the result list runs it: tests, caps and sort. */
  filter: (criteria: Criteria) => readonly KivaLoan[]
  /** The loans the search's tests pass, before its result caps. */
  matching: (criteria: Criteria) => readonly KivaLoan[]
  partnerOf: PartnerOf
  activePartners?: readonly Partner[]
}

/**
 * Both ignores partner filters. MFI Only applies them. Compare the matches
 * before limits, since each choice fills its own limited list. The three
 * numbers beside the options still predict the lists after limits.
 */
export function partnerModeCounts(criteria: Criteria, search: Pick<CountingSearch, 'matching'>) {
  const matches = (direct: 'both' | 'mfi' | 'direct') =>
    search.matching({ ...criteria, partner: { ...criteria.partner, direct } })
  const both = matches('both')
  const mfi = matches('mfi')
  const direct = matches('direct')
  const totalMfi = both.length - direct.length
  const caps = resultCaps(criteria)
  return {
    counts: { both: cappedCount(both, caps), mfi: cappedCount(mfi, caps), direct: cappedCount(direct, caps) },
    totalMfi,
    excludedMfi: totalMfi - mfi.length,
  }
}

/**
 * What each option of a Search dropdown would return, keyed by option value. A
 * single-select runs the search with each option chosen. A multi-select leaves its
 * own selection out (in All mode it keeps it: an added option narrows the current
 * results) and counts every loan that matches the rest under its values, through
 * the search's result caps. `shown`, when given, is the result list of `criteria`
 * as it stands: with no caps it already holds what matches, so All mode reuses it.
 */
export function dropdownOptionCounts(
  criteria: Criteria,
  dropdown: CountedDropdown,
  search: CountingSearch,
  singleValues?: readonly string[],
  shown?: readonly KivaLoan[],
): Record<string, number> | null {
  const next: Criteria = {
    loan: { ...criteria.loan },
    partner: { ...criteria.partner },
    portfolio: { ...criteria.portfolio },
  }
  const group = next[dropdown.group] as Record<string, unknown>

  // A single-select has a handful of options and no "own selection left out"
  // question: each option's count is the search run with that option chosen.
  if (singleValues) {
    const counts: Record<string, number> = {}
    for (const value of singleValues) {
      group[dropdown.key] = value
      counts[value] = search.filter(next).length
    }
    return counts
  }

  const caps = resultCaps(next)
  const modeKey = `${dropdown.key}_all_any_none`
  const keepCurrent = group[modeKey] === 'all' || (!!dropdown.canAll && !group[modeKey])
  let loans: readonly KivaLoan[]
  if (keepCurrent) {
    loans = !caps && shown ? shown : search.matching(next)
  } else {
    delete group[dropdown.key]
    delete group[modeKey]
    loans = search.matching(next)
  }
  return loanOptionCounts(loans, dropdown.key, search.partnerOf, caps, search.activePartners)
}
