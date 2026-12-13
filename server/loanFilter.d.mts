// Type surface for the shared (plain-JS) filter engine, so the TS client can
// import it. Loosely typed on purpose — criteria/loan/partner shapes vary.
export declare class CritTester {
  constructor(critGroup: Record<string, unknown>)
  critGroup: Record<string, unknown>
  testers: Array<(e: unknown) => boolean>
  failAll: boolean
  addRangeTesters(
    critName: string,
    selector: (e: never) => unknown,
    overrideIf?: (e: never) => boolean,
    overrideFunc?: (crit: never, e: never) => boolean,
  ): void
  addAnyAllNoneTester(
    critName: string,
    values: unknown[] | null,
    defValue: string,
    selector: (e: never) => unknown,
    entityFieldIsArray?: boolean,
  ): void
  addArrayAllTester(crit: unknown, selector: (e: never) => unknown): void
  addArrayAnyTester(crit: unknown, selector: (e: never) => unknown): void
  addArrayNoneTester(crit: unknown, selector: (e: never) => unknown): void
  addBalancer(crit: unknown, selector: (e: never) => unknown): void
  addFieldContainsOneOfArrayTester(crit: unknown, selector: (e: never) => unknown, failIfEmpty?: boolean): void
  addFieldNotContainsOneOfArrayTester(crit: unknown, selector: (e: never) => unknown): void
  addWordPrefixTester(crit: unknown, selector: (e: never) => unknown, mode?: unknown): void
  addSimpleEquals(crit: string, selector: (e: never) => unknown): void
  addSimpleContains(crit: string, selector: (e: never) => unknown): void
  addThreeStateTester(crit: unknown, selector: (e: never) => unknown): void
  allPass(entity: unknown): boolean
  /** critName -> value selector for every range registered, set or not. */
  ranges: Record<string, (e: never) => unknown>
  /** '' = passes everything; a critName = only that range fails; null = anything else fails. */
  soleFailingRange(entity: unknown): string | null
}

/** One slider's histogram layout. discrete: one bin per stop, holding the values from that stop up to the next; otherwise equal-width bins over [min, max]. */
export interface BinSpec {
  min: number
  max: number
  count: number
  discrete: boolean
}

export interface RangeDistributionSpecs {
  loan?: Record<string, BinSpec>
  partner?: Record<string, BinSpec>
}

export interface RangeDistributions {
  loan: Record<string, number[]>
  partner: Record<string, number[]>
  /** With result caps only: per bar, how many loans choosing that bar alone would return. */
  shown?: { loan: Record<string, number[]>; partner: Record<string, number[]> }
}

/** Per slider: loans matching all the OTHER criteria, binned along that slider's scale. */
export declare function rangeDistributions(criteria: unknown, ctx: FilterContext, specs: RangeDistributionSpecs): RangeDistributions
export declare function binIndex(value: unknown, spec: BinSpec): number

/** A range's total: what the search returns (shown) and what matches before its result caps. */
export interface RangeTotal {
  shown: number
  matching: number
}
/** Called, the total a range returns; detail adds what matches before the result caps. */
export interface RangeCount {
  (min: number | null, max: number | null): number
  detail: (min: number | null, max: number | null) => RangeTotal
}
/** Counts what one range slider would return at any (min, max), through the result caps; null = no limit at that end. See rangeCounter in loanFilter.mjs. */
export declare function rangeCounter(
  c: unknown,
  ctx: FilterContext,
  group: 'loan' | 'partner',
  key: string,
  options?: { unit?: 'loans' | 'partners'; accept?: (partner: never) => boolean },
): RangeCount

/** The result caps of a search ("Limit to N per ...", limit_results), read as filterLoans reads them; null = none. */
export interface ResultCaps {
  perGroup: { count: number; groupOf: (loan: never) => unknown } | null
  first: number | null
}
export declare function resultCaps(criteria: unknown): ResultCaps | null
/** How many of `loans` (loans that match) the caps keep: the length filterLoans returns. */
export declare function cappedCount(loans: readonly unknown[], caps: ResultCaps | null): number
/** The loans every test of the search passes: filterLoans before its result caps and sort. */
export declare function matchingLoans<T = unknown>(criteria: unknown, ctx: FilterContext): T[]
/** option -> loans choosing it alone would return: `loans` (matching the other criteria) tallied under optionsOf, through the caps. */
export declare function cappedOptionCounts<T>(
  loans: readonly T[],
  optionsOf: (loan: T) => readonly string[],
  caps: ResultCaps | null,
): Record<string, number>
/** Per partner dropdown: how many partners (matching every other filter) carry each option value. */
export declare function partnerOptionCounts(
  criteria: unknown,
  ctx: FilterContext,
  keys: string[],
  accept?: (partner: never) => boolean,
): Record<string, Record<string, number>>
/** The pool's numeric values for the given partner ranges, via the filter's own selectors. */
export declare function partnerRangeValues(ctx: FilterContext, keys: string[]): Record<string, number[]>
/** Per slider: PARTNERS in the pool matching all the other partner criteria (and `accept`), binned. */
export declare function partnerRangeDistributions(
  criteria: unknown,
  ctx: FilterContext,
  specs: Record<string, BinSpec>,
  accept?: (partner: never) => boolean,
): Record<string, number[]>

export declare function groupBy<T>(arr: T[], keyFn: (item: T) => unknown): T[][]
export declare function sortBy<T>(arr: T[], ...selectors: Array<{ fn: (item: T) => unknown; desc?: boolean }>): T[]
export declare function sortLoans<T = unknown>(loans: T[], sortOption?: string | null): T[]

export interface FilterContext {
  loans?: unknown[]
  activePartners?: unknown[]
  partnerPool?: unknown[]
  atheistListProcessed?: boolean
  lenderId?: string | null
  lenderLoans?: Record<string, number[]>
  /**
   * The current lender's portfolio distribution for one balancer slice (Kiva's
   * SuperGraph), or null while it has not been read, when Kiva refused it, or with no
   * lender. Where it is given, an enabled portfolio balancer takes its list from here
   * alone and applies nothing while it is null; see portfolioBalancer in loanFilter.mjs.
   */
  balancerSlices?: (sliceBy: string, include: string) => BalancerSlice[] | null | undefined
}

/** One slice of a lender's portfolio: a partner (id), country, sector… and its share of their loans. */
export interface BalancerSlice {
  id: string | number
  name: string | null
  value: number
  percent: number
}

/** The slices a portfolio balancer can be set on, as Kiva's SuperGraph names them. */
export declare const BALANCER_SLICES: readonly string[]
/** A balancer's show/hide list from the lender's distribution: gt keeps slices above the percent, lt below; partner ids are numbers. */
export declare function resolveBalancerValues(
  config: { ltgt?: unknown; percent?: unknown },
  slices: readonly BalancerSlice[],
  sliceBy: string,
): Array<string | number>
/**
 * The balancer as the filter applies it: with ctx.balancerSlices, its list from the
 * lender's distribution, or null (applies nothing) while that is missing; without it
 * (a feed on the server), the list the criteria carry.
 */
export declare function portfolioBalancer<T extends { enabled?: boolean; allactive?: string } | undefined>(
  config: T,
  sliceBy: string,
  ctx: FilterContext | undefined,
): T | null
/** A balancer's settings with no list. */
type WithoutList<B> = B extends object ? Omit<B, 'values'> : B
/** A portfolio group whose balancers carry no list. */
type PortfolioWithoutLists<P> = P extends object
  ? { [K in keyof P]: K extends `pb_${string}` ? WithoutList<P[K]> : string extends K ? WithoutList<P[K]> : P[K] }
  : P
/** Criteria whose balancers carry no list. */
export type WithoutBalancerLists<T> = T extends object ? { [K in keyof T]: K extends 'portfolio' ? PortfolioWithoutLists<T[K]> : T[K] } : T
/** The same criteria with no balancer list in them; the criteria given when there is none to drop. */
export declare function withoutBalancerLists<T>(criteria: T): WithoutBalancerLists<T>
/** A balancer's settings as the filter applies them: an odd or missing one reads as BALANCER_SETTINGS' absent, a percent clamped to 0..100. */
export declare function balancerSettings(
  config: { hideshow?: unknown; ltgt?: unknown; percent?: unknown; allactive?: unknown } | null | undefined,
): { hideshow: 'hide' | 'show'; ltgt: 'lt' | 'gt'; percent: number; allactive: 'all' | 'active' }
/** The part of the lender's portfolio a balancer weighs: 'active', else 'all' (missing, blank or unknown included). */
export declare function balancerScope(config: { allactive?: unknown } | null | undefined): 'all' | 'active'
/** The balancers the search applies, as [slice, all-or-active] pairs (balance by partner only in MFI Only). */
export declare function balancersInUse(criteria: unknown): Array<[string, string]>
export declare function balancersCounted(criteria: unknown): Array<[string, string]>
/** How many loans per group "Limit to N per ..." keeps: a whole number of at least one. */
export declare function limitToCount(limitTo: unknown): number
/** The search filters on the A+ Team's data (a score or a religion), in MFI Only. */
export declare function needsAplusData(criteria: unknown): boolean
/** The portfolio group as the search applies it, without balancers that apply to nothing. */
export declare function appliedPortfolio(criteria: unknown): Record<string, unknown>

export declare function filterPartnerIds(c: unknown, ctx: FilterContext): number[]
export declare function filterPartners<T = unknown>(c: unknown, ctx: FilterContext): T[]
export declare function filterLoans<T = unknown>(c: unknown, ctx: FilterContext): T[]

export type PartnerMode = 'both' | 'mfi' | 'direct'
/** True when the search filters on the field partner (judged by the engine's own tests). */
export declare function partnerCriteriaSet(criteria: unknown): boolean
/** Balance by partner is on: it means MFI Only from that moment, before its partner list has been read. */
export declare function balancesByPartner(criteria: unknown): boolean
/** The MFI/Direct mode: the stored value, or — for a search saved before it existed — MFI when it filters on the partner, else Both. */
export declare function resolvePartnerMode(criteria: unknown): PartnerMode
/** A list's mode as the filter reads it: the default when unset, null for a value it does not know. */
export declare function listModeOf(field: string, raw: unknown): 'any' | 'all' | 'none' | null
/** A list has values when one of its entries (comma-separated text, or an array) is not blank. */
export declare function listHasValues(v: unknown): boolean
/** A field's list has an entry the filter applies (partner and social performance ids as the partner tester parses them), so its mode applies to something. */
export declare function fieldListHasValues(field: string, v: unknown): boolean
/** The partner ids a partners filter names (a number as the id it holds); blank or unreadable entries name none. */
export declare function partnerIds(v: unknown): number[]
/** The partner ids a partners filter names, each written in digits (1e21 as 1000000000000000000000). */
export declare function partnerIdTexts(v: unknown): string[]
/** A list's entries as text, as Array.prototype.join writes them, leaving out entries that cannot be read. */
export declare function entryTexts(list: readonly unknown[]): string[]
/** A list value as text: an array joined with ',' (entryTexts), anything else as given. */
export declare function listText<T>(v: T): T extends readonly unknown[] ? string : T
/** The entries of a list given as comma-separated text or an array, trimmed, leaving out blank ones. */
export declare function listEntries(v: unknown): string[]
/** A value as text, and '' for one that cannot be read as text. */
export declare function valueText(v: unknown): string
/** The partner-country list's mode as the partner tester reads it: "all" and "none" as given, anything else "any". */
export declare function partnerCountryMode(raw: unknown): 'all' | 'any' | 'none'
/** The social performance ids a filter names, from text or a list read as its text. */
export declare function socialPerformanceIds(v: unknown): number[]
/** The social performance ids a filter names, each written in digits. */
export declare function socialPerformanceIdTexts(v: unknown): string[]
/** The words a name or use search looks for; none means the text is no filter. */
export declare function searchTerms(text: unknown): string[]
/** A range bound as the filter reads it; null leaves that end open. */
export declare function rangeBound(v: unknown): number | null
/** How many results a cap keeps (a whole number of at least 1), or null for no cap. */
export declare function resultsCap(v: unknown): number | null
/** Whether a yes/no filter applies: only 'true' and 'false' do. */
export declare function threeStateSet(v: unknown): boolean
/** The loan lists with no Any/All/None of their own (repayment interval, currency loss). */
export declare const LOAN_ANY_LISTS: ReadonlySet<string>
/** The loan and partner filters that constrain the search, by id ('loan.sector', 'partner.direct', …). */
export declare function activeFilterIds(criteria: unknown): string[]
/** The partner filters kept but not applied in Both and Direct Only ('partner.region', 'portfolio.pb_partner'); empty in MFI Only. */
export declare function partnerFiltersHeld(criteria: unknown): string[]
/** The search with one filter in force (an activeFilterIds id) lifted; lifting partner.direct is Both. */
export declare function withoutFilter(criteria: unknown, id: string): { loan: Record<string, unknown>; partner: Record<string, unknown>; portfolio: Record<string, unknown> }
/** How many loans the search returns with each filter in force lifted alone, most first. */
export declare function loansWithoutEachFilter(criteria: unknown, ctx: FilterContext): Array<{ id: string; count: number }>
/** Loans matching every other criterion that the mode or the already-lent filter keeps out of view, and matching loans the result caps leave out. */
export declare function partnerModeGaps(
  criteria: unknown,
  ctx: FilterContext,
): { mode: PartnerMode; directNotShown: number; mfiNotShown: number; alreadyLentHidden: number; heldByCaps: number }

/** A loan that can still be lent to: listed as fundraising and not fully funded. */
export declare function isFundraising(loan: unknown): boolean

export declare function loanSearchTerms(value: unknown): string[]
