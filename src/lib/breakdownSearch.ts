import type { Criteria, KivaLoan, Partner } from '../types'
import { regionCode, searchRegionCodes } from '../../server/regions.mjs'
import { countryCodeOf } from '../i18n/countryNames'
import { DIRECT_PARTNER_ID, type LendingBreakdown } from './lendingBreakdown'
import { partnerLoansSearch } from './partnerLoans'

// The search a Your Lending bar opens: today's fundraising loans of the kind the bar
// counts among the lender's past loans. Only the bar's own criterion is given; the
// caller starts it from Reset (freshThen), as every "show these loans" link does.

/** What the engine knows that turns a Kiva name into a search value. */
export interface BreakdownLookups {
  /** The ISO code of a country Kiva names in English. */
  countryCode: (name: string) => string | undefined
  /** The ISO codes of the countries Kiva puts in a region it names in English. */
  regionCountries: (name: string) => string[]
}

/**
 * The lookups as the filter's own region balancer reads them: a country is in the
 * region its field partners' country records give (loanFilter.mjs, pb_region). A
 * country's code is read from the loans that carry its name, then from the
 * platform's English country names, as the charts translate them.
 */
export function breakdownLookups(loans: readonly KivaLoan[], partners: readonly Partner[]): BreakdownLookups {
  const codeByName = new Map<string, string>()
  for (const loan of loans) {
    const { country, country_code: code } = loan.location ?? {}
    if (country && code && !codeByName.has(country)) codeByName.set(country, code)
  }
  const countriesByRegion = new Map<string, Set<string>>()
  for (const partner of partners) {
    for (const country of partner.countries ?? []) {
      if (!country?.iso_code || !country.region) continue
      const codes = countriesByRegion.get(country.region) ?? new Set<string>()
      codes.add(country.iso_code)
      countriesByRegion.set(country.region, codes)
    }
  }
  return {
    countryCode: (name) => codeByName.get(name) ?? countryCodeOf(name),
    regionCountries: (name) => [...(countriesByRegion.get(name) ?? [])].sort(),
  }
}

/**
 * The search for one bar, or null for a bar no search can match: an unspecified
 * gender, a country or region the lookups cannot name. `id` and `slice` are the
 * bar's slice as Kiva sent it: its id, and its English name (a partner's own name).
 *
 * Gender follows the chart's rule, the gender of most of a loan's borrowers, in
 * whole percents: women 51% or more, men 49% or less. A group with as many women
 * as men is Kiva's Unspecified, and no range can single it out. A group of 51 or
 * more borrowers won by one person falls between the two.
 */
export function breakdownSearch(sliceBy: LendingBreakdown, id: string, slice: string, lookups: BreakdownLookups): Criteria | null {
  const loan = (criteria: Record<string, unknown>): Criteria => ({ loan: criteria, partner: {}, portfolio: {} })
  switch (sliceBy) {
    case 'sector':
      return slice ? loan({ sector: slice }) : null
    case 'activity':
      return slice ? loan({ activity: slice }) : null
    case 'country': {
      const code = lookups.countryCode(slice)
      return code ? loan({ country_code: code }) : null
    }
    case 'region': {
      const region = regionCode(slice)
      if (region && searchRegionCodes.includes(region)) return loan({ region })
      // Kiva names one region after its countries ("Australia/New Zealand"), and no
      // partner lists a country in it: those countries are the region.
      const listed = lookups.regionCountries(slice)
      const named = slice.split('/').map((name) => lookups.countryCode(name.trim()))
      const codes = listed.length ? listed : named.every(Boolean) ? (named as string[]) : []
      return codes.length ? loan({ country_code: codes.join(',') }) : null
    }
    case 'gender':
      if (id === 'female') return loan({ percent_female_min: 51 })
      if (id === 'male') return loan({ percent_female_max: 49 })
      return null
    case 'partner': {
      if (id === DIRECT_PARTNER_ID) return { loan: {}, partner: { direct: 'direct' }, portfolio: {} }
      const partnerId = Number(id)
      return Number.isInteger(partnerId) && partnerId > 0 ? partnerLoansSearch(partnerId) : null
    }
  }
}
