import { create } from 'zustand'
import type { Criteria } from '../types'
import { EMPTY_HISTORY, MAX_ENTRIES, recordChange, recordStart, restoreEntry, type HistoryEntry, type HistoryState } from '../lib/criteriaHistory'
import { asLoaded, useCriteriaStore } from './criteriaStore'
import { useLoanStore } from './loanStore'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { noteEvent } from '../lib/rum/usageEvents'
import { withoutBalancerLists } from '../../server/loanFilter.mjs'
import { dropStoredBalancerLists } from '../lib/storedBalancerLists'

/**
 * The criteria history, kept in this browser (it is the lender's own trail, not
 * something to share or sync) and recorded from every change to the search,
 * wherever it comes from: the criteria panel, Reset, a saved search, a partner's
 * Show loans, a link, the assistant. See src/lib/criteriaHistory.ts for how
 * typing and dragging become one entry each.
 */

const STORAGE_KEY = 'kl_criteria_history'
const SAVE_DELAY_MS = 400

/** A copy of a search as JSON writes it, the form History keeps it in. */
function jsonCopy(c: Criteria): Criteria {
  return JSON.parse(JSON.stringify(c)) as Criteria
}

/** An entry without a balancer list: the same entry when it had none. */
function withoutList<E extends { criteria?: unknown }>(e: E): E {
  if (!e || typeof e !== 'object' || !e.criteria || typeof e.criteria !== 'object') return e
  const criteria = withoutBalancerLists(e.criteria)
  return criteria === e.criteria ? e : { ...e, criteria }
}

/** The stored History ({ version: 1, entries }) without balancer lists: the copy given when there are none. */
function storedHistoryWithoutLists(stored: unknown): unknown {
  const entries = (stored as { entries?: unknown } | null)?.entries
  if (!Array.isArray(entries)) return stored
  const kept = entries.map(withoutList)
  return kept.some((e, i) => e !== entries[i]) ? { ...(stored as object), entries: kept } : stored
}

function load(): HistoryState {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as { version?: number; entries?: unknown } | null
    if (raw?.version !== 1 || !Array.isArray(raw.entries)) return EMPTY_HISTORY
    const entries = raw.entries
      .filter(
        (e): e is HistoryEntry =>
          !!e && typeof e === 'object' && typeof (e as HistoryEntry).id === 'string' &&
          Number.isFinite((e as HistoryEntry).at) && !!(e as HistoryEntry).criteria && typeof (e as HistoryEntry).criteria === 'object',
      )
    // An entry is the search's settings. A balancer list stored with one was worked out
    // for whichever lender was set when it was recorded (withoutBalancerLists); the stored
    // copy loses it too, every entry of it, cleaned where it lies.
    const kept = entries.slice(0, MAX_ENTRIES).map(withoutList)
    dropStoredBalancerLists(STORAGE_KEY, storedHistoryWithoutLists)
    return { entries: kept, live: null }
  } catch (error) {
    reportProblem(`Reading search history failed: ${reasonOf(error)}`)
    return EMPTY_HISTORY
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pending: HistoryState | null = null

function write() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  if (!pending) return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, entries: pending.entries }))
  } catch (error) {
    reportProblem(`Saving search history failed: ${reasonOf(error)}`)
  }
  pending = null
}

function save(state: HistoryState) {
  pending = state
  if (saveTimer) clearTimeout(saveTimer)
  // Not on every keystroke: the entry being typed is rewritten many times a second.
  saveTimer = setTimeout(write, SAVE_DELAY_MS)
}

interface CriteriaHistoryStore {
  history: HistoryState
  /**
   * The history as it was before the last Clear, while that can still be undone: in
   * memory only, and dropped at the next change, so an undo never loses a newer entry.
   */
  cleared: HistoryState | null
  /**
   * Go back to an entry: it becomes the search, and the newest entry. False when it could not
   * be restored (reported, and the history left as it was), so the menu can say so.
   */
  restore: (id: string) => boolean
  clear: () => void
  /** Undo the last Clear. */
  undoClear: () => void
}

export const useCriteriaHistory = create<CriteriaHistoryStore>((set, get) => ({
  history: typeof window === 'undefined' ? EMPTY_HISTORY : load(),
  cleared: null,
  restore: (id) => {
    const entry = get().history.entries.find((e) => e.id === id)
    if (!entry) return true
    const { history: before, cleared } = get()
    const { lastKnown, lastSwitch } = useCriteriaStore.getState()
    try {
      // The search as it runs, as loading a saved search puts it in force (asLoaded): an old
      // shape upgraded (fixUpgrades: a legacy exclude_portfolio_loans true hides the lender's
      // loans as the saved search does), and recorded in Both with partner criteria or balance
      // by partner (as entries made before that rule were), back in MFI Only (Paul, 2026-09-28).
      // Without a balancer list: one recorded with the entry was read for whoever was the
      // lender then, and the filter works the list out from the lender now. Copied as JSON, the
      // form the entry is kept in, which structuredClone refuses a few thousand levels deep.
      const runsAs = asLoaded(withoutBalancerLists(jsonCopy(entry.criteria)))
      const history = restoreEntry(before, id, Date.now(), runsAs)
      set({ history, cleared: null })
      save(history)
      const criteria = useCriteriaStore.getState()
      criteria.setCriteria(jsonCopy(runsAs))
      // Criteria from the history are not the saved search the switcher last named; its Re-save
      // must not write them over that search. Cleared once they are the search, so a restore
      // that fails leaves the switcher as it was.
      criteria.clearLastSwitch()
      noteEvent('history_restore')
      return true
    } catch (error) {
      // Persist updates memory before it attempts localStorage. Undo both fields
      // before restoring History, because the criteria subscription also records changes.
      const current = useCriteriaStore.getState()
      if (current.lastKnown !== lastKnown || current.lastSwitch !== lastSwitch) {
        try {
          useCriteriaStore.setState({ lastKnown, lastSwitch })
        } catch (rollbackError) {
          reportProblem(`Restoring the previous search in storage failed: ${reasonOf(rollbackError)}`)
        }
        useLoanStore.getState().filterLoans(lastKnown)
      }
      set({ history: before, cleared })
      save(before)
      reportProblem(`criteria history: an entry could not be restored: ${reasonOf(error)}`)
      return false
    }
  },
  clear: () => {
    // What is on screen stays, as the one entry: clearing the trail is not a reset.
    const current = useCriteriaStore.getState().lastKnown
    const history = recordStart(EMPTY_HISTORY, current, Date.now())
    set({ history, cleared: get().history })
    save(history)
  },
  undoClear: () => {
    const before = get().cleared
    if (!before) return
    set({ history: before, cleared: null })
    save(before)
  },
}))

/**
 * Starts recording. Returns the unsubscribe. The search the lender arrived with
 * is recorded first, so there is always a way back to it.
 */
export function startCriteriaHistory(): () => void {
  const initial = recordStart(useCriteriaHistory.getState().history, useCriteriaStore.getState().lastKnown, Date.now())
  if (initial !== useCriteriaHistory.getState().history) {
    useCriteriaHistory.setState({ history: initial })
    save(initial)
  }
  // A page closed within the write delay still keeps its last change.
  window.addEventListener('pagehide', write)
  const unsubscribe = useCriteriaStore.subscribe((state, previous) => {
    if (state.lastKnown === previous.lastKnown) return
    const current = useCriteriaHistory.getState().history
    const next = recordChange(current, previous.lastKnown, state.lastKnown, Date.now())
    if (next === current) return
    useCriteriaHistory.setState({ history: next, cleared: null })
    save(next)
  })
  return () => {
    window.removeEventListener('pagehide', write)
    unsubscribe()
  }
}

/** Tests only: forget recorded state. */
export function resetCriteriaHistoryForTests() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  pending = null
  useCriteriaHistory.setState({ history: EMPTY_HISTORY, cleared: null })
}
