/**
 * criteriaFields.mjs — every field a search can carry, and which group it is in.
 *
 * One registry, three readers: the URL encoding (server/criteriaUrl.mjs), the
 * KivaLens Lite handoff validator (src/lib/searchPreset.ts), and the tests that
 * hold them to each other. A field added to the search and not added here is
 * simply not shareable — it will not reach a link, and a link cannot set it.
 *
 * Field names are unique across the three groups, so a URL names a field
 * directly and needs no group prefix.
 */

// Older saved searches, handoffs and JSON feeds stored Region on the partner.
// Move its modifier with it. An explicit borrower choice wins as a pair.
export function withBorrowerRegion(criteria) {
  const old = criteria?.partner
  if (!old || (!Object.hasOwn(old, 'region') && !Object.hasOwn(old, 'region_all_any_none'))) return criteria
  const partner = { ...old }
  const loan = { ...criteria.loan }
  if (!Object.hasOwn(loan, 'region')) {
    if (Object.hasOwn(old, 'region')) loan.region = old.region
    if (Object.hasOwn(old, 'region_all_any_none') && !Object.hasOwn(loan, 'region_all_any_none')) {
      loan.region_all_any_none = old.region_all_any_none
    }
  }
  delete partner.region
  delete partner.region_all_any_none
  return { ...criteria, loan, partner }
}

/** Free-text filters and their independently selected match modes. */
export const LOAN_TEXT_FIELDS = ['use', 'name']

/** String criteria, including match modes. */
export const LOAN_STRING_FIELDS = [
  'sort',
  ...LOAN_TEXT_FIELDS.flatMap((key) => [key, `${key}_all_any_none`]),
  'region',
  'region_all_any_none',
  'country_code',
  'country_code_all_any_none',
  'sector',
  'sector_all_any_none',
  'activity',
  'activity_all_any_none',
  'themes',
  'themes_all_any_none',
  'tags',
  'tags_all_any_none',
  'repayment_interval',
  'currency_exchange_loss_liability',
  'bonus_credit_eligibility',
]

/** Each name stands for a `_min`/`_max` pair. */
export const LOAN_RANGE_FIELDS = [
  'repaid_in',
  'borrower_count',
  'percent_female',
  'age',
  'still_needed',
  'loan_amount',
  'dollars_per_hour',
  'percent_funded',
  'expiring_in_days',
  'disbursal_in_days',
]

export const PARTNER_STRING_FIELDS = [
  'partners',
  'partners_all_any_none',
  'social_performance',
  'social_performance_all_any_none',
  'charges_fees_and_interest',
  'religion',
  'religion_all_any_none',
]

export const PARTNER_RANGE_FIELDS = [
  'partner_risk_rating',
  'partner_arrears',
  'loans_at_risk_rate',
  'partner_default',
  'portfolio_yield',
  'profit',
  'currency_exchange_loss_rate',
  'average_loan_size_percent_per_capita_income',
  'years_on_kiva',
  'loans_posted',
  'fundraising_loan_count',
  'secular_rating',
  'social_rating',
]

/**
 * Fields a search can carry that the filter does not apply. They stay in the
 * registry so an old link or feed that names them still reads, but nothing may
 * describe them as a filter in force.
 *
 * average_loan_size_percent_per_capita_income: Kiva sends 0 for every partner,
 * so loanFilter.mjs has no range test for it.
 */
export const INERT_FIELDS = ['average_loan_size_percent_per_capita_income']

/**
 * The lists that need every chosen value unless their `_all_any_none` says
 * otherwise; every other list needs any one of them. Read by the filter and by
 * every description of a search, so the two cannot disagree on what a list means.
 */
export const ALL_BY_DEFAULT_LISTS = ['themes', 'tags', 'social_performance']

/** How a list with no `_all_any_none` of its own combines its values. */
export function listModeDefault(field) {
  return LOAN_TEXT_FIELDS.includes(field) || ALL_BY_DEFAULT_LISTS.includes(field) ? 'all' : 'any'
}

/**
 * The ranges a partner passes without a value of its own (loanFilter.mjs,
 * buildPartnerTester): a partner Kiva has not rated passes a risk rating with no
 * minimum, and one the A+ Team has not scored passes either A+ score. A summary of
 * the search says so; criteriaSummaryCompleteness.test.ts holds this to the filter.
 */
/** The partner ranges read from the A+ Team's research data, which filter only once it is merged. */
export const APLUS_RANGE_FIELDS = ['secular_rating', 'social_rating']

export const RANGES_PASSING_UNRATED = {
  partner_risk_rating: 'without_min',
  secular_rating: 'always',
  social_rating: 'always',
}

/**
 * Fields the filter reads that a search address does not carry: what the
 * Partners page filters on and what KivaLens sets for itself, which can reach a
 * saved search only through an imported one. A summary still says them; a feed
 * address leaves them out, and the RSS tab says so.
 */
export const ENGINE_ONLY_FIELDS = ['partner.country_code', 'partner.country_code_all_any_none', 'loan.limit_results']

export const PORTFOLIO_STRING_FIELDS = ['exclude_portfolio_loans']

/** The six portfolio balancers, each an object of five settings. */
export const BALANCER_FIELDS = [
  'pb_sector',
  'pb_country',
  'pb_activity',
  'pb_partner',
  'pb_region',
  'pb_gender',
]

/** Whether the search is over MFI-backed loans, direct loans, or both. */
export const PARTNER_MODES = ['both', 'mfi', 'direct']

/**
 * What Reset sets: every loan, MFI and Direct both, the lender's own loans left
 * out, no portfolio balancing. The criteria history describes a search by how
 * it differs from this, so these are never listed as though the lender chose them.
 * The page's Reset and the assistant's reset_criteria both start from it.
 */
export function freshCriteria() {
  return {
    loan: { name: '', use: '' },
    // Every loan: MFI and Direct both. Partner filters apply once MFI only is chosen.
    partner: { direct: 'both' },
    portfolio: {
      exclude_portfolio_loans: 'true',
      pb_sector: { enabled: false },
      pb_country: { enabled: false },
      pb_activity: { enabled: false },
      pb_partner: { enabled: false },
    },
  }
}

/**
 * The settings a balancer holds, in the order a URL writes them.
 *
 * `absent` is how the filter reads a saved balancer that lacks the setting
 * (resolveBalancerValues: no percent is 0), so an address written from it means
 * the same search. `fallback` fills a setting an address leaves out, the way the
 * panel starts a new balancer (hide, less than 10%, whole portfolio): an address
 * someone typed as `pb_sector=show` gets a balancer that shows something.
 */
export const BALANCER_SETTINGS = [
  { key: 'hideshow', values: ['hide', 'show'], fallback: 'hide', absent: 'hide' },
  { key: 'ltgt', values: ['lt', 'gt'], fallback: 'lt', absent: 'lt' },
  { key: 'percent', number: { min: 0, max: 100 }, fallback: 10, absent: 0 },
  { key: 'allactive', values: ['all', 'active'], fallback: 'all', absent: 'all' },
]

/** How many loans to keep per partner/country/sector/activity. */
export const LIMIT_BY_VALUES = ['Partner', 'Country', 'Sector', 'Activity']

/**
 * The longest value an address may give one field. Long enough for any list the panel can
 * write: every activity at once is about 2,300 characters. Heroku's router refuses a request
 * line over 8 KB, so a longer value could not reach a feed anyway.
 */
export const MAX_STRING_LENGTH = 4_000

/**
 * The feed group an RSS address adds to a search (`feed`, `link_to` and `lender`
 * on the address). Not part of FIELD_GROUP: `name` is also a loan field.
 */
export const FEED_FIELDS = ['name', 'link_to', 'lender_id']

/** What a feed reader shows for a feed given no name. */
export const DEFAULT_FEED_NAME = 'KivaLens Feed'

/** How many loans a feed lists at most: the server caps every feed's search at this. */
export const RSS_RESULT_CAP = 100

/** Which criteria group a field belongs to, by field name. */
export const FIELD_GROUP = new Map([
  ...LOAN_STRING_FIELDS.map((f) => [f, 'loan']),
  ...LOAN_RANGE_FIELDS.map((f) => [f, 'loan']),
  ['limit_to', 'loan'],
  ...PARTNER_STRING_FIELDS.map((f) => [f, 'partner']),
  ...PARTNER_RANGE_FIELDS.map((f) => [f, 'partner']),
  ['direct', 'partner'],
  ...PORTFOLIO_STRING_FIELDS.map((f) => [f, 'portfolio']),
  ...BALANCER_FIELDS.map((f) => [f, 'portfolio']),
])

export const RANGE_FIELDS = new Set([...LOAN_RANGE_FIELDS, ...PARTNER_RANGE_FIELDS])
export const STRING_FIELDS = new Set([
  ...LOAN_STRING_FIELDS,
  ...PARTNER_STRING_FIELDS,
  ...PORTFOLIO_STRING_FIELDS,
])
export const BALANCER_SET = new Set(BALANCER_FIELDS)
