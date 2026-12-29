import type { Criteria } from '../types'
import { fieldListHasValues, listModeOf, listText, loanSearchTerms, partnerIdTexts, resolvePartnerMode } from '../../server/loanFilter.mjs'
import { freshCriteria, withBorrowerRegion, FIELD_GROUP, LOAN_TEXT_FIELDS } from '../../server/criteriaFields.mjs'

/**
 * The criteria history: every search the lender has had, newest first, each
 * with when it began. Paul, 2026-09-25.
 *
 * Typing is one change, not one per key. The search is fast enough to run on
 * every keystroke, so "j", "ja", "jan", "jane" would otherwise be four entries.
 * While a Name or Use text grows, it replaces its own entry; deleting records
 * nothing; typing again after deleting starts a new entry. Typing "jane",
 * deleting back to "j" and typing "jen" leaves "jane" and "jen", nothing between.
 *
 * Other controls coalesce the same way while one of them is changed repeatedly
 * in quick succession (a slider dragged, several sectors picked in a row), so a
 * single gesture is a single entry. A change to several things at once — a
 * saved search loaded, Reset, a link — is always its own entry.
 *
 * The list holds each search once: returning to a search moves it to the top.
 */

export interface HistoryEntry {
  id: string
  /** When the lender arrived at this search, ms since epoch. */
  at: number
  criteria: Criteria
}

export interface HistoryState {
  entries: HistoryEntry[]
  /** The field whose changes currently replace the newest entry, and when it last changed. */
  live: { path: string; at: number } | null
}

export const MAX_ENTRIES = 50
/** How close together repeated changes to one control must be to count as one gesture. */
export const COALESCE_MS = 1500
/** Free text: grows letter by letter, and follows the typing rule above. */
export const TEXT_PATHS: ReadonlySet<string> = new Set(['loan.name', 'loan.use'])

export const EMPTY_HISTORY: HistoryState = { entries: [], live: null }

type Leaves = Map<string, unknown>

/**
 * Every set value by its path ("loan.sector"), ignoring what is empty, as the filter reads it:
 * the partner ids as partnerIdTexts reads them, in digits from a number too (partner 1e21 is not
 * the text "1e+21", which the filter reads as partner 1), and with none it reads none set; any
 * other list as the text it joins to (listText), each entry as String() writes it, so a nested
 * list is one entry and one String() refuses is left out, as the filter leaves it; a list's
 * Any/All/None (its own mode key, in its group) as the mode the filter applies (listModeOf) to a list with an entry
 * (fieldListHasValues), so its default and a mode with no list to apply to are unset, and a mode
 * it does not know (which applies no list) is one value whatever it holds; anything else as text. A
 * cap per group and a balancer are their own set values; an object in any other field is unset,
 * as the filter reads it. Objects are walked with a stack, not recursion, which a JSON nesting of
 * a few thousand levels overflows.
 */
function leaves(value: unknown): Leaves {
  const out: Leaves = new Map()
  // Each value with its path, its depth (0 the search, 1 a group, 2 a field's value) and the
  // object that holds it.
  const pending: Array<[unknown, string, number, Record<string, unknown>?]> = [[withBorrowerRegion(value), '', 0]]
  while (pending.length > 0) {
    const [v, prefix, depth, holder] = pending.pop()!
    // A mode only where the filter reads one: a list's own mode key, in that list's group.
    const mode = depth === 2 && prefix.match(/^(loan|partner)\.((.+)_all_any_none)$/)
    if (mode && FIELD_GROUP.get(mode[2]) === mode[1]) {
      const field = mode[3]
      // An unknown text mode still searches for all words. For lists an
      // unknown mode disables the filter, so it must remain distinct.
      const applied = listModeOf(field, v) ?? (LOAN_TEXT_FIELDS.includes(field) ? 'all' : null)
      if (applied !== listModeOf(field, undefined) && fieldListHasValues(field, holder?.[field])) out.set(prefix, String(applied))
      continue
    }
    if (v === null || v === undefined || v === '') continue
    if (prefix === 'partner.partners') {
      const ids = partnerIdTexts(v).join(',')
      if (ids) out.set(prefix, ids)
    } else if (Array.isArray(v)) {
      // Joined to no text, it is unset, as '' is.
      const text = listText(v)
      if (text !== '') out.set(prefix, text)
    } else if (typeof v === 'object') {
      // The filter reads an object only as a cap per group (limit_to) or a balancer (pb_*). In
      // any other field (a list, a range, a name) it sets nothing, so it is unset here too.
      if (depth === 2 && !/\.(limit_to|pb_[a-z]+)$/.test(prefix)) continue
      for (const [k, e] of Object.entries(v as Record<string, unknown>)) pending.push([e, prefix ? `${prefix}.${k}` : k, depth + 1, v as Record<string, unknown>])
    } else {
      out.set(prefix, String(v))
    }
  }
  return out
}

/**
 * A search's identity: what it sets, regardless of key order or empty values, with
 * its MFI/Direct mode as it resolves. A fresh search has no mode until the store
 * writes one in (withPartnerMode); without this a first visit listed "No filters"
 * twice, one unset and one Both. A stored mode is read as it is, so this costs the
 * typing that records history nothing more.
 */
function criteriaValues(c: Criteria) {
  const out = leaves(c)
  out.set('partner.direct', resolvePartnerMode(c))
  for (const key of LOAN_TEXT_FIELDS) {
    const path = `loan.${key}`
    const modePath = `${path}_all_any_none`
    if (loanSearchTerms(out.get(path)).length === 0) {
      out.delete(path)
      out.delete(modePath)
    } else if (out.get(modePath) === 'all') {
      out.delete(modePath)
    }
  }
  return out
}

export function criteriaKey(c: Criteria): string {
  return JSON.stringify([...criteriaValues(c)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

// History keeps distinct searches, not open counts. For choices with no
// recorded opens, count prior searches that used the same filters, even
// with extra criteria. Reset values and sort order alone convey no preference.
export function pastFilterMatches(entries: HistoryEntry[]) {
  const defaults = criteriaValues(freshCriteria() as Criteria)
  const past = entries.map(entry => criteriaValues(entry.criteria))
  return (criteria: Criteria) => {
    const filters = [...criteriaValues(criteria)].filter(([path, value]) =>
      path !== 'loan.sort' && value !== defaults.get(path))
    if (!filters.length) return 0
    return past.filter(values => filters.every(([path, value]) => values.get(path) === value)).length
  }
}

export function changedPaths(before: Criteria, after: Criteria): string[] {
  const a = leaves(before)
  const b = leaves(after)
  const paths = new Set([...a.keys(), ...b.keys()])
  return [...paths].filter((p) => a.get(p) !== b.get(p)).sort()
}

let counter = 0
const newId = (now: number) => `${now.toString(36)}-${(counter++).toString(36)}`

function withTop(state: HistoryState, criteria: Criteria, now: number, replaceTop: boolean, live: HistoryState['live']): HistoryState {
  const key = criteriaKey(criteria)
  const rest = (replaceTop ? state.entries.slice(1) : state.entries).filter((e) => criteriaKey(e.criteria) !== key)
  const top: HistoryEntry = replaceTop && state.entries[0]
    ? { ...state.entries[0], criteria }
    : { id: newId(now), at: now, criteria }
  return { entries: [top, ...rest].slice(0, MAX_ENTRIES), live }
}

/** The history after the criteria went from `before` to `after` at `now`. */
export function recordChange(state: HistoryState, before: Criteria, after: Criteria, now: number): HistoryState {
  const paths = changedPaths(before, after)
  if (paths.length === 0) return state
  const top = state.entries[0]
  if (top && criteriaKey(top.criteria) === criteriaKey(after)) return { ...state, live: null }

  if (paths.length === 1) {
    const path = paths[0]
    if (TEXT_PATHS.has(path)) {
      const was = String(leaves(before).get(path) ?? '')
      const is = String(leaves(after).get(path) ?? '')
      // Deleting records nothing, and ends the run: typing again is a new entry.
      if (is.length < was.length && was.startsWith(is)) return { ...state, live: null }
      const growing = is.startsWith(was)
      const replace = growing && state.live?.path === path && !!top
      return withTop(state, after, now, replace, { path, at: now })
    }
    const replace = !!top && state.live?.path === path && now - state.live.at <= COALESCE_MS
    return withTop(state, after, now, replace, { path, at: now })
  }
  return withTop(state, after, now, false, null)
}

/**
 * The search the lender started from, recorded before their first change when
 * the history does not already end with it — so the way back to it is there.
 */
export function recordStart(state: HistoryState, current: Criteria, now: number): HistoryState {
  const top = state.entries[0]
  if (top && criteriaKey(top.criteria) === criteriaKey(current)) return state
  return withTop(state, current, now, false, null)
}

/**
 * Going back to an entry makes it the newest: it is the search in force from now.
 * `runsAs`, when given, is that search as it runs (an entry recorded in Both with
 * partner criteria comes back in MFI Only), and it replaces what was recorded, so
 * the change that applies it is not recorded again; any other entry for that same
 * search goes, so each search is listed once.
 */
export function restoreEntry(state: HistoryState, id: string, now: number, runsAs?: Criteria): HistoryState {
  const entry = state.entries.find((e) => e.id === id)
  if (!entry) return state
  const restored = { ...entry, at: now, criteria: runsAs ?? entry.criteria }
  const key = criteriaKey(restored.criteria)
  return { entries: [restored, ...state.entries.filter((e) => e.id !== id && criteriaKey(e.criteria) !== key)], live: null }
}
