import type { Criteria } from '../types'
import { entryTexts, resolvePartnerMode } from '../../server/loanFilter.mjs'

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
 * A value as History tells searches apart by it: a whole number in digits, so 1e21 is not the
 * text "1e+21" (the partner filter reads the number as id 1e21 and the text as id 1), anything
 * else as text. An entry that cannot be read as text (an object whose toString is not a
 * function) is left out.
 */
const keyText = (v: unknown): string[] => (typeof v === 'number' && Number.isInteger(v) ? [BigInt(v).toString()] : entryTexts([v]))

/** A list's entries as keyText writes them, nested lists flattened (with a stack, not recursion). */
function listKey(list: readonly unknown[]): string {
  const out: string[] = []
  const pending = [...list].reverse()
  while (pending.length > 0) {
    const e = pending.pop()
    if (Array.isArray(e)) for (let i = e.length - 1; i >= 0; i--) pending.push(e[i])
    else out.push(...keyText(e))
  }
  return out.join(',')
}

/**
 * Every set value by its path ("loan.sector"), ignoring what is empty, written by keyText; an
 * object on its own is its own set values, so one whose toString is not a function has none.
 * Objects are walked with a stack, not recursion, which a JSON nesting of a few thousand levels
 * overflows.
 */
function leaves(value: unknown): Leaves {
  const out: Leaves = new Map()
  const pending: Array<[unknown, string]> = [[value, '']]
  while (pending.length > 0) {
    const [v, prefix] = pending.pop()!
    if (v === null || v === undefined || v === '') continue
    if (Array.isArray(v)) {
      if (v.length) out.set(prefix, listKey(v))
    } else if (typeof v === 'object') {
      for (const [k, e] of Object.entries(v as Record<string, unknown>)) pending.push([e, prefix ? `${prefix}.${k}` : k])
    } else {
      out.set(prefix, keyText(v).join(''))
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
export function criteriaKey(c: Criteria): string {
  const out = leaves(c)
  out.set('partner.direct', resolvePartnerMode(c))
  return JSON.stringify([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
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
