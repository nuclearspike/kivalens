/**
 * criteriaUrl.mjs — a search, written as a web address.
 *
 * A search used to live only in the browser that built it: it could be saved,
 * exported as JSON, or wrapped in a feed URL, but it could not be linked to.
 * Here it is query parameters, named after the fields themselves:
 *
 *   /search?country_code=KE,UG&sector=all:Agriculture,Retail&age=18..40&direct=mfi
 *
 * Three shapes carry the structure, and `:` always separates parts of one
 * setting while `,` separates items of a list:
 *
 *   a range      age=18..40, age=18.., age=..40    (either end may be left off)
 *   a list       country_code=KE,UG                (plus mode:, when one is set)
 *   a balancer   pb_country=show:gt:15:active      (written only when it is on)
 *
 * Only what the lender set appears; an untouched search is a bare /search. The
 * encoding is the same one the feed uses, so a feed address and the page it came
 * from read alike.
 *
 * Decoding is closed by the registry in criteriaFields.mjs: a parameter naming
 * no field is left where it is (an address also carries campaign tags, the open
 * tab, a lender id), and a field whose value does not fit its kind is dropped
 * rather than failing the whole address, so one stale parameter never costs a
 * lender the rest of their link.
 */

import {
  BALANCER_SET,
  BALANCER_SETTINGS,
  FIELD_GROUP,
  LIMIT_BY_VALUES,
  LOAN_TEXT_FIELDS,
  MAX_STRING_LENGTH,
  PARTNER_MODES,
  RANGE_FIELDS,
  STRING_FIELDS,
  listModeDefault,
  withBorrowerRegion,
} from './criteriaFields.mjs'
import {
  LOAN_ANY_LISTS,
  balancerSettings,
  limitToCount,
  listText,
  loanSearchTerms,
  partnerIdTexts,
  rangeBound,
  resolvePartnerMode,
  socialPerformanceIds,
} from './loanFilter.mjs'
import { formatSearch } from './routeMap.mjs'

const MODES = new Set(['all', 'any', 'none'])
const PARTNER_MODE_SET = new Set(PARTNER_MODES)

/** Parameters this encoding owns; anything else on an address belongs to it. */
export function isCriteriaParam(name) {
  return FIELD_GROUP.has(name)
}

// Any finite number: the address carries the bound or count the search applies, however large.
function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function text(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_STRING_LENGTH && !value.includes('\0') ? value : null
}

/** Whether a list's value begins the way a mode is written ("any:Group"), which criteriaFromParams takes as the mode. */
function startsLikeMode(value) {
  const colon = value.indexOf(':')
  return colon !== -1 && MODES.has(value.slice(0, colon))
}

// ---------------------------------------------------------------------------
// A search, written out
// ---------------------------------------------------------------------------

// Each end as the filter reads it (rangeBound): an end it cannot read as a number is open.
function writeRange(params, name, group) {
  const min = rangeBound(group[`${name}_min`])
  const max = rangeBound(group[`${name}_max`])
  if (min === null && max === null) return
  params.set(name, `${min ?? ''}..${max ?? ''}`)
}

function writeBalancer(params, name, value) {
  // On as the filter, the row and the summary read it (any true value), so a balancer
  // imported with enabled "true" travels with the search it applies to.
  if (!value?.enabled) return
  // Each setting as the filter applies it (balancerSettings), so a stored balancer with a
  // missing or odd setting travels as the balancer the lender sees, and the reader, which
  // drops a balancer with a setting it does not know, keeps it.
  const settings = balancerSettings(value)
  params.set(name, BALANCER_SETTINGS.map((s) => settings[s.key]).join(':'))
}

function writeLimitTo(params, value) {
  // On and grouped as the filter reads it: any true value, and a group it knows (unset is Partner).
  if (!value?.enabled) return
  const by = value.limit_by ?? 'Partner'
  if (!LIMIT_BY_VALUES.includes(by)) return
  // The count as the search applies it (limitToCount), so a stored 0 or -1 travels as the 1 it means.
  params.set('limit_to', `${limitToCount(value)}:${by}`)
}

/**
 * The parameters that stand for this search. Only fields the lender set appear,
 * so an untouched search writes nothing at all.
 *
 * The MFI/Direct mode is written only when the address, read back without it,
 * would mean another mode: unset, the engine reads Both, or MFI Only when partner
 * filters are set. It is judged by the address as read back (criteriaFromParams),
 * not by the search, because a setting the address cannot carry (a balancer at
 * 101%, a filter only the Partners page offers) implies nothing once dropped, and
 * a feed that lost MFI Only that way would let Direct loans in.
 */
export function criteriaToParams(criteria) {
  criteria = withBorrowerRegion(criteria)
  // The mode the search runs in, stored or (in a search saved before the modes) inferred.
  const mode = resolvePartnerMode(criteria ?? {})
  const withoutMode = writeParams(criteria, null)
  const readBack = criteriaFromParams(withoutMode) ?? { loan: {}, partner: {}, portfolio: {} }
  return resolvePartnerMode(readBack) === mode ? withoutMode : writeParams(criteria, mode)
}

function writeParams(criteria, mode) {
  const params = new URLSearchParams()
  const loan = criteria?.loan ?? {}
  const partner = criteria?.partner ?? {}
  const portfolio = criteria?.portfolio ?? {}

  for (const [field, groupName] of FIELD_GROUP) {
    const group = groupName === 'loan' ? loan : groupName === 'partner' ? partner : portfolio
    if (field === 'limit_to') {
      writeLimitTo(params, group.limit_to)
      continue
    }
    if (BALANCER_SET.has(field)) {
      writeBalancer(params, field, group[field])
      continue
    }
    if (RANGE_FIELDS.has(field)) {
      writeRange(params, field, group)
      continue
    }
    // Read each mode when handling its filter value.
    if (field.endsWith('_all_any_none')) continue
    if (field === 'direct') {
      if (mode !== null) params.set('direct', mode)
      continue
    }

    const raw = group[field]
    if (raw === undefined || raw === null || raw === '') continue
    const isList = !LOAN_TEXT_FIELDS.includes(field) && FIELD_GROUP.has(`${field}_all_any_none`)
    const listMode = isList ? group[`${field}_all_any_none`] : undefined
    // Partner ids are written as the filter reads them (partnerIds), from a number too. A list
    // given as an array is written as text (listText); any other field is read by the filter
    // as the text it holds, so only text is written.
    const written =
      field === 'partners' ? partnerIdTexts(raw).join(',')
      : isList || LOAN_ANY_LISTS.has(field) ? listText(raw)
      : raw
    if (isList) {
      // A list is written only where the filter applies it (addAnyAllNoneTester): values
      // as text or a list (partners and social performance as the ids the filter reads), and
      // no mode or one it knows. Anything else filters nothing, and read back it would filter
      // by the default.
      const values =
        field === 'social_performance' ? socialPerformanceIds(raw).length > 0
        : field === 'partners' ? written !== ''
        : (typeof raw === 'string' || Array.isArray(raw)) && raw.length > 0
      if (!values) continue
      if (listMode && !(typeof listMode === 'string' && MODES.has(listMode))) continue
    }
    const value = text(written)
    if (value === null) continue
    const modeKey = `${field}_all_any_none`
    if (LOAN_TEXT_FIELDS.includes(field)) {
      if (loanSearchTerms(value).length === 0) continue
      params.set(field, value)
      // Free text can start with "any:", even in older URLs.
      if (MODES.has(group[modeKey])) params.set(modeKey, group[modeKey])
      continue
    }
    // A value that begins like a mode carries its mode, the default when it has none, so
    // it is read back as itself and not as that mode ("any:Group" is not Group in Any).
    const prefix = listMode && MODES.has(listMode) ? listMode : isList && startsLikeMode(value) ? listModeDefault(field) : null
    params.set(field, prefix ? `${prefix}:${value}` : value)
  }

  return params
}

/**
 * A query string, with `:` and `,` written as themselves. Both are legal in a
 * query (RFC 3986 allows sub-delims there) and every parser reads them back
 * unchanged, so escaping them would only make the address harder for a person
 * to read, which is most of the point of naming the fields at all.
 */
export function readableSearch(params) {
  return formatSearch(params)
}

/** The address for a search, ready to hand to a router or put in a link. */
export function criteriaToSearch(criteria) {
  return readableSearch(criteriaToParams(criteria))
}

/**
 * This address with the search rewritten: whatever it carries that is not a
 * search field — a campaign tag, the open tab, a lender id — stays as it was.
 */
export function withCriteria(params, criteria) {
  const next = new URLSearchParams()
  for (const [key, value] of params.entries()) if (!isCriteriaParam(key)) next.append(key, value)
  for (const [key, value] of criteriaToParams(criteria).entries()) next.append(key, value)
  return readableSearch(next)
}

// ---------------------------------------------------------------------------
// A search, read back
// ---------------------------------------------------------------------------

/**
 * Both ends are read before either is kept: half a range is a different filter
 * from the one that was sent, and showing a lender results they did not ask for
 * is worse than showing them the field unset.
 */
function readRange(target, name, raw) {
  if (!raw.includes('..')) {
    // A bare number is both ends: "exactly this".
    const exact = num(raw)
    if (exact === null) return
    target[`${name}_min`] = exact
    target[`${name}_max`] = exact
    return
  }
  const [lo, hi] = raw.split('..')
  const min = lo === '' ? undefined : num(lo)
  const max = hi === '' ? undefined : num(hi)
  if (min === null || max === null) return
  if (min !== undefined) target[`${name}_min`] = min
  if (max !== undefined) target[`${name}_max`] = max
}

function readBalancer(raw) {
  const parts = raw.split(':')
  const result = { enabled: true }
  for (let i = 0; i < BALANCER_SETTINGS.length; i++) {
    const setting = BALANCER_SETTINGS[i]
    const given = parts[i]
    if (given === undefined || given === '') {
      result[setting.key] = setting.fallback
      continue
    }
    if (setting.values) {
      if (!setting.values.includes(given)) return null
      result[setting.key] = given
      continue
    }
    const value = num(given)
    if (value === null || value < setting.number.min || value > setting.number.max) return null
    result[setting.key] = value
  }
  return result
}

function readLimitTo(raw) {
  const [countRaw, by = 'Partner'] = raw.split(':')
  const count = num(countRaw)
  if (count === null || !Number.isInteger(count) || count < 1) return null
  if (!LIMIT_BY_VALUES.includes(by)) return null
  return { enabled: true, count, limit_by: by }
}

/**
 * The search an address describes, or null when it describes none. Parameters
 * that name no field are ignored, and a field whose value does not fit its kind
 * is dropped on its own.
 */
export function criteriaFromParams(params) {
  const result = { loan: {}, partner: {}, portfolio: {} }
  let found = false

  for (const field of new Set(params.keys())) {
    const groupName = FIELD_GROUP.get(field)
    if (!groupName) continue
    const raw = params.get(field)
    // A text field's length is judged without its mode (text), as the writer judged it.
    if (raw === null || raw === '' || (!STRING_FIELDS.has(field) && raw.length > MAX_STRING_LENGTH)) continue
    const group = result[groupName]

    if (field === 'limit_to') {
      const limit = readLimitTo(raw)
      if (limit) {
        group.limit_to = limit
        found = true
      }
      continue
    }
    if (BALANCER_SET.has(field)) {
      const balancer = readBalancer(raw)
      if (balancer) {
        group[field] = balancer
        found = true
      }
      continue
    }
    if (RANGE_FIELDS.has(field)) {
      const before = Object.keys(group).length
      readRange(group, field, raw)
      if (Object.keys(group).length > before) found = true
      continue
    }
    if (field === 'direct') {
      if (PARTNER_MODE_SET.has(raw)) {
        group.direct = raw
        found = true
      }
      continue
    }
    if (field.endsWith('_all_any_none')) continue
    if (!STRING_FIELDS.has(field)) continue

    if (LOAN_TEXT_FIELDS.includes(field)) {
      const value = text(raw)
      if (loanSearchTerms(value).length === 0) continue
      const modeKey = `${field}_all_any_none`
      const mode = params.get(modeKey)
      group[field] = value
      if (MODES.has(mode)) group[modeKey] = mode
      found = true
      continue
    }

    const takesMode = FIELD_GROUP.has(`${field}_all_any_none`)
    const colon = takesMode ? raw.indexOf(':') : -1
    const mode = colon === -1 ? '' : raw.slice(0, colon)
    const hasMode = MODES.has(mode)
    const value = text(hasMode ? raw.slice(colon + 1) : raw)
    if (value === null) continue
    group[field] = value
    if (hasMode) group[`${field}_all_any_none`] = mode
    found = true
  }

  return found ? result : null
}

/** Whether an address describes a search at all. */
export function hasCriteriaParams(params) {
  for (const name of params.keys()) if (FIELD_GROUP.has(name)) return true
  return false
}
