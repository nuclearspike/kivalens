/**
 * loanFilter.mjs — the criteria filtering/sorting engine, shared by the client
 * (src/api/kiva.ts) and the prod server (server/klCore.mjs, for RSS feeds) so
 * a feed matches the on-site search exactly. Plain JS (no types) so plain-Node
 * can import it; the TS client imports it too.
 *
 * Selectors are normalized to work on BOTH loan shapes:
 *  - client loans store kl_dollars_per_hour / kl_expiring_in_days /
 *    kl_disbursal_in_days as FUNCTIONS (recomputed live);
 *  - server-processed loans store them as NUMBERS (and lack dollars_per_hour).
 * valOf() unwraps a function-or-value; dollarsPerHour() computes from raw fields
 * when absent; dateMs() handles Date | string | number.
 */

import {
  APLUS_RANGE_FIELDS, BALANCER_SETTINGS, FIELD_GROUP, INERT_FIELDS, LIMIT_BY_VALUES, LOAN_RANGE_FIELDS, PARTNER_RANGE_FIELDS, listModeDefault,
} from './criteriaFields.mjs'

export { searchTerms as loanSearchTerms }

// ---- tiny array utils (kept local so the module is self-contained) --------
export function groupBy(arr, keyFn) {
  const map = new Map()
  for (const item of arr) {
    const k = keyFn(item)
    const g = map.get(k)
    if (g) g.push(item)
    else map.set(k, [item])
  }
  return [...map.values()]
}

// A value that is missing (or an unparseable date, NaN) is unknown, not small.
const unknown = (v) => v == null || (typeof v === 'number' && Number.isNaN(v))

export function sortBy(arr, ...selectors) {
  return arr.toSorted((a, b) => {
    for (const { fn, desc } of selectors) {
      const aVal = fn(a)
      const bVal = fn(b)
      const aUnknown = unknown(aVal)
      const bUnknown = unknown(bVal)
      if (aUnknown && bUnknown) continue
      // An unknown value sorts after every known one, whichever the direction. A loan
      // with no repayment schedule does not "repay soonest"; sorting it first put all
      // 30 Kiva U.S. loans, which have none, at the top of the default sort.
      if (aUnknown) return 1
      if (bUnknown) return -1
      let cmp = 0
      if (typeof aVal === 'string' && typeof bVal === 'string') cmp = aVal.localeCompare(bVal)
      else if (aVal < bVal) cmp = -1
      else if (aVal > bVal) cmp = 1
      if (cmp !== 0) return desc ? -cmp : cmp
    }
    return 0
  })
}

// ---- shape-normalizing helpers --------------------------------------------
const valOf = (v) => (typeof v === 'function' ? v() : v)
const dateMs = (d) => (d == null ? undefined : d instanceof Date ? d.getTime() : new Date(d).getTime())

function dollarsPerHour(l) {
  if (typeof l.kl_dollars_per_hour === 'function') return l.kl_dollars_per_hour()
  if (typeof l.kl_dollars_per_hour === 'number') return l.kl_dollars_per_hour
  const postedMs = dateMs(l.kl_posted_date ?? l.posted_date)
  if (postedMs == null || Number.isNaN(postedMs)) return undefined
  const hoursAgo = (Date.now() - postedMs) / (60 * 60 * 1000)
  return hoursAgo > 0 ? ((l.funded_amount || 0) + (l.basket_amount || 0)) / hoursAgo : 0
}

// ---------------------------------------------------------------------------
// CritTester — the criteria → predicate engine (ported from CritTester.ts)
// ---------------------------------------------------------------------------
export class CritTester {
  constructor(critGroup) {
    this.critGroup = critGroup
    this.testers = []
    this.failAll = false
    // critName -> selector for EVERY range registered, set or not, so
    // rangeDistributions can read a value for sliders that are wide open.
    this.ranges = {}
  }

  addRangeTesters(critName, selector, overrideIf, overrideFunc) {
    this.ranges[critName] = selector
    const tag = (fn) => {
      fn.rangeKey = critName
      this.testers.push(fn)
    }
    // Each bound as rangeBound reads it, as the chips, the summary and a search address do:
    // a blank or unreadable one is no bound. Not compared as stored: an object compares as
    // NaN and would keep out every entity while nothing says a range is set.
    const min = rangeBound(this.critGroup[`${critName}_min`])
    if (min != null) {
      tag((entity) => {
        if (overrideIf && overrideIf(entity)) return overrideFunc ? overrideFunc(this.critGroup, entity) : true
        return min <= selector(entity)
      })
    }
    const max = rangeBound(this.critGroup[`${critName}_max`])
    if (max != null) {
      tag((entity) => {
        if (overrideIf && overrideIf(entity)) return overrideFunc ? overrideFunc(this.critGroup, entity) : true
        return selector(entity) <= max
      })
    }
  }

  // Which single range keeps this entity out? '' when it passes everything,
  // the range's critName when that range alone fails, and null when anything
  // else fails (a non-range test, or two different ranges). This is what lets
  // one pass count, for every slider at once, the entities that match all the
  // OTHER criteria.
  soleFailingRange(entity) {
    if (this.failAll) return null
    let failing = ''
    try {
      for (const fn of this.testers) {
        if (fn(entity)) continue
        if (!fn.rangeKey || (failing && failing !== fn.rangeKey)) return null
        failing = fn.rangeKey
      }
    } catch {
      return null
    }
    return failing
  }

  addAnyAllNoneTester(critName, values, defValue, selector, entityFieldIsArray) {
    // A list read from the criteria applies the entries its address carries (listEntries):
    // blank and unreadable entries name nothing, so the page, the chips and a feed read from
    // the address apply one list. It is not compared entry by entry as given, where an
    // unreadable entry would be required and match no loan. Callers that parse their own
    // ids (partners, social performance) pass them.
    if (!values) values = listEntries(this.critGroup[critName])
    if (values.length > 0) {
      const allAnyNone = this.critGroup[`${critName}_all_any_none`] || defValue
      switch (allAnyNone) {
        case 'any':
          if (entityFieldIsArray) this.addArrayAnyTester(values, selector)
          else this.addFieldContainsOneOfArrayTester(values, selector)
          break
        case 'all':
          this.addArrayAllTester(values, selector)
          break
        case 'none':
          if (entityFieldIsArray) this.addArrayNoneTester(values, selector)
          else this.addFieldNotContainsOneOfArrayTester(values, selector)
          break
      }
    }
  }

  addArrayAllTester(crit, selector) {
    if (crit && crit.length > 0) {
      const termsArr = Array.isArray(crit) ? crit : crit.split(',')
      // A field with one value per entity (a partner's id, a loan's sector) holds all
      // of the terms only when there is one term and it is that value. It is not read
      // with the value's own includes(): a number has none, and a string's matches
      // any part of it.
      this.testers.push((e) => {
        const value = selector(e)
        if (value == null) return false
        const values = Array.isArray(value) ? value : [value]
        return termsArr.every((t) => values.includes(t))
      })
    }
  }

  addArrayAnyTester(crit, selector) {
    if (crit && crit.length > 0) {
      const termsArr = Array.isArray(crit) ? crit : crit.split(',')
      this.testers.push((e) => selector(e) && termsArr.some((t) => selector(e).includes(t)))
    }
  }

  addArrayNoneTester(crit, selector) {
    if (crit && crit.length > 0) {
      const termsArr = Array.isArray(crit) ? crit : crit.split(',')
      this.testers.push((e) => selector(e) && !termsArr.some((t) => selector(e).includes(t)))
    }
  }

  addBalancer(crit, selector) {
    if (crit && crit.enabled) {
      if (balancerSettings(crit).hideshow === 'show') {
        if (Array.isArray(crit.values) && crit.values.length === 0) this.failAll = true
        else this.addFieldContainsOneOfArrayTester(crit.values, selector)
      } else {
        this.addFieldNotContainsOneOfArrayTester(crit.values, selector)
      }
    }
  }

  addFieldContainsOneOfArrayTester(crit, selector, failIfEmpty) {
    if (crit) {
      if (crit.length > 0) {
        const termsArr = Array.isArray(crit) ? crit : crit.split(',')
        this.testers.push((e) => (selector(e) !== null ? termsArr.includes(selector(e)) : false))
      } else if (failIfEmpty) {
        this.failAll = true
      }
    }
  }

  addFieldNotContainsOneOfArrayTester(crit, selector) {
    if (crit && crit.length > 0) {
      const termsArr = Array.isArray(crit) ? crit : crit.split(',')
      this.testers.push((e) => (selector(e) !== null ? !termsArr.includes(selector(e)) : false))
    }
  }

  addWordPrefixTester(crit, selector, mode) {
    const terms = searchTerms(crit).map((term) => term.toUpperCase())
    if (terms.length === 0) return

    this.testers.push((e) => {
      const words = selector(e)
      // An unloaded keyword index cannot establish that a term is absent.
      if (!Array.isArray(words)) return false
      const matches = (term) => words.some((word) => word.startsWith(term))
      if (mode === 'any') return terms.some(matches)
      if (mode === 'none') return !terms.some(matches)
      return terms.every(matches)
    })
  }

  addSimpleEquals(crit, selector) {
    if (crit && crit.trim().length > 0) {
      this.testers.push((entity) => selector(entity) == crit)
    }
  }

  addSimpleContains(crit, selector) {
    const search =
      crit && crit.trim().length > 0
        ? [...new Set(crit.match(/(\w+)/g))].map((word) => word.toUpperCase())
        : []
    if (search.length) {
      this.testers.push((entity) =>
        search.every((searchText) => selector(entity).toUpperCase().indexOf(searchText) > -1),
      )
    }
  }

  addThreeStateTester(crit, selector) {
    if (crit === 'true') this.testers.push((e) => selector(e) === true)
    else if (crit === 'false') this.testers.push((e) => selector(e) === false)
  }

  allPass(entity) {
    if (this.failAll) return false
    if (this.testers.length === 0) return true
    try {
      return this.testers.every((fn) => fn(entity))
    } catch {
      return false
    }
  }
}

// ---------------------------------------------------------------------------
// sortLoans (ported from kiva.ts; method/value differences normalized)
// ---------------------------------------------------------------------------
export function sortLoans(loans, sortOption) {
  if (loans.length <= 1) return loans
  switch (sortOption) {
    case 'half_back':
      return sortBy(
        loans,
        { fn: (l) => dateMs(l.kls_half_back) },
        { fn: (l) => l.kls_half_back_actual, desc: true },
        { fn: (l) => dateMs(l.kls_75_back) },
        { fn: (l) => l.kls_75_back_actual, desc: true },
        { fn: (l) => dateMs(l.kls_final_repayment) },
      )
    case 'popularity':
      return sortBy(loans, { fn: (l) => dollarsPerHour(l), desc: true })
    case 'newest':
      return sortBy(loans, { fn: (l) => l.kl_newest_sort, desc: true }, { fn: (l) => l.id, desc: true })
    case 'expiring':
      return sortBy(loans, { fn: (l) => dateMs(l.kl_planned_expiration_date) }, { fn: (l) => l.id })
    case 'still_needed':
      return sortBy(loans, { fn: (l) => l.kl_still_needed })
    case 'none':
      return loans
    default:
      return sortBy(
        loans,
        { fn: (l) => dateMs(l.kls_final_repayment) },
        { fn: (l) => dateMs(l.kls_half_back) },
        { fn: (l) => l.kls_half_back_actual, desc: true },
        { fn: (l) => dateMs(l.kls_75_back) },
        { fn: (l) => l.kls_75_back_actual, desc: true },
      )
  }
}

// ---------------------------------------------------------------------------
// Partner filtering — returns the partner OBJECTS matching the partner
// criteria (filterPartnerIds maps to ids). ctx: { loans, activePartners,
// partnerPool?, atheistListProcessed }
// ---------------------------------------------------------------------------
export function filterPartnerIds(c, ctx) {
  return filterPartners(c, ctx).map((p) => p.id)
}

export function filterPartners(c, ctx) {
  const ct = buildPartnerTester(c, ctx)
  const pool = ctx.partnerPool || ctx.activePartners || []
  return pool.filter((p) => ct.allPass(p))
}

// ---------------------------------------------------------------------------
// Portfolio balancers: hide or show what the lender already has.
//
// A balancer's list (which partners, countries and so on to hide or show) is
// derived from the lender's portfolio, so it is not part of what a search says: an
// address, a feed, a link, Back, a saved search and a History entry carry only the
// settings. The list is worked out here, when the filter runs, from the current
// lender's distribution in ctx.balancerSlices(sliceBy, include) (the browser:
// KivaLoans.filterContext). Until that distribution has been read, when Kiva
// refuses it, and with no lender ID, the balancer hides nothing, and the line under
// the result count says it is reading or not applied (balancingStatus.ts).
//
// It never stands in with a list stored in the criteria (config.values): such a
// list was worked out from somebody's portfolio, and it reached searches under
// another lender (a Portfolio-tab write after a lender change, a History entry, an
// imported search, an assistant turn after the ID was cleared), where it hid loans
// while the page said balancing was not applied. A feed is the one place a list
// rides in the criteria: RSS reads the lender's distribution on the server and
// writes it into its own copy (lenderData.mjs), and its context has no
// balancerSlices, so that list applies there.
// ---------------------------------------------------------------------------

export const BALANCER_SLICES = ['sector', 'activity', 'partner', 'country', 'region', 'gender']

/** Number(value), or NaN where an imported object refuses conversion ({"toString": null}). */
function toNumber(value) {
  try {
    return Number(value)
  } catch {
    return NaN
  }
}

/**
 * A balancer's settings as the filter applies them, the one reading the Portfolio tab's
 * row, the address, the summary and the assistant share. A setting that is missing,
 * blank or not one of its choices reads as BALANCER_SETTINGS' absent (hide, less than,
 * 0%, the whole portfolio), and a percent outside 0 to 100 as the nearer end, so a
 * search imported or stored with an odd value shows, applies and travels in an address
 * as one balancer. It does not reject an odd value, as the address reader does: a
 * stored search the lender kept still balances. It never throws, whatever a search holds.
 */
export function balancerSettings(config) {
  const out = {}
  for (const s of BALANCER_SETTINGS) {
    const given = config?.[s.key]
    if (s.values) {
      out[s.key] = s.values.includes(given) ? given : s.absent
    } else {
      const n = given === null || given === undefined || given === '' ? NaN : toNumber(given)
      out[s.key] = Number.isFinite(n) ? Math.min(s.number.max, Math.max(s.number.min, n)) : s.absent
    }
  }
  return out
}

/**
 * A balancer's show/hide list from the lender's distribution: gt keeps the slices
 * above the percent, lt those below; partner slices are numeric ids, the rest names.
 */
export function resolveBalancerValues(config, slices, sliceBy) {
  const { ltgt, percent: threshold } = balancerSettings(config)
  const filtered =
    ltgt === 'gt'
      ? slices.filter((s) => s.percent > threshold)
      : slices.filter((s) => s.percent < threshold)
  return sliceBy === 'partner'
    ? filtered.map((s) => parseInt(String(s.id), 10)).filter((v) => !Number.isNaN(v))
    : filtered.map((s) => s.name).filter((v) => v != null)
}

/**
 * The balancers this search applies, as [slice, all-or-active] pairs: every enabled
 * one, except balance by partner outside MFI Only, where partner criteria are kept
 * but applied to nothing. A count of the search waits while any of these is still
 * being read from the lender's portfolio (countSavedSearch in src/stores/criteriaStore.ts).
 */
/**
 * How many loans per group "Limit to N per ..." keeps: a whole number of at least
 * one. Anything else (none, 0, a negative, text) is read as one, so the cap never
 * empties or overturns the results. Read the same way by the summary of a search
 * (criteriaActive.ts) and by the address it is written to (criteriaUrl.mjs).
 */
export function limitToCount(limitTo) {
  const n = toNumber(limitTo?.count)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1
}

/**
 * The portfolio group as the search applies it: a balancer that applies to nothing
 * (balance by partner outside MFI Only) is left out, so whatever carries the search
 * on (a feed) neither applies it nor needs the lender's portfolio for it.
 */
export function appliedPortfolio(c) {
  const portfolio = { ...(c?.portfolio ?? {}) }
  const inUse = new Set(balancersInUse(c).map(([slice]) => slice))
  for (const slice of BALANCER_SLICES) {
    if (portfolio[`pb_${slice}`]?.enabled && !inUse.has(slice)) delete portfolio[`pb_${slice}`]
  }
  return portfolio
}

/**
 * The search filters on the A+ Team's research data: a secular or social score, or a
 * religion (read from the same sheet; without it every partner is Unknown). Partner
 * criteria apply only in MFI Only, so outside it nothing does.
 */
export function needsAplusData(c) {
  if (resolvePartnerMode(c) !== 'mfi') return false
  // Asked of the partner tester itself, built as if the data were merged, so this
  // can never disagree with what the filter would do with it.
  const ct = buildPartnerTester(normalizeCriteria(c || {}), { atheistListProcessed: true })
  return !!ct.usesAplusReligion || ct.testers.some((test) => APLUS_RANGE_FIELDS.includes(test.rangeKey))
}

export function balancersInUse(c) {
  const portfolio = c?.portfolio ?? {}
  const mfi = resolvePartnerMode(c) === 'mfi'
  return BALANCER_SLICES.filter((slice) => portfolio[`pb_${slice}`]?.enabled && (slice !== 'partner' || mfi)).map((slice) => [
    slice,
    balancerScope(portfolio[`pb_${slice}`]),
  ])
}

/**
 * Which part of the lender's portfolio a balancer weighs: 'active' for the loans still
 * being repaid, else the whole portfolio, a missing, blank or unknown setting included
 * (balancerSettings), so Kiva is never asked for a scope it lacks.
 */
export function balancerScope(config) {
  return balancerSettings(config).allactive
}

/**
 * The balancer as the filter applies it. Where the context reads the lender's
 * portfolio (ctx.balancerSlices, the browser), its list comes from those figures
 * alone, and while they are missing it is null: it applies nothing, whatever list
 * the criteria carry. Without that reader (a feed, whose server wrote the lender's
 * list into its copy) the criteria's own list applies.
 */
export function portfolioBalancer(config, sliceBy, ctx) {
  if (!config?.enabled) return config
  if (typeof ctx?.balancerSlices !== 'function') return config
  const slices = ctx.balancerSlices(sliceBy, balancerScope(config))
  return Array.isArray(slices) ? { ...config, values: resolveBalancerValues(config, slices, sliceBy) } : null
}

/**
 * The same criteria with no balancer list in them: each balancer keeps its settings.
 * A list belongs to the portfolio it was read from, never to a search, so nothing the
 * browser keeps or sends carries one (criteriaStore, the History, the assistant's
 * criteria). Returns the criteria it was given when there is nothing to drop, so a
 * store that compares by reference settles.
 */
export function withoutBalancerLists(c) {
  const portfolio = c?.portfolio
  if (!portfolio || typeof portfolio !== 'object') return c
  let next = null
  for (const slice of BALANCER_SLICES) {
    const key = `pb_${slice}`
    const bal = portfolio[key]
    if (!bal || typeof bal !== 'object' || !('values' in bal)) continue
    const { values: _list, ...settings } = bal
    void _list
    next ??= { ...portfolio }
    next[key] = settings
  }
  return next ? { ...c, portfolio: next } : c
}

function buildPartnerTester(c, ctx) {
  const partner = c.partner ?? {}
  const portfolio = c.portfolio ?? {}
  const partnerPool = ctx.partnerPool

  const spArr = socialPerformanceIds(partner.social_performance)
  const partnersGiven = partnerIds(partner.partners)

  const ct = new CritTester(partner)

  if (partnerPool) ct.addAnyAllNoneTester('status', null, 'any', (p) => p.status)

  const codes = listEntries(partner.country_code)
  if (codes.length > 0) {
    const mode = partnerCountryMode(partner.country_code_all_any_none)
    if (mode === 'none') ct.testers.push((p) => !(p.countries || []).some((c2) => codes.includes(c2.iso_code)))
    else if (mode === 'all') ct.testers.push((p) => codes.every((code) => (p.countries || []).some((c2) => c2.iso_code === code)))
    else ct.testers.push((p) => (p.countries || []).some((c2) => codes.includes(c2.iso_code)))
  }

  ct.addAnyAllNoneTester('region', null, listModeDefault('region'), (p) => p.kl_regions, true)
  ct.addAnyAllNoneTester('social_performance', spArr, listModeDefault('social_performance'), (p) => p.kl_sp, true)
  ct.addAnyAllNoneTester('partners', partnersGiven, listModeDefault('partners'), (p) => p.id)
  ct.addRangeTesters('partner_default', (p) => p.default_rate)
  ct.addRangeTesters('partner_arrears', (p) => p.delinquency_rate)
  ct.addRangeTesters('portfolio_yield', (p) => p.portfolio_yield)
  ct.addRangeTesters('profit', (p) => p.profitability)
  ct.addRangeTesters('loans_at_risk_rate', (p) => p.loans_at_risk_rate)
  ct.addRangeTesters('currency_exchange_loss_rate', (p) => p.currency_exchange_loss_rate)
  // No range on average_loan_size_percent_per_capita_income: Kiva sends 0 for
  // every partner (646 of 646, bar one closed in 2007), so a minimum saved in an
  // old search or feed excluded every partner. Such criteria are ignored
  // (INERT_FIELDS in criteriaFields.mjs, so no summary lists them either).
  ct.addRangeTesters('years_on_kiva', (p) => p.kl_years_on_kiva)
  ct.addRangeTesters('loans_posted', (p) => p.loans_posted)

  const flcMap = {}
  for (const loan of ctx.loans || []) {
    if (loan.status === 'fundraising' && loan.partner_id != null) {
      flcMap[loan.partner_id] = (flcMap[loan.partner_id] ?? 0) + 1
    }
  }
  ct.addRangeTesters('fundraising_loan_count', (p) => flcMap[p.id] ?? 0)

  ct.addThreeStateTester(partner.charges_fees_and_interest, (p) => p.charges_fees_and_interest)

  if (ctx.atheistListProcessed) {
    ct.addRangeTesters('secular_rating', (p) => p.atheistScore?.secularRating, (p) => !p.atheistScore)
    ct.addRangeTesters('social_rating', (p) => p.atheistScore?.socialRating, (p) => !p.atheistScore)
  }

  const beforeReligion = ct.testers.length
  ct.addAnyAllNoneTester('religion', null, listModeDefault('religion'), (p) => p.normalizedReligions || ['Unknown'], true)
  // Religion comes from the A+ Team's sheet too (needsAplusData).
  ct.usesAplusReligion = ct.testers.length > beforeReligion
  ct.addBalancer(portfolioBalancer(portfolio.pb_partner, 'partner', ctx), (p) => p.id)
  ct.addRangeTesters(
    'partner_risk_rating',
    (p) => p.rating,
    (p) => Number.isNaN(parseFloat(String(p.rating))),
    // An unrated partner passes when no minimum is set, a blank one included (no bound).
    (crit) => rangeBound(crit.partner_risk_rating_min) == null,
  )

  return ct
}

// ---------------------------------------------------------------------------
// MFI or Direct.
//
// A loan's field partner is what every partner criterion describes (star rating,
// region, religion, specific partners, balance by partner), and a Direct loan has
// none. So the three modes partition the loans by partner_id, and partner criteria
// only ever apply in MFI mode:
//
//   both   — every loan; partner criteria are kept but not applied
//   mfi    — loans that have a partner, narrowed to matching partners when any
//            partner criterion is set
//   direct — loans with no partner; partner criteria are kept but not applied
//
// The UI always stores one of those three. A search saved before they existed has
// no value, and its meaning is read off what it filters on: any partner criterion
// means it was an MFI search (so it behaves exactly as it always did), none means
// Both. Balance by partner counts as soon as it is on (balancesByPartner). Unknown
// values are read the same way as a missing one.
// ---------------------------------------------------------------------------
const PARTNER_MODES = new Set(['both', 'mfi', 'direct'])

/**
 * Does this search filter on the field partner? Judged by the engine's own tests,
 * never a hand-kept list of keys, so it cannot drift from what actually filters.
 * The context is fixed on purpose: the A+ secular and social ratings only produce
 * a test once that list has loaded, and a saved search must not change meaning
 * halfway through loading. Balance by partner is not judged here: its list comes
 * from the lender's portfolio, which a fixed context does not have, so its fixed
 * reader has no figures and it tests nothing (balancesByPartner says whether it is
 * on; partnerTestsApply whether it applies now).
 */
export function partnerCriteriaSet(c) {
  const ct = buildPartnerTester(normalizeCriteria(c || {}), { atheistListProcessed: true, balancerSlices: () => null })
  return ct.failAll || ct.testers.length > 0
}

/**
 * Whether a search in MFI Only narrows its loans to matching partners with this
 * context: a partner criterion is set, or balance by partner has its list (from the
 * lender's portfolio in the browser, resolved into a feed's criteria on the server).
 * The result list, the histograms and the range totals all judge it this way.
 */
function partnerTestsApply(criteria, ctx) {
  if (partnerCriteriaSet(criteria)) return true
  return balancesByPartner(criteria) && Array.isArray(portfolioBalancer(criteria.portfolio?.pb_partner, 'partner', ctx)?.values)
}

/**
 * Balance by partner is on. Its partner list is worked out from the lender's
 * portfolio in the browser and arrives after the search does; until then it tests
 * nothing. It means MFI Only from the moment it is on, not only once it tests
 * something: judged by its tests alone, a search that balances by partner reads as
 * Both while the list loads, has Both written into it as it enters the store, and
 * never balances. The assistant reads it the same way (applyModelPartnerIntent in
 * aiChat.mjs).
 */
export function balancesByPartner(c) {
  return !!c?.portfolio?.pb_partner?.enabled
}

/** 'both' | 'mfi' | 'direct' for these criteria (see the note above). */
export function resolvePartnerMode(c) {
  const stored = c?.partner?.direct
  if (PARTNER_MODES.has(stored)) return stored
  return partnerCriteriaSet(c) || balancesByPartner(c) ? 'mfi' : 'both'
}

/**
 * A list's mode as the filter reads it (addAnyAllNoneTester): no mode of its own (or any
 * other empty value) is the default, and otherwise only these three words; with anything
 * else, a list or a number included, the filter applies nothing (null).
 */
export function listModeOf(field, raw) {
  if (!raw) return listModeDefault(field)
  return raw === 'any' || raw === 'all' || raw === 'none' ? raw : null
}

/**
 * A list has values when it has an entry the filter applies (listEntries): a list of blank
 * or unreadable entries selects nothing, and the filter applies none (addAnyAllNoneTester).
 */
export function listHasValues(v) {
  return listEntries(v).length > 0
}

/**
 * A list's entries as text, the way Array.prototype.join writes them (null and undefined as
 * ''). An entry that cannot be read as text (an object whose toString throws) is left out,
 * where join itself throws.
 */
export function entryTexts(list) {
  return list.flatMap((e) => {
    if (e == null) return ['']
    try {
      return [String(e)]
    } catch {
      return []
    }
  })
}

/** A list value as text: an array joined with ',' (entryTexts), anything else as given. */
export function listText(v) {
  return Array.isArray(v) ? entryTexts(v).join(',') : v
}

/**
 * The entries of a list given as comma-separated text or an array (listText), each without
 * the spaces around it, leaving out blank ones: "Monthly, Irregularly" is two choices, as the
 * summary reads it.
 */
export function listEntries(v) {
  const text = listText(v)
  return typeof text === 'string' ? text.split(',').map((e) => e.trim()).filter((e) => e !== '') : []
}

/**
 * The partner-country list's mode as the partner tester reads it: "all" and "none" as given,
 * anything else "any". This list is the Partners page's filter and is read apart from listModeOf,
 * which applies a list under a mode it does not know as nothing; this one it applies as Any.
 */
export function partnerCountryMode(raw) {
  return raw === 'all' || raw === 'none' ? raw : 'any'
}

/** A value as text (String), and '' for one that cannot be read as text (an object whose toString throws). */
export function valueText(v) {
  return entryTexts([v])[0] ?? ''
}

/**
 * The partner ids a partners filter names: comma-separated text, a number, or a list of
 * either (nested lists included, however deep: read with a stack of its own, not recursion,
 * which a JSON nesting of a few thousand levels overflows). A number is the id it holds, whole
 * part only; text is read entry by entry with parseInt. Blank or unreadable entries name none.
 * A number is not read through its text: 1e21 is written "1e+21", which parseInt reads as 1.
 */
export function partnerIds(v) {
  if (!v) return []
  const ids = []
  const pending = [v]
  while (pending.length > 0) {
    const e = pending.pop()
    if (typeof e === 'number') {
      if (Number.isFinite(e)) ids.push(Math.trunc(e))
    } else if (Array.isArray(e)) {
      for (let i = e.length - 1; i >= 0; i--) pending.push(e[i])
    } else {
      for (const id of valueText(e).split(',')) {
        const n = parseInt(id, 10)
        if (Number.isFinite(n)) ids.push(n)
      }
    }
  }
  return ids
}

/** Ids written in digits (BigInt), which parseInt reads back as the same id; String(1e21) is "1e+21". */
const idTexts = (ids) => ids.map((id) => BigInt(id).toString())

/** The partner ids a partners filter names (partnerIds), each written in digits. */
export function partnerIdTexts(v) {
  return idTexts(partnerIds(v))
}

/**
 * The social performance ids a filter names: the entries of comma-separated text, or of a list
 * read as the text it joins to (listText, as fixUpgrades upgrades a search saved with one), that
 * are numbers. A number alone names none.
 */
export function socialPerformanceIds(v) {
  const text = listText(v)
  if (typeof text !== 'string') return []
  return text
    .split(',')
    .filter((sp) => sp.trim() !== '' && !Number.isNaN(Number(sp)))
    .map((sp) => parseInt(sp, 10))
    .filter(Number.isFinite)
}

/** The social performance ids a filter names (socialPerformanceIds), each written in digits. */
export function socialPerformanceIdTexts(v) {
  return idTexts(socialPerformanceIds(v))
}

/**
 * Whether a field's list has an entry the filter applies, so its Any/All/None applies to
 * something: partner and social performance ids as the partner tester parses them
 * (partnerIds, socialPerformanceIds), any other list as listHasValues reads it.
 */
export function fieldListHasValues(field, v) {
  if (field === 'partners') return partnerIds(v).length > 0
  if (field === 'social_performance') return socialPerformanceIds(v).length > 0
  return listHasValues(v)
}

/**
 * The words a name or use search looks for (addArrayAllStartWithTester): runs of letters,
 * digits and underscores in the ASCII range. Text with none (punctuation, or a script
 * outside that range) searches for nothing, so it is no filter.
 */
export function searchTerms(text) {
  return typeof text === 'string' ? text.match(/(\w+)/g) ?? [] : []
}

/** A range bound as the filter reads it; an absent, empty or unreadable one leaves that end open. */
export function rangeBound(v) {
  if (v === undefined || v === null || v === '') return null
  const n = toNumber(v)
  return Number.isFinite(n) ? n : null
}

/**
 * How many results a cap keeps: a whole number of at least 1 (floored); anything else
 * (none, 0, -1, text) caps nothing (null). The filter, the chips and the assistant read it so.
 */
export function resultsCap(v) {
  if (v === undefined || v === null || v === '') return null
  const n = toNumber(v)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null
}

/** Whether a yes/no filter (addThreeStateTester) applies: only 'true' and 'false' do. */
export function threeStateSet(v) {
  return v === 'true' || v === 'false'
}

const LOAN_LISTS = ['sector', 'activity', 'country_code', 'themes', 'tags']
const LOAN_SINGLES = ['bonus_credit_eligibility', 'repayment_interval', 'currency_exchange_loss_liability']
// Of those, the lists with no Any/All/None of their own: a loan matches any one entry.
export const LOAN_ANY_LISTS = new Set(['repayment_interval', 'currency_exchange_loss_liability'])
const PARTNER_FIELDS = ['region', 'social_performance', 'religion', 'partners', 'charges_fees_and_interest']

/**
 * The loan and partner filters that constrain this search, by id ('loan.sector',
 * 'loan.loan_amount' for a range, 'partner.direct' for MFI Only or Direct Only): each one
 * the filter applies, and nothing it carries without applying. The page lists these as
 * the filters the lender can remove (activeCriteria in src/lib/criteriaActive.ts, which
 * adds the portfolio filters), and the assistant names those an edit turned off
 * (aiChat.mjs), so the two cannot disagree on what is in force.
 */
export function activeFilterIds(c) {
  const loan = c?.loan ?? {}
  const partner = c?.partner ?? {}
  const out = []
  for (const k of LOAN_LISTS) {
    if (listHasValues(loan[k]) && listModeOf(k, loan[`${k}_all_any_none`]) !== null) out.push(`loan.${k}`)
  }
  for (const base of LOAN_RANGE_FIELDS) {
    if (rangeBound(loan[`${base}_min`]) != null || rangeBound(loan[`${base}_max`]) != null) out.push(`loan.${base}`)
  }
  for (const k of LOAN_SINGLES) {
    if (LOAN_ANY_LISTS.has(k) ? listHasValues(loan[k]) : threeStateSet(loan[k])) out.push(`loan.${k}`)
  }
  for (const k of ['name', 'use']) if (searchTerms(loan[k]).length > 0) out.push(`loan.${k}`)
  // Unset, the group is Partner, as the panel shows it; a group the filter does not know limits nothing.
  const lt = loan.limit_to
  if (lt && lt.enabled && LIMIT_BY_VALUES.includes(lt.limit_by ?? 'Partner')) out.push('loan.limit_to')
  if (resultsCap(loan.limit_results) != null) out.push('loan.limit_results')
  // Both is no filter at all; MFI Only and Direct Only are.
  const mode = resolvePartnerMode(c)
  if (mode !== 'both') out.push('partner.direct')
  // Partner criteria apply only in MFI Only; in Both and Direct Only they are kept but change nothing.
  if (mode !== 'mfi') return out
  for (const k of PARTNER_FIELDS) {
    const v = partner[k]
    // A list filters only with values the filter reads and a mode it knows: partner and social
    // performance ids as the partner tester parses them (partnerIds, socialPerformanceIds).
    const isList = FIELD_GROUP.get(`${k}_all_any_none`) === 'partner'
    const applies = !isList ? threeStateSet(v) : fieldListHasValues(k, v) && listModeOf(k, partner[`${k}_all_any_none`]) !== null
    if (applies) out.push(`partner.${k}`)
  }
  // The countries a partner works in: the Partners page's filter, which reaches a search only in an imported one.
  if (listEntries(partner.country_code).length > 0) out.push('partner.country_code')
  for (const base of PARTNER_RANGE_FIELDS) {
    if (INERT_FIELDS.includes(base)) continue
    if (rangeBound(partner[`${base}_min`]) != null || rangeBound(partner[`${base}_max`]) != null) out.push(`partner.${base}`)
  }
  return out
}

/** The same criteria with the mode written in, so lifting one criterion to measure it cannot change the mode. */
function withResolvedMode(c) {
  const criteria = normalizeCriteria(c || {})
  criteria.partner.direct = resolvePartnerMode(criteria)
  return criteria
}

/**
 * The partner filters a search keeps without applying them: in Both and Direct Only, each
 * filter MFI Only would apply (by its activeFilterIds id, 'partner.partner_risk_rating'), and
 * balance by partner while it is on ('portfolio.pb_partner'). Empty in MFI Only, where they
 * apply. A Direct loan has no field partner, so none of these can change which Direct loans match.
 */
export function partnerFiltersHeld(c) {
  if (resolvePartnerMode(c) === 'mfi') return []
  const asMfi = { ...c, partner: { ...(c?.partner ?? {}), direct: 'mfi' } }
  const held = activeFilterIds(asMfi).filter((id) => id.startsWith('partner.') && id !== 'partner.direct')
  if (balancesByPartner(c)) held.push('portfolio.pb_partner')
  return held
}

/**
 * The search with one filter in force lifted, the filter named by its activeFilterIds id. The
 * mode is written in first, so lifting a partner criterion of an old search cannot change it;
 * lifting partner.direct is Both, as the page's removable filter does (criteriaActive.ts).
 */
export function withoutFilter(c, id) {
  const criteria = withResolvedMode(c)
  const dot = id.indexOf('.')
  const group = id.slice(0, dot)
  const key = id.slice(dot + 1)
  if (id === 'partner.direct') {
    criteria.partner.direct = 'both'
    return criteria
  }
  // A range goes by its two ends and a list with its Any/All/None; a key is never both.
  for (const k of [key, `${key}_all_any_none`, `${key}_min`, `${key}_max`]) delete criteria[group]?.[k]
  return criteria
}

/**
 * For each filter in force, how many loans the search returns with that one filter lifted and
 * every other kept (filterLoans, so the result caps count), most first. For a search that
 * returns no loan, the entries above 0 are the filters that keep every loan out on their own;
 * when none is above 0, several filters together exclude every loan. The portfolio filters,
 * which apply in the browser, are not among them.
 */
export function loansWithoutEachFilter(c, ctx) {
  return activeFilterIds(c)
    .map((id) => ({ id, count: filterLoans(withoutFilter(c, id), ctx).length }))
    .sort((a, b) => b.count - a.count)
}

// ---------------------------------------------------------------------------
// Loan filtering + sort + limit. Returns the matching loans.
// ctx: { loans, activePartners, atheistListProcessed, lenderId, lenderLoans, balancerSlices }
// ---------------------------------------------------------------------------
export function filterLoans(c, ctx) {
  const criteria = normalizeCriteria(c)
  let filtered = matchingLoans(criteria, ctx)

  const caps = resultCaps(criteria)
  if (caps?.perGroup) {
    const { count, groupOf } = caps.perGroup
    filtered = groupBy(filtered, groupOf).flatMap((g) => sortLoans(g, criteria.loan.sort).slice(0, count))
  }

  filtered = sortLoans(filtered, criteria.loan.sort)

  if (caps?.first != null) filtered = filtered.slice(0, caps.first)

  return filtered
}

/** The loans every test of the search passes: filterLoans before its result caps and sort. */
export function matchingLoans(c, ctx) {
  const ct = buildLoanTester(normalizeCriteria(c), ctx, true)
  return (ctx.loans || []).filter((loan) => ct.allPass(loan))
}

// ---------------------------------------------------------------------------
// Result caps: the steps after the tests that keep only part of what matches.
// "Limit to N per <group>" keeps the first N loans of each group, and
// limit_results the first N of the list. Which loans they keep depends on the
// sort; how MANY does not: min(N, loans in the group) for each group, then at
// most limit_results. So a count of what a choice would return needs only the
// matching loans and their groups, never a sort. filterLoans applies the caps,
// and every count that says what a choice returns counts through them (the
// dropdowns' option counts, rangeCounter, the per-bar counts of rangeDistributions).
// ---------------------------------------------------------------------------
// A loan with no location groups under no country: the counts group every loaded
// loan, not only the ones that match, so a group key must never throw.
const LIMIT_GROUP_OF = new Map([
  ['Partner', (l) => l.partner_id],
  ['Country', (l) => l.location?.country_code],
  ['Activity', (l) => l.activity],
  ['Sector', (l) => l.sector],
])

/**
 * The search's result caps, or null when it has none:
 * { perGroup: { count, groupOf } | null, first: number | null }.
 * groupOf gives the key filterLoans groups a loan under ("Limit to N per ...").
 */
export function resultCaps(c) {
  const loan = c?.loan ?? {}
  const limitTo = loan.limit_to
  // Unset, the group is Partner, as the panel shows it and an address writes it.
  // A group the filter does not know limits nothing.
  const groupOf = limitTo?.enabled ? LIMIT_GROUP_OF.get(limitTo.limit_by ?? 'Partner') : undefined
  // A cap is a whole number of at least 1; anything else (0, -1, text) caps nothing.
  const first = resultsCap(loan.limit_results)
  if (!groupOf && first == null) return null
  return { perGroup: groupOf ? { count: limitToCount(limitTo), groupOf } : null, first }
}

/** How many of `loans` (loans that match) the caps keep: the length filterLoans would return. */
export function cappedCount(loans, caps) {
  const groups = capGroups(caps, loans)
  if (groups) for (const id of groups.index) groups.tally[id] += 1
  return keptCount(loans.length, groups?.tally, caps)
}

// Numbers the cap group of each of `loans` once (null without a per-group cap), so a
// count repeated on every step of a drag tallies into an array, not a map.
function capGroups(caps, loans) {
  if (!caps?.perGroup) return null
  const ids = new Map()
  const index = new Int32Array(loans.length)
  for (let i = 0; i < loans.length; i++) {
    const key = caps.perGroup.groupOf(loans[i])
    let id = ids.get(key)
    if (id === undefined) {
      id = ids.size
      ids.set(key, id)
    }
    index[i] = id
  }
  return { index, ids, tally: new Int32Array(ids.size) }
}

// What the caps keep of `matching` loans, `tally` holding how many fall in each group.
function keptCount(matching, tally, caps) {
  let kept = matching
  if (tally) {
    kept = 0
    const per = caps.perGroup.count
    for (const n of tally) kept += n < per ? n : per
  }
  return caps?.first != null && kept > caps.first ? caps.first : kept
}

/**
 * option -> how many loans choosing that option alone would return, through the
 * result caps. `loans` match every other criterion (before caps); each counts
 * once under every option `optionsOf` gives it. Without caps this is a plain tally.
 */
export function cappedOptionCounts(loans, optionsOf, caps) {
  const matching = new Map()
  const perGroup = caps?.perGroup
  // option -> (cap group -> loans)
  const byGroup = perGroup ? new Map() : null
  for (const loan of loans) {
    const options = optionsOf(loan)
    if (!options.length) continue
    const group = perGroup ? perGroup.groupOf(loan) : undefined
    for (const option of options) {
      matching.set(option, (matching.get(option) ?? 0) + 1)
      if (!byGroup) continue
      let groups = byGroup.get(option)
      if (!groups) byGroup.set(option, (groups = new Map()))
      groups.set(group, (groups.get(group) ?? 0) + 1)
    }
  }
  const out = []
  for (const [option, n] of matching) {
    out.push([option, caps ? keptCount(n, byGroup?.get(option).values(), caps) : n])
  }
  // fromEntries defines each key as its own property, so an option named like an
  // Object member ("constructor", "__proto__") is counted like any other.
  return Object.fromEntries(out)
}

// Every loan test the criteria imply. `withPartnerMembership` false leaves out
// the "belongs to a matching partner" test so rangeDistributions can judge the
// partner side per range instead of as one yes/no.
function buildLoanTester(criteria, ctx, withPartnerMembership) {
  const ct = new CritTester(criteria.loan)

  ct.addAnyAllNoneTester('sector', null, listModeDefault('sector'), (l) => l.sector)
  ct.addAnyAllNoneTester('activity', null, listModeDefault('activity'), (l) => l.activity)
  ct.addAnyAllNoneTester('country_code', null, listModeDefault('country_code'), (l) => l.location.country_code)
  ct.addAnyAllNoneTester('tags', null, listModeDefault('tags'), (l) => l.kls_tags, true)
  ct.addAnyAllNoneTester('themes', null, listModeDefault('themes'), (l) => l.themes, true)

  // Read as every other list is (listEntries), so the page and a feed read from its address
  // apply one list. Not compared as given: an entry holding two choices ("lender,shared")
  // would match no loan while the address, written as text, names both.
  ct.addFieldContainsOneOfArrayTester(listEntries(criteria.loan.repayment_interval), (l) => l.terms.repayment_interval ?? 'unknown')
  ct.addFieldContainsOneOfArrayTester(listEntries(criteria.loan.currency_exchange_loss_liability), (l) => l.terms.loss_liability?.currency_exchange)

  ct.addRangeTesters('repaid_in', (l) => l.kls_repaid_in)
  // Loans from the KivaLens server carry borrower_count; loans read straight
  // from Kiva's API carry only the borrowers themselves.
  ct.addRangeTesters('borrower_count', (l) => l.borrower_count ?? l.borrowers?.length)
  ct.addRangeTesters('percent_female', (l) => l.kl_percent_women)
  ct.addRangeTesters('age', (l) => l.kls_age)
  ct.addRangeTesters('still_needed', (l) => l.kl_still_needed)
  ct.addRangeTesters('loan_amount', (l) => l.loan_amount)
  ct.addRangeTesters('dollars_per_hour', (l) => dollarsPerHour(l))
  ct.addRangeTesters('percent_funded', (l) => l.kl_percent_funded)
  ct.addRangeTesters('expiring_in_days', (l) => valOf(l.kl_expiring_in_days))
  ct.addRangeTesters('disbursal_in_days', (l) => valOf(l.kl_disbursal_in_days))

  ct.addWordPrefixTester(criteria.loan.use, (l) => l.kls_use_or_descr_arr, criteria.loan.use_all_any_none)
  ct.addWordPrefixTester(criteria.loan.name, (l) => l.kl_name_arr, criteria.loan.name_all_any_none)

  const mode = resolvePartnerMode(criteria)
  if (mode === 'direct') {
    ct.testers.push((l) => l.partner_id == null)
  } else if (mode === 'mfi') {
    ct.testers.push((l) => l.partner_id != null)
    // Left out for rangeDistributions, which judges the partner side range by range.
    if (withPartnerMembership && partnerTestsApply(criteria, ctx)) {
      const matching = new Set(filterPartnerIds(criteria, ctx))
      if (matching.size === 0) ct.failAll = true
      else ct.testers.push((l) => matching.has(l.partner_id))
    }
  }
  // both: no partner-side test — every loan, and partner criteria are not applied.

  if (criteria.portfolio.exclude_portfolio_loans === 'true' && ctx.lenderId && ctx.lenderLoans?.[ctx.lenderId]?.length) {
    ct.addFieldNotContainsOneOfArrayTester(ctx.lenderLoans[ctx.lenderId], (l) => l.id)
  }

  ct.addBalancer(portfolioBalancer(criteria.portfolio.pb_sector, 'sector', ctx), (l) => l.sector)
  ct.addBalancer(portfolioBalancer(criteria.portfolio.pb_country, 'country', ctx), (l) => l.location.country)
  ct.addBalancer(portfolioBalancer(criteria.portfolio.pb_activity, 'activity', ctx), (l) => l.activity)
  // pb_region: derive each loan's region NAME from its country via partner country
  // data (partner.countries[].region are names like "South America", matching the
  // supergraph region slices). Built only when the region balancer is enabled.
  if (criteria.portfolio.pb_region?.enabled) {
    const regionByCode = {}
    for (const p of ctx.activePartners || []) {
      for (const c of p.countries || []) {
        if (c?.iso_code && c.region) regionByCode[c.iso_code] = c.region
      }
    }
    ct.addBalancer(portfolioBalancer(criteria.portfolio.pb_region, 'region', ctx), (l) => regionByCode[l.location?.country_code])
  }
  // pb_gender: bucket by majority-women share to match the supergraph Female/Male slices.
  ct.addBalancer(portfolioBalancer(criteria.portfolio.pb_gender, 'gender', ctx), (l) => ((l.kl_percent_women ?? 0) >= 50 ? 'Female' : 'Male'))
  ct.addThreeStateTester(criteria.loan.bonus_credit_eligibility, (l) => l.bonus_credit_eligibility === true)

  ct.testers.push(isFundraising)

  return ct
}

/**
 * A loan that can still be lent to: Kiva lists it as fundraising and it is not
 * fully funded. Every search applies it, and the count bar's total counts it too,
 * so "Showing X of Y" measures both against the same thing. A loan that funds
 * while the page is open stays loaded (its open detail must survive) but is no
 * longer counted in either.
 */
export const isFundraising = (l) => l.status === 'fundraising' && (l.funded_amount ?? 0) < l.loan_amount

const normalizeCriteria = (c) => ({
  loan: { ...(c.loan ?? {}) },
  partner: { ...(c.partner ?? {}) },
  portfolio: { ...(c.portfolio ?? {}) },
})


// ---------------------------------------------------------------------------
// Range distributions — for every range slider at once, how the loans that
// match ALL THE OTHER criteria are spread along that slider's scale.
//
// A slider's own min/max is left out of its own histogram: the histogram shows
// what widening or narrowing that slider would gain or lose, which a histogram
// clipped to the current selection could not. One pass does it: a loan that
// passes everything counts for every slider; a loan kept out by exactly one
// range counts for that slider only; anything else counts for none. Partner
// ranges are judged through the loan's partner, and their histograms count
// LOANS, because loans are what the search returns.
//
// specs: { loan: { critName: BinSpec }, partner: { critName: BinSpec } }
//   BinSpec = { min, max, count, discrete }   (see binIndex)
// returns: { loan: { critName: number[] }, partner: { critName: number[] },
//            shown?: { loan: {...}, partner: {...} } }
//
// The result-list steps after the tests (limit-per-group, limit_results, sort)
// are not part of the population: the bars describe what matches, which is what
// the slider cuts through. A search with result caps also gets `shown`: per bar,
// how many loans choosing that bar's values alone would return, through the caps
// as filterLoans applies them. The bars stay heights of what matches (a cap would
// flatten them all to its size), and a bar's hint states the capped number.
// ---------------------------------------------------------------------------
export function rangeDistributions(c, ctx, specs) {
  const criteria = withResolvedMode(c)
  const loanSpecs = Object.entries(specs.loan ?? {})
  const partnerSpecs = Object.entries(specs.partner ?? {})
  const out = { loan: {}, partner: {} }
  for (const [key, spec] of loanSpecs) out.loan[key] = new Array(spec.count).fill(0)
  for (const [key, spec] of partnerSpecs) out.partner[key] = new Array(spec.count).fill(0)

  const loanCt = buildLoanTester(criteria, ctx, false)

  // Partners are judged one by one only when partner criteria actually apply: MFI
  // mode with at least one set, or balance by partner with its list, as the result
  // list judges it (partnerTestsApply). In Both and Direct they are kept but not
  // applied, and the loan tester's own partner_id test already sorts MFI from Direct.
  const partnersConstrain = criteria.partner.direct === 'mfi' && partnerTestsApply(criteria, ctx)
  const partnerCt = buildPartnerTester(criteria, ctx)
  const partnerById = new Map()
  const partnerFailing = new Map()
  for (const p of ctx.partnerPool || ctx.activePartners || []) {
    partnerById.set(p.id, p)
    if (partnersConstrain) partnerFailing.set(p.id, partnerCt.soleFailingRange(p))
  }

  // Three loan values are computed from dates on every read. The filter reads
  // them only when their slider is set; the histograms read them for every
  // loan, every time, and they were two thirds of the cost. They move by the
  // day (or, for $/hour, by the funding resync), so a minute-old value is exact
  // enough for a bar chart. The filter itself never uses this cache.
  const now = Date.now()
  const loanValue = {}
  for (const [key] of loanSpecs) {
    const selector = loanCt.ranges[key]
    loanValue[key] = selector && SLOW_LOAN_RANGES.has(key) ? briefly(key, selector, now) : selector
  }

  const loansAtPartner = new Map()

  // With a per-group cap, each bar also tallies its loans by cap group (flat
  // arrays: bar * groups + group), and each partner its loans by group.
  const caps = resultCaps(criteria)
  const allLoans = ctx.loans || []
  const groups = capGroups(caps, allLoans)
  const width = groups ? groups.ids.size : 0
  const byGroup = groups ? { loan: {}, partner: {} } : null
  if (byGroup) {
    for (const [key, spec] of loanSpecs) byGroup.loan[key] = new Int32Array(spec.count * width)
    for (const [key, spec] of partnerSpecs) byGroup.partner[key] = new Int32Array(spec.count * width)
  }
  const groupsAtPartner = new Map()

  for (let at = 0; at < allLoans.length; at++) {
    const loan = allLoans[at]
    const loanFail = loanCt.soleFailingRange(loan)
    if (loanFail === null) continue
    const partner = loan.partner_id == null ? undefined : partnerById.get(loan.partner_id)
    let partnerFail = ''
    if (partnersConstrain) {
      // Mirrors filterLoans: the loan's partner must be one of the matching partners.
      partnerFail = partner ? partnerFailing.get(loan.partner_id) : null
      if (partnerFail === null || partnerFail === undefined) continue
    }
    if (loanFail && partnerFail) continue // kept out by two different ranges

    for (const [key, spec] of loanSpecs) {
      if (partnerFail || (loanFail && loanFail !== key)) continue
      const selector = loanValue[key]
      const i = selector ? binIndex(selector(loan), spec) : -1
      if (i < 0) continue
      out.loan[key][i] += 1
      if (byGroup) byGroup.loan[key][i * width + groups.index[at]] += 1
    }
    // A partner's value is the same for all its loans: tally the loans here and
    // bin once per partner below, instead of once per loan per partner slider.
    if (partner && !loanFail) {
      loansAtPartner.set(partner, (loansAtPartner.get(partner) ?? 0) + 1)
      if (byGroup) {
        let tally = groupsAtPartner.get(partner)
        if (!tally) groupsAtPartner.set(partner, (tally = new Map()))
        const id = groups.index[at]
        tally.set(id, (tally.get(id) ?? 0) + 1)
      }
    }
  }

  for (const [partner, loans] of loansAtPartner) {
    const partnerFail = partnersConstrain ? partnerFailing.get(partner.id) : ''
    for (const [key, spec] of partnerSpecs) {
      if (partnerFail && partnerFail !== key) continue
      const selector = partnerCt.ranges[key]
      const i = selector ? binIndex(selector(partner), spec) : -1
      if (i < 0) continue
      out.partner[key][i] += loans
      if (byGroup) for (const [id, n] of groupsAtPartner.get(partner)) byGroup.partner[key][i * width + id] += n
    }
  }

  if (caps) {
    out.shown = { loan: {}, partner: {} }
    for (const side of ['loan', 'partner']) {
      for (const [key, bars] of Object.entries(out[side])) {
        const tallies = byGroup?.[side][key]
        out.shown[side][key] = bars.map((n, i) => keptCount(n, tallies?.subarray(i * width, (i + 1) * width), caps))
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Range totals: how many results one range slider would give at ANY position of
// its handles, answered fast enough to follow a handle while it is dragged.
//
// rangeCounter() makes one pass with the slider's own min/max lifted and keeps
// what matches every other criterion. The function it returns then judges a
// candidate (min, max) with the engine's OWN tests for that range, built the
// same way a search builds them, and counts what matches through the search's
// result caps (limit per group, limit_results), so a total is the length of the
// list that search returns. null = no limit at that end, as in saved criteria.
// count.detail(min, max) gives { shown, matching }: the total, and what matches
// before the caps, so a hint can say what a cap holds back.
//
// group: 'loan' | 'partner'. unit 'loans' counts loans (a partner range is judged
// through each loan's partner, as the histograms count); unit 'partners' counts
// the partner pool, with `accept` as the Partners page's name search.
// ---------------------------------------------------------------------------
export function rangeCounter(c, ctx, group, key, { unit = 'loans', accept } = {}) {
  // The mode is read before the slider's own range is lifted: lifting the only
  // partner criterion of an old search must not turn it from MFI into Both.
  const lifted = unit === 'partners' ? normalizeCriteria(c || {}) : withResolvedMode(c)
  delete lifted[group][`${key}_min`]
  delete lifted[group][`${key}_max`]
  const withRange = (min, max) => {
    const next = normalizeCriteria(lifted)
    if (min != null) next[group][`${key}_min`] = min
    if (max != null) next[group][`${key}_max`] = max
    return next
  }
  const rangeTests = (tester) => tester.testers.filter((fn) => fn.rangeKey === key)
  const passes = (tests, entity) => tests.every((fn) => fn(entity))

  if (unit === 'partners') {
    // The Partners page lists partners; result caps are loan criteria.
    const population = filterPartners(lifted, ctx).filter((p) => !accept || accept(p))
    return totalsOf((min, max) => {
      const tests = rangeTests(buildPartnerTester(withRange(min, max), ctx))
      const n = population.reduce((sum, p) => sum + (passes(tests, p) ? 1 : 0), 0)
      return { shown: n, matching: n }
    })
  }

  const matcher = buildLoanTester(lifted, ctx, true)
  const population = (ctx.loans || []).filter((loan) => matcher.allPass(loan))
  const caps = resultCaps(lifted)
  const groups = capGroups(caps, population)
  // Counts the population loans at the given indexes (all of them without one) through the caps.
  const tallied = (indexes) => {
    const matching = indexes ? indexes.length : population.length
    if (groups) {
      groups.tally.fill(0)
      if (indexes) for (const i of indexes) groups.tally[groups.index[i]] += 1
      else for (const id of groups.index) groups.tally[id] += 1
    }
    return { shown: keptCount(matching, groups?.tally, caps), matching }
  }

  if (group === 'loan') {
    return totalsOf((min, max) => {
      const tests = rangeTests(buildLoanTester(withRange(min, max), ctx, false))
      const indexes = []
      for (let i = 0; i < population.length; i++) if (passes(tests, population[i])) indexes.push(i)
      return tallied(indexes)
    })
  }

  // A partner range on the loan search. Outside MFI mode partner criteria are kept
  // but not applied, so moving one changes nothing.
  if (lifted.partner.direct !== 'mfi') {
    const all = tallied(null)
    return totalsOf(() => all)
  }
  // With no other partner criterion, a range at "no limit" leaves MFI as simply
  // "has a partner" — which also counts a loan whose partner is not in the pool.
  const othersSet = partnerTestsApply(lifted, ctx)
  const partnerById = new Map((ctx.partnerPool || ctx.activePartners || []).map((p) => [p.id, p]))
  // partner -> indexes of its loans in the population
  const loansAt = new Map()
  population.forEach((loan, i) => {
    const partner = partnerById.get(loan.partner_id)
    if (!partner) return
    const at = loansAt.get(partner)
    if (at) at.push(i)
    else loansAt.set(partner, [i])
  })
  return totalsOf((min, max) => {
    if (min == null && max == null && !othersSet) return tallied(null)
    const tests = rangeTests(buildPartnerTester(withRange(min, max), ctx))
    const indexes = []
    for (const [partner, at] of loansAt) if (passes(tests, partner)) for (const i of at) indexes.push(i)
    return tallied(indexes)
  })
}

// A range counter: called, the total; .detail, the total and what matches before the caps.
function totalsOf(detail) {
  const count = (min, max) => detail(min, max).shown
  count.detail = detail
  return count
}

// ---------------------------------------------------------------------------
// What the count bar explains under "Showing X of Y": loans that match every
// OTHER current criterion but are not shown because of the MFI/Direct mode or
// because the lender has already lent to them, counted with the tests only
// (before sort and result limits); and the matching loans the search's own result
// caps leave out (heldByCaps). Each is 0 when it does not apply.
// ---------------------------------------------------------------------------
function countMatching(criteria, ctx) {
  const ct = buildLoanTester(criteria, ctx, true)
  let n = 0
  for (const loan of ctx.loans || []) if (ct.allPass(loan)) n += 1
  return n
}

/**
 * The balancers whose figures what the search shows depends on: those it applies
 * (balancersInUse), and in Direct Only those of the MFI Only search the count bar measures
 * (partnerModeGaps' MFI loans not shown), where balance by partner applies. The page waits
 * on these (getPendingFilterReasons) and filters again when one arrives (applyBalancerData);
 * balance by partner kept on in Both changes neither the list nor a count.
 */
export function balancersCounted(c) {
  const used = balancersInUse(c)
  if (resolvePartnerMode(c) !== 'direct') return used
  const asMfi = { ...c, partner: { ...(c?.partner ?? {}), direct: 'mfi' } }
  for (const [sliceBy, include] of balancersInUse(asMfi)) {
    if (!used.some(([s, i]) => s === sliceBy && i === include)) used.push([sliceBy, include])
  }
  return used
}

export function partnerModeGaps(c, ctx) {
  const criteria = withResolvedMode(c)
  const mode = criteria.partner.direct
  const as = (direct) => ({ ...criteria, partner: { ...criteria.partner, direct } })
  const matching = matchingLoans(criteria, ctx)
  const shown = matching.length
  const caps = resultCaps(criteria)

  let alreadyLentHidden = 0
  if (criteria.portfolio.exclude_portfolio_loans === 'true') {
    const withLent = { ...criteria, portfolio: { ...criteria.portfolio, exclude_portfolio_loans: 'false' } }
    alreadyLentHidden = Math.max(0, countMatching(withLent, ctx) - shown)
  }
  return {
    mode,
    directNotShown: mode === 'mfi' ? countMatching(as('direct'), ctx) : 0,
    mfiNotShown: mode === 'direct' ? countMatching(as('mfi'), ctx) : 0,
    alreadyLentHidden,
    heldByCaps: caps ? shown - cappedCount(matching, caps) : 0,
  }
}

const SLOW_LOAN_RANGES = new Set(['dollars_per_hour', 'expiring_in_days', 'disbursal_in_days'])
const BRIEFLY_MS = 60_000
const brieflyCache = {}

// selector, remembered per loan object for a minute (see rangeDistributions).
function briefly(key, selector, now) {
  const cache = (brieflyCache[key] ??= new WeakMap())
  return (loan) => {
    const hit = cache.get(loan)
    if (hit && now - hit.at < BRIEFLY_MS) return hit.value
    const value = selector(loan)
    cache.set(loan, { at: now, value })
    return value
  }
}

// Where a value falls among a slider's bins, or -1 when it has no number.
// discrete: one bin per slider stop (count = stops); a value belongs to the
//   stop at or below it, so 1.4 years sits in the 1.25 bar, not the 1.5 one
//   (nearest-stop rounding would show it under a stop its own min would reject).
// otherwise: `count` equal-width bins across [min, max].
// A value past either end lands in the end bin, because a handle resting at
// the end of its slider means "no limit" and still includes that loan.
export function binIndex(value, spec) {
  const n = typeof value === 'number' ? value : parseFloat(value)
  if (Number.isNaN(n)) return -1
  const at = (n - spec.min) / (spec.max - spec.min)
  // The nudge keeps a value that sits exactly on a bar's lower edge in that bar:
  // 5800 / 10000 * 50 is 28.999999999999996 in floating point, not 29.
  const i = Math.floor(at * (spec.discrete ? spec.count - 1 : spec.count) + 1e-9)
  return i < 0 ? 0 : i >= spec.count ? spec.count - 1 : i
}

// The same histograms for the Partners page, where the population is PARTNERS:
// per slider, the partners in the pool that match every other partner
// criterion. `accept` carries any test the engine does not own (the page's
// name search). specs: { critName: BinSpec }; returns { critName: number[] }.
export function partnerRangeDistributions(c, ctx, specs, accept) {
  const entries = Object.entries(specs ?? {})
  const out = {}
  for (const [key, spec] of entries) out[key] = new Array(spec.count).fill(0)
  const ct = buildPartnerTester(normalizeCriteria(c), ctx)
  for (const partner of ctx.partnerPool || ctx.activePartners || []) {
    if (accept && !accept(partner)) continue
    const failing = ct.soleFailingRange(partner)
    if (failing === null) continue
    for (const [key, spec] of entries) {
      if (failing && failing !== key) continue
      const selector = ct.ranges[key]
      const i = selector ? binIndex(selector(partner), spec) : -1
      if (i >= 0) out[key][i] += 1
    }
  }
  return out
}

// The numbers the partners in the pool have for the given partner ranges, read
// through the same selectors the filter uses (so "fundraising_loan_count" is the
// live count of fundraising loans, not a field). A slider whose scale follows
// the data (years on Kiva keeps growing) derives its upper end from these.
export function partnerRangeValues(ctx, keys) {
  const ct = buildPartnerTester(normalizeCriteria({}), ctx)
  const pool = ctx.partnerPool || ctx.activePartners || []
  const out = {}
  for (const key of keys) {
    const selector = ct.ranges[key]
    out[key] = []
    if (!selector) continue
    for (const partner of pool) {
      const v = selector(partner)
      const n = typeof v === 'number' ? v : parseFloat(v)
      if (Number.isFinite(n)) out[key].push(n)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// What each option of a partner dropdown would mean for the results: per
// dropdown, how many partners in the pool carry each option value, counted over
// the partners that match every OTHER filter. The dropdown's own selection is
// left out, as a slider's own range is, so the count beside an option is the
// number of partners choosing it would give. The one exception mirrors the loan
// search's option graphs: in "all" mode every added option narrows the current
// results, so the dropdown's selection stays in force.
//
// keys: dropdown criteria names (see PARTNER_FACETS). Returns { key: { value: count } }.
// ---------------------------------------------------------------------------
const PARTNER_FACETS = {
  status: (p) => [p.status],
  country_code: (p) => (p.countries || []).map((c) => c.iso_code),
  region: (p) => p.kl_regions || [],
  social_performance: (p) => (p.kl_sp || []).map(String),
  religion: (p) => p.normalizedReligions || ['Unknown'],
  charges_fees_and_interest: (p) => [String(!!p.charges_fees_and_interest)],
}

// The mode a dropdown is in while its Any / All / None switch is untouched. It must
// match the default buildPartnerTester gives the same key, or the counts would
// describe a different search from the one the switch shows.
const PARTNER_FACET_DEFAULT_MODE = { social_performance: 'all' }

export function partnerOptionCounts(c, ctx, keys, accept) {
  const criteria = normalizeCriteria(c || {})
  const out = {}
  for (const key of keys) {
    const valuesOf = PARTNER_FACETS[key]
    out[key] = {}
    if (!valuesOf) continue
    const partner = { ...criteria.partner }
    const mode = partner[`${key}_all_any_none`] || PARTNER_FACET_DEFAULT_MODE[key] || 'any'
    if (mode !== 'all') {
      delete partner[key]
      delete partner[`${key}_all_any_none`]
    }
    for (const p of filterPartners({ ...criteria, partner }, ctx)) {
      if (accept && !accept(p)) continue
      for (const value of new Set(valuesOf(p))) {
        if (value != null) out[key][value] = (out[key][value] ?? 0) + 1
      }
    }
  }
  return out
}
