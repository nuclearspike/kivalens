import type { BalancerConfig, Criteria } from '../types'
import type { useI18n } from '../i18n'
import { activeCriteria, type ActiveCrit } from './criteriaActive'
import { FIELD_CHOICES, SORT_OPTIONS } from './criteriaOptions'
import { APLUS_RANGE_FIELDS, DEFAULT_FEED_NAME, RANGES_PASSING_UNRATED } from '../../server/criteriaFields.mjs'
import { balancerSettings, resolvePartnerMode } from '../../server/loanFilter.mjs'

/**
 * A search, in the words the criteria panel uses: one line per thing it sets.
 *
 * Built on activeCriteria (the filters in force), so the no-results suggestions
 * and the criteria history say a filter the same way. Values read as the panel
 * shows them — Kenya, not KE; the field partner's name, not its number — and a
 * list that excludes or requires all of its values says so, and a range says
 * which end it holds ("at least 20"). What Reset sets (loans the lender funded
 * left out) is not listed: it is the starting point, not something anyone chose.
 *
 * Every field a search can carry (server/criteriaFields.mjs) is said here, or
 * deliberately not: describeCriteria.test.ts fails for a field that has no line.
 */

export interface CriteriaLine {
  id: string
  label: string
  /** Null for a filter whose label says it all ("Balance by sector"). */
  value: string | null
  /** Keep the bounds so a tooltip can format the rate without parsing translated text. */
  range?: ActiveCrit['range']
}

export type Translate = (key: string, params?: Record<string, string | number>) => string

export interface DescribeDeps {
  t: Translate
  /** Kiva data vocabulary (sector, activity, tag names) in the lender's language. */
  data: (english: string) => string
  /** A field partner's name by id, when the partner list is loaded. */
  partnerName: (id: string) => string | undefined
  /** How many slices a balancer hides or shows for the lender now; undefined until their portfolio is read. */
  balancerCount?: (sliceBy: string, config: BalancerConfig) => number | undefined
  /** A number in the lender's locale (1,000 or 1.000); plain digits without it. */
  number?: (value: number) => string
  /**
   * Whether the A+ Team's data is merged here, so their two scores filter. Left out
   * where the search runs elsewhere (a feed's server refuses rather than skip them).
   */
  aplusApplied?: () => boolean
}

// The sorts the filter applies (sortLoans). 'none' leaves the loans unsorted, which
// KivaLens uses for its own searches and an imported or linked search can carry.
// Any other value sorts by the default, which is not said.
const SORT_LABEL = new Map([...SORT_OPTIONS.map((o) => [o.value, o.label] as const), ['none', 'sort_unsorted'] as const])

export function selectedSortLabel(sort: unknown): string | undefined {
  return typeof sort === 'string' && sort ? SORT_LABEL.get(sort) : undefined
}

// Text the lender types: said as typed, never translated or split.
const FREE_TEXT = new Set(['loan.name', 'loan.use'])
const CHOICE_LABEL = new Map(
  Object.entries(FIELD_CHOICES).map(([id, options]) => [id, new Map(options.map((o) => [o.value, o.label]))]),
)

/**
 * A range by the end or ends it holds: "at least 20", "up to 40", "20 – 40", or "3"
 * when both are 3. A partner range that admits partners without a value of their own
 * (RANGES_PASSING_UNRATED) says so: "up to 3, or not rated".
 */
function rangeText(id: string, range: NonNullable<ActiveCrit['range']>, deps: Pick<DescribeDeps, 't' | 'number' | 'aplusApplied'>): string {
  const { t } = deps
  const n = (v: number) => deps.number?.(v) ?? String(v)
  const { min, max } = range
  const text =
    min != null && max != null
      ? min === max
        ? n(min)
        : t('range_between', { min: n(min), max: n(max) })
      : min != null
        ? t('range_at_least', { min: n(min) })
        : t('range_up_to', { max: n(max ?? 0) })
  const field = id.slice(id.indexOf('.') + 1)
  const unrated = id.startsWith('partner.') ? RANGES_PASSING_UNRATED[field] : undefined
  // The A+ scores filter nothing until the A+ Team's data is merged.
  if (APLUS_RANGE_FIELDS.includes(field) && deps.aplusApplied && !deps.aplusApplied()) return t('range_until_aplus_loads', { range: text })
  if (unrated === 'always') return t('range_or_not_scored', { range: text })
  if (unrated === 'without_min' && min == null) return t('range_or_not_rated', { range: text })
  return text
}

export function labelOf(it: Pick<ActiveCrit, 'label' | 'labelParams'>, t: Translate): string {
  // A label may be a parameterized key ("Limit to {count} per {group}"); its
  // string params are themselves translation keys.
  return t(
    it.label,
    it.labelParams
      ? Object.fromEntries(Object.entries(it.labelParams).map(([k, v]) => [k, typeof v === 'string' ? t(v) : v]))
      : undefined,
  )
}

// The criteria that keep only part of what matches (resultCaps in server/loanFilter.mjs).
const RESULT_CAP_IDS = new Set(['loan.limit_to', 'loan.limit_results'])

/**
 * The search's result caps as its summary names them ("Limit to 1 per Country"),
 * for a count that applies them to say so; null when the search has none.
 */
export function resultCapsText(c: Criteria, t: Translate): string | null {
  const caps = activeCriteria(c).filter((it) => RESULT_CAP_IDS.has(it.id))
  return caps.length ? caps.map((it) => labelOf(it, t)).join('; ') : null
}

export function valueOf(it: Pick<ActiveCrit, 'id' | 'value' | 'modifier' | 'range'>, deps: DescribeDeps): string | null {
  if (it.range) return rangeText(it.id, it.range, deps)
  const isText = FREE_TEXT.has(it.id)
  if (!isText && it.value === 'on') return null
  // Lists arrive comma-joined, with or without a space (a partner list is stored "246,999").
  const parts = it.value.split(/,\s*/)
  const choices = CHOICE_LABEL.get(it.id)
  const named = isText ? parts : parts.map((part) => {
    // A fixed vocabulary by its label (Kenya, North America, Only loans eligible),
    // never its stored code (KE, na, true).
    const label = choices?.get(part)
    if (label) return deps.t(label)
    if (it.id === 'partner.partners') return deps.partnerName(part) ?? `#${part}`
    // Kiva data vocabulary the lists do not have yet (a sector Kiva adds), by its
    // English name; anything else passes through.
    return deps.data(part)
  })
  const v = named.join(', ')
  // 'none' EXCLUDES the listed values and 'all' requires every one of them — say
  // so, or an exclude filter reads exactly like an include filter.
  if (it.modifier === 'none') return deps.t('not_value', { value: v })
  if (it.modifier === 'all') return deps.t('all_value', { value: v })
  if (it.modifier === 'any') return deps.t('any_value', { value: v })
  return v
}

/**
 * A balancer in words, "hide those with more than 5% of my total portfolio", and how
 * many that is for the lender now once their portfolio has been read. Read the way
 * the filter reads it (balancerSettings): gt is "more than", anything else "less than",
 * and a missing percent is 0.
 */
function balancerRule(b: BalancerConfig, sliceBy: string, deps: DescribeDeps): string {
  const settings = balancerSettings(b)
  const show = settings.hideshow === 'show'
  const more = settings.ltgt === 'gt'
  const percent = settings.percent
  // More than 0% is any at all, the rule both built-in portfolio searches use: "already in my portfolio".
  const any = more && percent === 0
  const params = { percent: String(percent), scope: deps.t(settings.allactive === 'active' ? 'balancer_scope_active' : 'balancer_scope_all') }
  const rule = any
    ? deps.t(show ? 'balancer_rule_show_any' : 'balancer_rule_hide_any', params)
    : show
      ? deps.t(more ? 'balancer_rule_show_more' : 'balancer_rule_show_less', params)
      : deps.t(more ? 'balancer_rule_hide_more' : 'balancer_rule_hide_less', params)
  const count = deps.balancerCount?.(sliceBy, b)
  if (count === undefined) return rule
  return `${rule} · ${deps.t(show ? 'balancer_shown_now' : 'balancer_hidden_now', { count })}`
}

export interface DescribeOptions {
  /**
   * Say leaving out the lender's own loans, which Reset sets and a search
   * otherwise takes for granted. A feed starts from no portfolio at all, so for
   * a feed that carries the lender's portfolio it is a setting like any other.
   */
  sayExcludeOwnLoans?: boolean
}

export function describeCriteria(c: Criteria, deps: DescribeDeps, options: DescribeOptions = {}): CriteriaLine[] {
  const portfolio = (c.portfolio ?? {}) as Record<string, unknown>
  const lines: CriteriaLine[] = activeCriteria(c)
    .filter((it) => it.id !== 'portfolio.exclude' || options.sayExcludeOwnLoans)
    .map((it) => {
      const pb = it.id.startsWith('portfolio.pb_') ? it.id.slice('portfolio.'.length) : null
      const value = pb ? balancerRule(portfolio[pb] as BalancerConfig, pb.slice('pb_'.length), deps) : valueOf(it, deps)
      return { id: it.id, label: labelOf(it, deps.t), value, range: it.range }
    })
  const loan = (c.loan ?? {}) as Record<string, unknown>
  const sort = selectedSortLabel(loan.sort)
  if (sort) lines.push({ id: 'loan.sort', label: deps.t('sort'), value: deps.t(sort) })
  // Including the lender's own loans is the departure from Reset, so it is the one said.
  if ((c.portfolio as Record<string, unknown> | undefined)?.exclude_portfolio_loans === 'false') {
    lines.push({ id: 'portfolio.include', label: deps.t('exclude_my_loans'), value: deps.t('no_include_loans_ive_made') })
  }
  return lines
}

/**
 * The partner settings a search keeps but does not apply. Partner criteria and balance
 * by partner filter only in MFI Only (resolvePartnerMode), so in Both or Direct Only
 * describeCriteria rightly leaves them out, yet the lender set them and the Partner tab
 * still shows them. Said in the words they would have in MFI Only; none in MFI Only.
 *
 * It does not count what the balancer would hide: asking for that reads the lender's
 * portfolio, and a balancer that applies to nothing must never start that read.
 */
export function partnerLinesNotApplied(c: Criteria, deps: DescribeDeps): CriteriaLine[] {
  if (resolvePartnerMode(c) === 'mfi') return []
  const asMfi = { ...c, partner: { ...(c.partner ?? {}), direct: 'mfi' } } as Criteria
  return describeCriteria(asMfi, { ...deps, balancerCount: undefined }).filter(
    (l) => (l.id.startsWith('partner.') && l.id !== 'partner.direct') || l.id === 'portfolio.pb_partner',
  )
}

/** An RSS feed's own settings, which the search it carries does not hold. */
export interface FeedSettings {
  name?: string
  link_to?: string
  lender_id?: string
}

/**
 * A feed's own settings in words: the name a feed reader shows (the default one
 * when none is given), where its links go, and whose portfolio it reads. Kiva and
 * KivaLens are names, so they are not translated.
 */
export function describeFeed(feed: FeedSettings, deps: DescribeDeps): CriteriaLine[] {
  const { t } = deps
  const lines: CriteriaLine[] = [
    { id: 'feed.name', label: t('feed_name'), value: feed.name?.trim() || DEFAULT_FEED_NAME },
    { id: 'feed.link_to', label: t('links_rss_go'), value: feed.link_to === 'kivalens' ? 'KivaLens' : 'Kiva' },
  ]
  if (feed.lender_id) lines.push({ id: 'feed.lender_id', label: t('lender_id'), value: feed.lender_id })
  return lines
}

/**
 * A line's label and value as one: "Sector: Agriculture". A label that already
 * ends its name with a colon ("Balancer: country", "バランサー：国") takes its value
 * after a dash instead, so the line never reads "Balancer: country: hide …".
 */
export function lineText(l: CriteriaLine): string {
  if (!l.value) return l.label
  return /[:：]/.test(l.label) ? `${l.label} — ${l.value}` : `${l.label}: ${l.value}`
}

/** Explain the change in the match count, never the projected total. */
export function removalTitle(
  line: CriteriaLine,
  delta: number | undefined,
  { t, number, currency }: Pick<ReturnType<typeof useI18n>, 't' | 'number' | 'currency'>,
): string {
  let criterion = lineText(line)
  if (delta === undefined) return t('drop_criterion', { criterion })
  if (line.id === 'loan.dollars_per_hour' && line.range) {
    const range = rangeText(line.id, line.range, { t, number: v => currency(v, { min: 0, max: 6 }) })
    criterion = lineText({ ...line, value: t('drop_hourly_range', { range }) })
  }
  if (delta === 0) return t('drop_criterion_same', { criterion })
  return t(delta > 0 ? 'drop_criterion_more' : 'drop_criterion_fewer', { criterion, count: number(Math.abs(delta)) })
}

/** One line: "Sector: Agriculture · Country: Kenya". */
export function criteriaSummary(lines: CriteriaLine[], t: Translate): string {
  if (lines.length === 0) return t('no_filters_set')
  return lines.map(lineText).join(' · ')
}

/** Every line on its own, for the hover that shows what a summary cut short. */
export function criteriaDetails(lines: CriteriaLine[], t: Translate): string {
  if (lines.length === 0) return t('no_filters_set')
  return lines.map(lineText).join('\n')
}
