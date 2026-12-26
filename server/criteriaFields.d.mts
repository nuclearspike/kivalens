// Type surface for the criteria field registry (criteriaFields.mjs).
export type CriteriaGroup = 'loan' | 'partner' | 'portfolio'

export declare function withBorrowerRegion<T>(criteria: T): T
export declare const LOAN_TEXT_FIELDS: readonly string[]
export declare const LOAN_STRING_FIELDS: readonly string[]
export declare const LOAN_RANGE_FIELDS: readonly string[]
export declare const PARTNER_STRING_FIELDS: readonly string[]
export declare const PARTNER_RANGE_FIELDS: readonly string[]
export declare const INERT_FIELDS: readonly string[]
export declare const ALL_BY_DEFAULT_LISTS: readonly string[]
/** How a list with no `_all_any_none` of its own combines its values. */
export declare function listModeDefault(field: string): 'all' | 'any'
/** How a partner without a value of its own passes a range: always, or when no minimum is set. */
/** The partner ranges read from the A+ Team's research data. */
export declare const APLUS_RANGE_FIELDS: readonly string[]
export declare const RANGES_PASSING_UNRATED: Readonly<Record<string, 'always' | 'without_min'>>
/** Fields the filter reads that a search address does not carry, as group.field. */
export declare const ENGINE_ONLY_FIELDS: readonly string[]
export declare const PORTFOLIO_STRING_FIELDS: readonly string[]
export declare const BALANCER_FIELDS: readonly string[]
export declare const PARTNER_MODES: readonly ['both', 'mfi', 'direct']
/** What Reset sets: every loan, MFI and Direct both, the lender's own loans left out, no balancing. */
export declare function freshCriteria(): {
  loan: { name: string; use: string }
  partner: { direct: 'both' }
  portfolio: Record<string, unknown>
}
export declare const BALANCER_SETTINGS: ReadonlyArray<{
  key: string
  values?: readonly string[]
  number?: { min: number; max: number }
  fallback: string | number
  absent: string | number
}>
export declare const LIMIT_BY_VALUES: readonly string[]
/** The longest value an address may give one field: room for every list the panel can write. */
export declare const MAX_STRING_LENGTH: number
export declare const FEED_FIELDS: readonly ['name', 'link_to', 'lender_id']
export type FeedField = (typeof FEED_FIELDS)[number]
export declare const DEFAULT_FEED_NAME: string
export declare const RSS_RESULT_CAP: number
/** Which criteria group a field belongs to, by field name. */
export declare const FIELD_GROUP: ReadonlyMap<string, CriteriaGroup>
export declare const RANGE_FIELDS: ReadonlySet<string>
export declare const STRING_FIELDS: ReadonlySet<string>
export declare const BALANCER_SET: ReadonlySet<string>
