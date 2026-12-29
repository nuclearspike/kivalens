import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import type { KivaLoan, BalancerConfig } from '../types'
import type { Criteria } from '../types'
import { lsj } from '../lib/localStorage'
import { cl } from '../lib/utils'
import { getKivaLoans } from '../api/kiva'
import { useLoanStore } from './loanStore'
import { useUtilsStore } from './utilsStore'
import { balancerScope, balancersInUse, balancesByPartner, listText, partnerCriteriaSet, resolvePartnerMode, withoutBalancerLists } from '../../server/loanFilter.mjs'
import { withBorrowerRegion } from '../../server/criteriaFields.mjs'
import { dropStoredBalancerLists } from '../lib/storedBalancerLists'
import { freshThen, shouldRunSearch } from '../lib/freshCriteria'
import { noteEvent } from '../lib/rum/usageEvents'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { sameSearch } from '../lib/arrival'

/**
 * The criteria with the MFI/Direct mode written in. A search saved before the
 * three modes existed has no value, and the engine reads one off what it filters
 * on (see resolvePartnerMode). Writing it in as criteria enter the store means no
 * later step can change it by accident: measuring a slider lifts that slider's
 * range, and on an old search whose only partner filter it is, an unwritten mode
 * would flip from MFI to Both mid-measurement. Returns the same object when the
 * mode is already written, so the store-to-panel sync settles instead of looping.
 */
export function withPartnerMode(criteria: Criteria): Criteria {
  criteria = withBorrowerRegion(criteria)
  const mode = resolvePartnerMode(criteria)
  if ((criteria.partner as Record<string, unknown> | undefined)?.direct === mode) return criteria
  return { ...criteria, partner: { ...criteria.partner, direct: mode } }
}

/**
 * The criteria as the store keeps them: the mode written in (withPartnerMode) and no
 * balancer list. A list is worked out from the current lender's portfolio each time the
 * filter runs (portfolioBalancer in server/loanFilter.mjs); one kept in a search belongs to
 * whichever lender it was read for, and a search outlives its lender (History, saved and
 * imported searches, an assistant turn under way). Returns the same object when there is
 * nothing to change, so the store-to-panel sync settles.
 */
export function asStored(criteria: Criteria): Criteria {
  return withPartnerMode(withoutBalancerLists(criteria))
}

/**
 * A search picked from a list runs in MFI Only when it has partner criteria,
 * whatever mode was stored with it: a saved search (the switcher, the Saved tab,
 * the Search welcome panel), a History entry, and the search a link replaced.
 * Its partner filters, or its balance by partner, apply only to loans with a field
 * partner: in Both they would be kept and do nothing, and "Balance Partner Risk"
 * would balance nothing (Paul, 2026-09-25 and 2026-09-28). Both is the default, so
 * it is usually what happened to be in force when the search was recorded, not a
 * choice. This does not replace a stored Direct Only: that is the other side,
 * chosen on purpose.
 */
export function inSavedSearchMode(criteria: Criteria): Criteria {
  criteria = withBorrowerRegion(criteria)
  const direct = (criteria.partner as Record<string, unknown> | undefined)?.direct
  if (direct === 'mfi' || direct === 'direct') return criteria
  if (!partnerCriteriaSet(criteria) && !balancesByPartner(criteria)) return criteria
  return { ...criteria, partner: { ...criteria.partner, direct: 'mfi' } }
}

/**
 * The search a stored one (saved, or recorded in History) puts in force: loadSearch
 * reads it this way (fixUpgrades, then inSavedSearchMode), so an old shape, or a
 * partner search stored in Both, is judged by every list as it will run.
 */
export function asLoaded(criteria: Criteria): Criteria {
  return inSavedSearchMode(useCriteriaStore.getState().fixUpgrades(criteria))
}

/**
 * Whether a stored search balances by the lender's portfolio once loaded. The lists
 * tag such a search while no lender ID is set.
 */
export function balancesWhenLoaded(criteria: Criteria | undefined): boolean {
  if (!criteria) return false
  return balancersInUse(asLoaded(criteria)).length > 0
}

/**
 * Whether choosing a stored search would change nothing, because it is the search
 * in force. The lists say so in place of offering it (Paul, 2026-09-29: "when i
 * click the button it does NOTHING bc I'm already on that"). Compared as addresses
 * (sameSearch), as a reload is: a changed sort or any other edit makes it a different
 * search again, while the lists a lender's portfolio fills into a balancer are not
 * part of what is compared.
 */
export function isSearchInForce(criteria: Criteria | undefined, current: Criteria): boolean {
  return !!criteria && sameSearch(asLoaded(criteria), current)
}

/**
 * How many loans a saved search finds as it runs once loaded (asLoaded: an old shape
 * read as loadSearch reads it, in the mode it runs in); null for an idle search. Undefined while a balancer it applies is still being read from the lender's
 * portfolio: until then the filter runs without that balancer's list, and "Countries
 * I Don't Have" would show every country (Paul, 2026-09-28). Filtering first asks for
 * the missing part; lists count again when it arrives (loanStore.balancerDataVersion).
 */
export function countSavedSearch(
  kl: {
    filter: (criteria: Partial<Criteria>, cacheResults?: boolean) => unknown[]
    balancerPending?: (sliceBy: string, include: string) => boolean
  },
  criteria: Criteria,
  showAll = false,
): number | undefined | null {
  try {
    const running = asLoaded(criteria)
    if (!shouldRunSearch(running, showAll)) return null
    const found = kl.filter(running, false).length
    if (balancersInUse(running).some(([slice, include]) => kl.balancerPending?.(slice, include))) return undefined
    return found
  } catch (error) {
    reportProblem('Count saved search matches: ' + reasonOf(error))
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SavedSearch extends Criteria {
  notifyOnNew?: boolean
}

export interface BalancerSlice {
  id: string | number
  name: string | null
  value: number
  percent: number
}

export interface BalancerResult {
  slices: BalancerSlice[]
  total_sum: number
  last_updated?: string
}

/** Static option lists for the criteria dropdowns */
export interface AllOptions {
  countries: Array<{ value: string; label: string }>
  sectors: Array<{ value: string; label: string }>
  activities: Array<{ value: string; label: string }>
  themes: Array<{ value: string; label: string }>
  tags: Array<{ value: string; label: string }>
  socialPerformance: Array<{ value: string | number; label: string }>
  sortOptions: Array<{ value: string; label: string }>
  currencies: Array<{ value: string; label: string }>
  repaymentIntervals: Array<{ value: string; label: string }>
  regions: Array<{ value: string; label: string }>
}

// One local counter per named filter set. Keep it outside the criteria, so a
// choice cannot change a shared search, its export or the match-count cache.
interface SearchUse { name: string; count: number }

function recordOpen(uses: SearchUse[], name: string) {
  const count = uses.find(use => use.name === name)?.count ?? 0
  // Stable sort gives the most recent choice precedence within a tie.
  return [{ name, count: count + 1 }, ...uses.filter(use => use.name !== name)]
    .sort((a, b) => b.count - a.count)
}

export interface CriteriaState {
  /** The most recently applied criteria */
  lastKnown: Criteria
  /** All saved searches keyed by name */
  savedSearches: Record<string, SavedSearch>
  searchUses: SearchUse[]
  /** Name of the last saved-search that was loaded */
  lastSwitch: string | null
  /** Static option data for select dropdowns */
  allOptions: Partial<AllOptions>
}

export interface CriteriaActions {
  // ---- Criteria ---------------------------------------------------------
  setCriteria: (criteria: Criteria) => void
  reloadCriteria: (criteria: Criteria) => void
  /**
   * Reset: the fresh defaults, plus `then` when given — one change, so a caller
   * that means "reset, then show this partner" leaves one step in history.
   */
  startFresh: (then?: Criteria) => void
  getLastCriteria: () => Criteria
  blankCriteria: () => Criteria

  // ---- Saved searches ---------------------------------------------------
  saveSearch: (name: string, draft?: Criteria) => void
  /**
   * Saves each named search, replacing a saved search of the same name, and says what each came
   * to: `added` a new name, `replaced` a saved search of the same name, `refused` one nested too
   * deeply for the store to copy, `unsaved` one the browser would not store (its storage for the
   * site full, most often); the last two are left out. An empty name or an empty search is
   * skipped and is in no list.
   */
  importSearches: (searches: Record<string, SavedSearch>) => { added: string[]; replaced: string[]; refused: string[]; unsaved: string[] }
  clearLastSwitch: () => void
  deleteSearch: (name: string) => void
  renameSearch: (oldName: string, newName: string) => void
  loadSearch: (name: string) => void
  toggleNotifyOnNew: (name: string) => boolean | undefined
  getSavedSearchNames: () => string[]
  getSavedSearch: (name: string) => SavedSearch | undefined

  // ---- Criteria helpers -------------------------------------------------
  fixUpgrades: (criteria: Criteria) => Criteria
  stripNullValues: (criteria: Criteria | undefined) => Criteria | undefined
  prepForRSS: (criteria: Criteria) => Partial<Criteria>
  getMatchingCriteria: (loan: KivaLoan, onlyMarkedForNotice?: boolean) => string[]

  // ---- Portfolio balancing ----------------------------------------------
  fetchBalancerData: (
    sliceBy: string,
    config: BalancerConfig,
  ) => Promise<BalancerResult>

  // ---- Options ----------------------------------------------------------
  setAllOptions: (options: Partial<AllOptions>) => void
}

// ---------------------------------------------------------------------------
// Default saved searches
// ---------------------------------------------------------------------------

// Search always offers this shortcut, even if the lender renamed or removed
// their saved copy. Keep its filters in one place for both cases.
export const PAYS_BACK_FAST = {
  name: 'pays_back_fast_ex_short',
  criteria: {
    loan: { repaid_in_max: 6, still_needed_min: 25 },
    partner: {},
    portfolio: { exclude_portfolio_loans: 'true' },
  },
} satisfies { name: string; criteria: SavedSearch }

// Object keys here double as the saved-search's persistence identity (zustand
// `persist` stores `savedSearches` keyed by these strings verbatim) AND its
// t()-translated display name (SavedSearches.tsx calls t(name) on whatever's
// in this map, dynamically) — see the `migrate` step below for how an existing
// user's already-persisted English-keyed defaults are carried forward onto
// these symbol keys.
const DEFAULT_SAVED_SEARCHES: Record<string, SavedSearch> = {
  expiring_soon: {
    loan: { sort: 'expiring', still_needed_min: 25, expiring_in_days_max: 3 },
    partner: {},
    portfolio: { exclude_portfolio_loans: 'true' },
  },
  [PAYS_BACK_FAST.name]: PAYS_BACK_FAST.criteria,
  popular: {
    loan: { sort: 'popularity', still_needed_min: 25, dollars_per_hour_min: 50 },
    partner: {},
    portfolio: { exclude_portfolio_loans: 'true' },
  },
  only_one_more_lender_needed: {
    loan: { still_needed_min: 25, still_needed_max: 25 },
    partner: {},
    portfolio: { exclude_portfolio_loans: 'true' },
  },
  large_groups_evenly_men_women: {
    loan: {
      sort: 'popularity',
      percent_female_min: 40,
      percent_female_max: 60,
      borrower_count_min: 12,
      still_needed_min: 25,
    },
    partner: {},
    portfolio: { exclude_portfolio_loans: 'true' },
  },
  countries_i_dont_have: {
    loan: { limit_to: { enabled: true, count: 1, limit_by: 'Country' } },
    partner: {},
    portfolio: {
      exclude_portfolio_loans: 'true',
      pb_country: {
        enabled: true,
        hideshow: 'hide',
        ltgt: 'gt',
        percent: 0,
        allactive: 'all',
      } as BalancerConfig,
    },
  },
  balance_partner_risk: {
    loan: { limit_to: { enabled: true, count: 1, limit_by: 'Partner' } },
    partner: {},
    portfolio: {
      exclude_portfolio_loans: 'true',
      pb_partner: {
        enabled: true,
        hideshow: 'hide',
        ltgt: 'gt',
        percent: 0,
        allactive: 'active',
      } as BalancerConfig,
    },
  },
  young_parent: {
    loan: {
      age_min: 20,
      age_max: 23,
      borrower_max_count: 1,
      sort: 'popularity',
      still_needed_min: 25,
      tags: '#Parent,#SingleParent',
      tags_all_any_none: 'any',
    },
    partner: {},
    portfolio: { exclude_portfolio_loans: 'true' },
  },
}

/**
 * The built-in searches that are a portfolio balancer, and which one: without it
 * they find nothing their names promise.
 */
export const PORTFOLIO_PRESETS: Readonly<Record<string, 'pb_country' | 'pb_partner'>> = {
  countries_i_dont_have: 'pb_country',
  balance_partner_risk: 'pb_partner',
}

/**
 * Puts back the balancer of each built-in portfolio search that has it switched off
 * or missing. Clearing the lender ID switched off every balancer in every saved
 * search until 2026-09-29, and a copy damaged that way stayed so; a built-in one
 * means nothing without its balancer, so it gets the definition's back. A lender's
 * own searches are left as they are: a balancer found off there may be one they
 * turned off. Returns the names put right.
 */
export function restorePortfolioPresets(saved: Record<string, SavedSearch> | undefined): string[] {
  const restored: string[] = []
  if (!saved) return restored
  for (const [name, key] of Object.entries(PORTFOLIO_PRESETS)) {
    const search = saved[name]
    const definition = DEFAULT_SAVED_SEARCHES[name]?.portfolio?.[key]
    if (!search || !definition) continue
    const portfolio = (search.portfolio ?? {}) as Record<string, unknown>
    const bal = portfolio[key] as BalancerConfig | undefined
    if (bal?.enabled) continue
    search.portfolio = { ...portfolio, [key]: { ...(definition as BalancerConfig), ...(bal ?? {}), enabled: true } } as never
    restored.push(name)
  }
  return restored
}

/** The built-in saved searches' names, which are KivaLens's own words rather than a lender's. */
export const DEFAULT_SAVED_SEARCH_NAMES: ReadonlySet<string> = new Set(Object.keys(DEFAULT_SAVED_SEARCHES))

// Maps each pre-rekey default's English name (its persisted key before this
// migration) to its new symbol key, so `migrate` below can rename an existing
// user's untouched defaults without disturbing any search they've renamed,
// deleted, or added themselves.
const LEGACY_DEFAULT_NAME_TO_KEY: Record<string, string> = {
  'Expiring Soon': 'expiring_soon',
  'Pays Back Fast (ex: Short term, pre-disbursed, posted awhile ago)': 'pays_back_fast_ex_short',
  Popular: 'popular',
  'Only one more lender needed': 'only_one_more_lender_needed',
  'Large Groups: Evenly Men & Women': 'large_groups_evenly_men_women',
  "Countries I Don't Have": 'countries_i_dont_have',
  'Balance Partner Risk': 'balance_partner_risk',
  'Young Parent': 'young_parent',
}

/**
 * Renames any of the 8 built-in defaults still keyed by its pre-rekey English
 * name to its new symbol key, leaving every other entry (a search the user
 * renamed, deleted, or added themselves) untouched. Never overwrites an entry
 * already present under the new key. Returns the mapping actually applied
 * (old name -> new key) alongside the renamed set, so a caller can also fix up
 * a `lastSwitch` pointer that referenced the old name.
 */
function renameLegacyDefaultNames(
  searches: Record<string, SavedSearch>,
): Record<string, SavedSearch> {
  const { renamed } = renameLegacyDefaultNamesWithLog(searches)
  return renamed
}

function renameLegacyDefaultNamesWithLog(
  searches: Record<string, SavedSearch>,
): { renamed: Record<string, SavedSearch>; nameChanges: Record<string, string> } {
  const renamed: Record<string, SavedSearch> = {}
  const nameChanges: Record<string, string> = {}
  for (const [name, search] of Object.entries(searches)) {
    const newKey = LEGACY_DEFAULT_NAME_TO_KEY[name]
    const targetKey = newKey && !(newKey in searches) ? newKey : name
    if (targetKey !== name) nameChanges[name] = targetKey
    renamed[targetKey] = search
  }
  return { renamed, nameChanges }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** An object that is not a list: what a search, and each of its groups, has to be. */
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * The searches a stored copy holds, as zustand keeps them ({ state, version }), without
 * balancer lists: the copy given when there are none (dropStoredBalancerLists).
 */
function storedCopyWithoutLists(stored: unknown): unknown {
  const state = (stored as { state?: unknown } | null)?.state as { lastKnown?: unknown; savedSearches?: unknown } | undefined
  if (!state || typeof state !== 'object') return stored
  const lastKnown = state.lastKnown ? withoutBalancerLists(state.lastKnown) : state.lastKnown
  const savedSearches =
    state.savedSearches && typeof state.savedSearches === 'object'
      ? withoutListsIn(state.savedSearches as Record<string, unknown>)
      : state.savedSearches
  if (lastKnown === state.lastKnown && savedSearches === state.savedSearches) return stored
  return { ...(stored as object), state: { ...state, lastKnown, savedSearches } }
}

/** Every search with no balancer list in it (withoutBalancerLists); the same object when none had one. */
function withoutListsIn<S>(searches: Record<string, S>): Record<string, S> {
  let dropped = false
  const next = Object.fromEntries(
    Object.entries(searches).map(([name, search]) => {
      const kept = (search ? withoutBalancerLists(search) : search) as S
      if (kept !== search) dropped = true
      return [name, kept]
    }),
  )
  return dropped ? next : searches
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useCriteriaStore = create<CriteriaState & CriteriaActions>()(
  persist(
    immer((set, get) => {
      // Puts the saved searches back as they were before a write that failed. set() changes the
      // page's copy before it writes the browser's, so the page's copy is back even when the
      // browser refuses this write too; the browser then keeps what it had.
      const restoreSavedSearches = (was: Record<string, SavedSearch>) => {
        if (get().savedSearches === was) return
        try {
          set((state) => {
            state.savedSearches = was as never
          })
        } catch (error) {
          reportProblem(`Restoring saved searches in storage failed: ${reasonOf(error)}`)
        }
      }

      // LEGACY MIGRATION (added 2026-06; safe to remove ~2027-06 once the long
      // tail of infrequent lenders has loaded at least once): seed from the
      // pre-persist localStorage keys. zustand persist ('kivalens-criteria') wins
      // via merge when present, so this only matters for data that predates it.
      // The keys earlier versions kept, read as a seed when no copy of this store exists yet,
      // keep no balancer list either (dropStoredBalancerLists).
      dropStoredBalancerLists('all_criteria', (stored) =>
        stored && typeof stored === 'object' && !Array.isArray(stored) ? withoutListsIn(stored as Record<string, unknown>) : stored,
      )
      dropStoredBalancerLists('last_criteria', (stored) => withoutBalancerLists(stored))
      const storedAll = lsj.get<Record<string, SavedSearch>>('all_criteria')
      const initialSavedSearches =
        Object.keys(storedAll).length > 0 ? withoutListsIn(renameLegacyDefaultNames(storedAll)) : { ...DEFAULT_SAVED_SEARCHES }

      // Load last criteria from localStorage
      const storedLast = lsj.get<Criteria>('last_criteria')
      const initialLastKnown =
        storedLast && storedLast.loan
          ? withBorrowerRegion(withoutBalancerLists(storedLast))
          : // Default a fresh visitor to excluding loans they've funded. This
            // only takes effect once a Lender ID is set (the filter no-ops
            // without it), matching the Portfolio tab's behavior.
            { loan: {}, partner: {}, portfolio: { exclude_portfolio_loans: 'true' } }

      return {
        // -- state --
        lastKnown: initialLastKnown,
        savedSearches: initialSavedSearches,
        searchUses: [],
        lastSwitch: null,
        allOptions: {},

        // -------------------------------------------------------------
        // Criteria actions
        // -------------------------------------------------------------

        setCriteria: (incoming: Criteria) => {
          const criteria = asStored(incoming)
          cl('criteriaStore:setCriteria', criteria)
          set((state) => {
            state.lastKnown = criteria as never
          })
          // Trigger loan filtering
          useLoanStore.getState().filterLoans(criteria)
        },

        reloadCriteria: (incoming: Criteria) => {
          const criteria = asStored(incoming)
          set((state) => {
            state.lastKnown = criteria as never
          })
        },

        startFresh: (then?: Criteria) => {
          const next = freshThen(then)
          // A reset is no longer the saved search it replaced: the switcher stops
          // naming it, or its Re-save would overwrite that search with this one.
          set((state) => {
            state.lastSwitch = null
          })
          get().setCriteria(next)
        },

        getLastCriteria: (): Criteria => {
          const blank: Criteria = { loan: {}, partner: {}, portfolio: {} }
          const last = get().lastKnown
          return {
            loan: { ...blank.loan, ...last.loan },
            partner: { ...blank.partner, ...last.partner },
            portfolio: { ...blank.portfolio, ...last.portfolio },
          }
        },

        blankCriteria: (): Criteria => ({
          loan: {},
          partner: {},
          portfolio: {},
        }),

        // -------------------------------------------------------------
        // Saved search actions
        // -------------------------------------------------------------

        saveSearch: (name: string, draft?: Criteria) => {
          if (!name) return
          set((state) => {
            const current = draft ? asStored(draft) : withoutBalancerLists(get().lastKnown)
            const stripped = get().stripNullValues({
              ...current,
              loan: { ...current.loan },
              partner: { ...current.partner },
              portfolio: { ...current.portfolio },
            })
            state.savedSearches[name] = (stripped ?? current) as never
            state.lastSwitch = name
          })
        },

        // Takes in searches from a file, a pasted document or a shared link, and says what each
        // came to: added, replaced (a saved search of that name), or not kept. It goes through
        // set(), which is what makes the searches outlive the tab: writing into savedSearches
        // directly leaves the browser's copy untouched until some unrelated action happens to save.
        importSearches: (searches: Record<string, SavedSearch>) => {
          const added: string[] = []
          const replaced: string[] = []
          const refused: string[] = []
          const unsaved: string[] = []
          // Each search is copied on its own, so one nested too deeply to copy (structuredClone
          // overflows the stack a few thousand levels deep, which JSON.parse reads from an
          // imported document) is left out and the others are kept.
          const kept: Array<[string, SavedSearch]> = []
          for (const name of Object.keys(searches)) {
            if (!name || !searches[name]) continue
            try {
              // A list that arrives with a search was worked out from someone else's portfolio.
              kept.push([name, withoutBalancerLists(structuredClone(searches[name]) as SavedSearch)])
            } catch (error) {
              refused.push(name)
              reportProblem(`saved searches: an imported search could not be copied: ${reasonOf(error)}`)
            }
          }
          const before = get().savedSearches
          const outcome = (name: string) => (Object.hasOwn(before, name) ? replaced : added).push(name)
          // All at once, so the browser's copy is written once: a write per search rewrites every
          // saved search each time. When that fails, each is stored on its own, so the ones that
          // can be are kept.
          try {
            set((state) => {
              for (const [name, search] of kept) state.savedSearches[name] = search as never
            })
            for (const [name] of kept) outcome(name)
            return { added, replaced, refused, unsaved }
          } catch (error) {
            reportProblem(`Storing imported searches together failed: ${reasonOf(error)}`)
            restoreSavedSearches(before)
          }
          for (const [name, search] of kept) {
            const was = get().savedSearches
            try {
              set((state) => {
                state.savedSearches[name] = search as never
              })
              outcome(name)
            } catch (error) {
              // immer's walk of the new state overflows the stack on a value nested about 1,400
              // levels deep, before anything changes. Anything else failed as the browser stored
              // the searches, after the page's copy took it, so that copy is put back: a search
              // the browser does not keep would be gone at the next reload, and every later
              // write would carry it and fail with it.
              if (error instanceof RangeError) refused.push(name)
              else unsaved.push(name)
              restoreSavedSearches(was)
              reportProblem(`saved searches: an imported search could not be kept: ${reasonOf(error)}`)
            }
          }
          return { added, replaced, refused, unsaved }
        },

        // The saved-search button names the search the criteria came from. When
        // they came from somewhere else — a link — it must stop claiming them,
        // or its Re-save and Delete act on a search the lender never chose.
        clearLastSwitch: () => {
          if (get().lastSwitch === null) return
          set((state) => {
            state.lastSwitch = null
          })
        },

        deleteSearch: (name: string) => {
          set((state) => {
            delete state.savedSearches[name]
            state.searchUses = state.searchUses.filter(use => use.name !== name)
            if (state.lastSwitch === name) state.lastSwitch = null
          })
        },

        // Atomic rename: move the saved criteria from oldName to newName in a
        // single immer update. (The old UI mutated store state directly and then
        // called saveSearch, which clobbered the criteria with whatever was being
        // edited — so renaming a non-active search saved the wrong filters.)
        renameSearch: (oldName: string, newName: string) => {
          const trimmed = newName.trim()
          if (!trimmed || !oldName || trimmed === oldName) return
          set((state) => {
            const crit = state.savedSearches[oldName]
            if (!crit) return
            state.savedSearches[trimmed] = crit
            delete state.savedSearches[oldName]
            state.searchUses = state.searchUses.filter(use => use.name !== trimmed)
            const usage = state.searchUses.find(use => use.name === oldName)
            if (usage) usage.name = trimmed
            if (state.lastSwitch === oldName) state.lastSwitch = trimmed
          })
        },

        loadSearch: (name: string) => {
          const crit = get().savedSearches[name]
          if (!crit && name === PAYS_BACK_FAST.name) {
            noteEvent(`preset:${name}`)
            set(state => { state.searchUses = recordOpen(state.searchUses, name) })
            get().startFresh(PAYS_BACK_FAST.criteria)
            return
          }
          if (!crit) return
          // Usage statistics name a built-in search; a lender's own is only counted.
          noteEvent(DEFAULT_SAVED_SEARCH_NAMES.has(name) ? `preset:${name}` : 'saved_load')
          const fixed = asLoaded(crit)
          set((state) => {
            state.lastSwitch = name
            state.searchUses = recordOpen(state.searchUses, name)
            state.lastKnown = fixed as never
          })
          get().setCriteria(fixed)
        },

        toggleNotifyOnNew: (name: string): boolean | undefined => {
          if (!name || !get().savedSearches[name]) return undefined
          let newValue = false
          set((state) => {
            const search = state.savedSearches[name]
            if (search) {
              search.notifyOnNew = !search.notifyOnNew
              newValue = !!search.notifyOnNew
            }
          })
          return newValue
        },

        getSavedSearchNames: (): string[] => {
          return Object.keys(get().savedSearches)
        },

        // The search as loading it puts it in force (asLoaded), so its summary, count, share
        // link and export say what loading it does. asLoaded copies each group, so taking out
        // empty values leaves the stored search as it is.
        getSavedSearch: (name: string): SavedSearch | undefined => {
          const s = get().savedSearches[name]
          return s ? (get().stripNullValues(asLoaded(s)) as SavedSearch) : undefined
        },

        // -------------------------------------------------------------
        // Criteria helpers
        // -------------------------------------------------------------

        fixUpgrades: (crit: Criteria): Criteria => {
          const c = { ...crit, loan: { ...crit.loan }, partner: { ...crit.partner }, portfolio: { ...crit.portfolio } }
          // As the filter reads such a list (socialPerformanceIds), leaving out an entry String() refuses.
          if (c.partner && c.partner.social_performance && Array.isArray(c.partner.social_performance)) {
            c.partner.social_performance = listText(c.partner.social_performance)
          }
          if (c.portfolio.exclude_portfolio_loans === true as unknown) {
            c.portfolio.exclude_portfolio_loans = 'true'
          }
          if (c.portfolio.exclude_portfolio_loans === false as unknown) {
            c.portfolio.exclude_portfolio_loans = 'false'
          }
          // A slider that no longer exists: Kiva sends 0 for every partner, so the
          // filter engine ignores it. Drop it from loaded criteria so it does not
          // linger in saved searches and RSS settings.
          const partnerCriteria = c.partner as Record<string, unknown>
          delete partnerCriteria.average_loan_size_percent_per_capita_income_min
          delete partnerCriteria.average_loan_size_percent_per_capita_income_max
          // Without a balancer list: a stored one was worked out for some earlier lender.
          return asStored(c)
        },

        stripNullValues: (crit: Criteria | undefined): Criteria | undefined => {
          if (!crit) return crit
          const groups = ['loan', 'partner', 'portfolio'] as const
          for (const group of groups) {
            const obj = crit[group]
            if (obj) {
              for (const key of Object.keys(obj)) {
                const val = (obj as Record<string, unknown>)[key]
                if (val === null || val === undefined || val === '') {
                  delete (obj as Record<string, unknown>)[key]
                }
              }
            }
          }
          return crit
        },

        prepForRSS: (c: Criteria): Partial<Criteria> => {
          const crit = withBorrowerRegion(structuredClone(c))
          get().stripNullValues(crit)
          const result: Partial<Criteria> & { loan?: Record<string, unknown>; partner?: Record<string, unknown> } = {}
          if (crit.loan) {
            const loan = { ...crit.loan }
            if (loan.limit_to && !(loan.limit_to as { enabled?: boolean }).enabled) {
              delete loan.limit_to
            }
            if (Object.keys(loan).length > 0) result.loan = loan
          }
          // Partner criteria apply only in MFI Only. In Both and Direct Only they are
          // kept on screen but change nothing, so a feed leaves them out. Both is then
          // written as no partner group at all — a search with no partner criteria reads
          // as Both, so the link cannot turn into an MFI-only feed however it is carried.
          const mode = resolvePartnerMode(crit)
          if (mode === 'mfi') result.partner = { ...crit.partner, direct: 'mfi' }
          else if (mode === 'direct') result.partner = { direct: 'direct' }
          // portfolio is intentionally excluded from RSS
          delete (result as Record<string, unknown>).notifyOnNew
          return result
        },

        getMatchingCriteria: (loan: KivaLoan, onlyMarkedForNotice = false): string[] => {
          const kl = getKivaLoans()
          if (!kl) return []

          const state = get()
          const names = state.getSavedSearchNames()
          const filtered = onlyMarkedForNotice
            ? names.filter((n) => state.savedSearches[n]?.notifyOnNew)
            : names

          const results: string[] = []

          for (const name of filtered) {
            try {
              const crit = state.savedSearches[name]
              if (!crit) continue
              // Matched as it loads (asLoaded), so a saved search means one thing.
              const running = asLoaded(crit)
              // A search that balances by the lender's portfolio matches a loan only once the
              // lender's own figures are on hand for every balancer it applies: without them
              // (no lender ID, being read, or refused by Kiva) the balancer applies nothing,
              // and the loan would be claimed by "Countries I Don't Have" whatever its country.
              // Asking reads what is missing; the page lists again when it arrives
              // (loanStore.balancerDataVersion). A loan-only import applies no balancer.
              if (!balancersInUse(running).every(([slice, include]) => Array.isArray(kl.balancerSlices(slice, include)))) continue
              if (kl.filter(running, false, [loan]).length) results.push(name)
            } catch (e) {
              console.warn('getMatchingCriteria error for', name, e)
            }
          }
          return results
        },

        // -------------------------------------------------------------
        // Portfolio balancing
        // -------------------------------------------------------------

        // The one copy of the lender's portfolio distribution lives with the loans
        // (KivaLoans.loadBalancerData), where the filter reads it too. It is read for
        // the lender stored here, which a page opened directly knows before the
        // catalog does (see loadBalancerData).
        fetchBalancerData: async (
          sliceBy: string,
          config: BalancerConfig,
        ): Promise<BalancerResult> => {
          const lenderId = useUtilsStore.getState().lenderId
          const kl = getKivaLoans()
          if (!lenderId || !kl) return { slices: [], total_sum: 0 }
          return kl.loadBalancerData(sliceBy, balancerScope(config), lenderId)
        },

        // -------------------------------------------------------------
        // Options
        // -------------------------------------------------------------

        setAllOptions: (options: Partial<AllOptions>) => {
          set((state) => {
            state.allOptions = { ...state.allOptions, ...options } as never
          })
        },
      }
    }),
    {
      name: 'kivalens-criteria',
      version: 4,
      partialize: (state) => ({
        lastKnown: state.lastKnown,
        savedSearches: state.savedSearches,
        searchUses: state.searchUses,
        lastSwitch: state.lastSwitch,
      }),
      // Recover saved searches orphaned when an early rewrite build persisted an
      // empty/default `savedSearches` over (and then ignored, via merge) the
      // legacy `all_criteria` key. Runs once per pre-v1 blob and ONLY when the
      // blob has no saved searches, so it never clobbers searches a user still has.
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as Partial<CriteriaState>
        if (version < 1) {
          // Recover saved searches orphaned in the legacy `all_criteria` key when an
          // early rewrite build seeded the built-in defaults over them. UNION the old
          // ones back in (not only when the blob is empty) — a user whose blob now
          // holds just the defaults must still get their custom searches. The persisted
          // blob wins on a name collision, so this never downgrades a search they've
          // since edited; it only ADDS back ones that are missing.
          const storedAll = lsj.get<Record<string, SavedSearch>>('all_criteria')
          if (Object.keys(storedAll).length > 0) {
            p.savedSearches = { ...storedAll, ...(p.savedSearches ?? {}) }
          } else if (!p.savedSearches || Object.keys(p.savedSearches).length === 0) {
            p.savedSearches = { ...DEFAULT_SAVED_SEARCHES }
          }
        }
        if (version < 2 && p.savedSearches) {
          // The i18n rekey (2026-09) moved default saved-search names from raw
          // English text to symbol keys (see LEGACY_DEFAULT_NAME_TO_KEY above).
          // Rename any of the 8 built-in defaults an existing user still has
          // under its old English name, so it keeps translating correctly
          // instead of silently falling back to English. Only renames an EXACT,
          // untouched legacy name, and only if the new key isn't already
          // present — a search the user renamed, or already has under the new
          // key, is left alone.
          const { renamed, nameChanges } = renameLegacyDefaultNamesWithLog(p.savedSearches)
          p.savedSearches = renamed
          if (p.lastSwitch && nameChanges[p.lastSwitch]) {
            p.lastSwitch = nameChanges[p.lastSwitch]
          }
        }
        if (version < 3 && p.savedSearches) {
          // Built-in portfolio searches whose balancer a cleared lender ID switched off
          // (restorePortfolioPresets). A repair that cannot run must never stop the
          // searches loading: a failed migrate leaves the defaults in force, and they
          // would then be saved over the lender's own.
          try {
            restorePortfolioPresets(p.savedSearches)
          } catch (e) {
            console.error('restorePortfolioPresets', e)
          }
        }
        // Version 4: no search keeps a balancer list. merge drops them from every stored copy,
        // whatever its version, and this version's write-back stores the copy without them.
        return p as CriteriaState & CriteriaActions
      },
      // Guard the data-loss bug: the bare `{ ...current, ...persisted }` spread let
      // an empty/missing persisted `savedSearches` wipe out the recovered/default
      // set seeded into the initial state. Keep `current` when persisted is empty.
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<CriteriaState>
        // No balancer list is kept, from a copy of any version (one with no version skips
        // migrate). A list there was worked out for some earlier lender, often another.
        const p = { ...stored }
        // A stored search that is not one (null, text, a list) is not restored: the page keeps
        // Reset's search rather than open on one it cannot read. One is restored with each group
        // it holds that is not an object read as empty, as the filter reads it.
        if (isPlainObject(stored.lastKnown)) {
          const lk = stored.lastKnown
          const group = (g: 'loan' | 'partner' | 'portfolio') => (isPlainObject(lk[g]) ? lk[g] : {})
          p.lastKnown = withBorrowerRegion(withoutBalancerLists({ ...lk, loan: group('loan'), partner: group('partner'), portfolio: group('portfolio') } as unknown as Criteria))
        } else delete p.lastKnown
        if (stored.savedSearches) p.savedSearches = withoutListsIn(stored.savedSearches)
        // The stored copy loses them too, cleaned where it lies rather than replaced by this
        // page's snapshot, which would undo a search another tab has saved since.
        dropStoredBalancerLists('kivalens-criteria', storedCopyWithoutLists)
        const merged = { ...current, ...p }
        const cur = current as CriteriaState & CriteriaActions
        if (
          (!p.savedSearches || Object.keys(p.savedSearches).length === 0) &&
          cur.savedSearches &&
          Object.keys(cur.savedSearches).length > 0
        ) {
          merged.savedSearches = cur.savedSearches
        }
        // Older browsers have no counts. Ignore malformed or orphaned entries
        // without disturbing the lender's saved criteria.
        merged.searchUses = Array.isArray(stored.searchUses) ? stored.searchUses.filter(use =>
          typeof use?.name === 'string' && Number.isSafeInteger(use.count) && use.count > 0 &&
          (use.name === PAYS_BACK_FAST.name || Object.hasOwn(merged.savedSearches, use.name))) : []
        return merged
      },
    },
  ),
)
