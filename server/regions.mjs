// Kiva country records grouped by their exact region names (partners, 2026-12-26).
// A country can have Direct loans and no listed partner. Kiva GraphQL's
// loan.geocode.country.region confirms North America for both PR and US.
// GN (Guinea) is also in the country menu but absent from that catalog.
// Keep these defaults for incomplete catalogs. Current country records take precedence.
const regions = [
  ['na', 'North America', 'CA DO HT MX PR US VC'],
  ['ca', 'Central America', 'BZ CR GT HN NI PA SV'],
  ['sa', 'South America', 'BO BR CL CO EC PE PY SR'],
  ['af', 'Africa', 'BF BI BJ CD CG CI CM EG GH GN KE LR LS MG ML MR MW MZ NA NE NG RW SL SN SO SS TD TG TZ UG ZA ZM ZW'],
  ['as', 'Asia', 'AF AZ BD BT CN ID IN JP KG KH KR KZ LA LK MM MN NP PH PK SG TH TJ UZ VN'],
  ['me', 'Middle East', 'GZ IL IQ JO LB PS TR YE'],
  ['ee', 'Eastern Europe', 'AL AM BA BG GE MD UA XK'],
  ['oc', 'Oceania', 'AU FJ NZ PG SB TL TO VU WS'],
  ['we', 'Western Europe', ''],
  ['an', 'Antarctica', ''],
]

// Antarctica is a historical partner code, outside the Search choices.
export const searchRegionCodes = regions.map(([code]) => code).filter(code => code !== 'an')
const codes = new Map(regions.map(([code, name]) => [name, code]))
const defaults = new Map()
for (const [, name, countries] of regions) {
  if (countries) for (const iso of countries.split(' ')) defaults.set(iso, name)
}

export const regionCode = name => codes.get(name)

// One region per borrower, independent of which other countries a partner serves.
// Search uses the short code. The portfolio balancer compares Kiva's English names.
export function borrowerRegions(partners = []) {
  const byCountry = new Map(defaults)
  for (const partner of partners) {
    for (const country of partner.countries ?? []) {
      if (country?.iso_code && country.region) byCountry.set(country.iso_code, country.region)
    }
  }
  const nameOf = loan => byCountry.get(loan.location?.country_code)
  return { nameOf, codeOf: loan => regionCode(nameOf(loan)) }
}
