import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import { lsj } from '../lib/localStorage'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { getKivaLoans } from '../api/kiva'
import { useLoanStore } from './loanStore'
import { useCompareStore } from './compareStore'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LenderObj {
  lender_id: string
  name?: string
  whereabouts?: string
  country_code?: string
  uid?: string
  member_since?: string
  personal_url?: string
  occupation?: string
  loan_because?: string
  occupational_info?: string
  loan_count?: number
  invitee_count?: number
  image?: { id: number; template_id?: number }
}

export interface UtilsState {
  /** Kiva lender ID from Options */
  lenderId: string
  /** Full lender object fetched from the Kiva API */
  lenderObj: LenderObj | null
  /** Bumps when lender-dependent data should reload */
  lenderDataVersion: number
  /** Global lender-ID modal visibility */
  lenderModalOpen: boolean
  /** Whether the Ask KivaLens widget panel is open */
  askKlOpen: boolean
  /** A seed prompt to auto-send when the widget opens (consumed once) */
  askKlSeed: string | null
  /** User preference: hide the Ask KivaLens AI widget entirely */
  aiWidgetDisabled: boolean
  compareLoans: boolean
  showRssTab: boolean
  showAllLoans: boolean
  showAllLoansChosen: boolean
  /** Initial layout for this browser. Each saved view takes precedence. */
  defaultLayout: 'simple' | 'all' | undefined
  defaultLoanViews?: { cards: 'basic' | 'detailed'; drawer: 'basic' | 'detailed' }
  /** Sticky sort for criteria multi-select dropdowns: alphabetical or by count. */
  criteriaSortMode: 'abc' | 'count'
  /** Sticky: the Teams graphs draw Kiva's totals as sent instead of totalled in date order. */
  teamGraphsRaw: boolean
  /** Server global switch (ASK_KIVALENS_ENABLED + key present); null until checked. */
  aiServerEnabled: boolean | null
  /** AI spotlight: point a bouncing arrow + callout at a UI element (by data-aikl). */
  aiCallout: { target: string; message: string; nonce: number } | null
  /** AI request to switch the Search criteria tab (borrower/partner/portfolio/rss). */
  aiCriteriaTab: { tab: string; nonce: number; guideRss?: boolean } | null
  /** Shared variables (legacy compat for var.get / var.set pattern) */
  sharedVars: Record<string, unknown>
}

export const defaultResultMode = (state: UtilsState) =>
  state.defaultLoanViews?.cards ?? (state.defaultLayout === 'all' ? 'detailed' : 'basic')

export interface UtilsActions {
  setLenderId: (id: string, lenderObj?: LenderObj | null) => void
  setLenderObj: (obj: LenderObj | null) => void
  fetchLenderObj: (lenderId: string, displayError?: boolean) => Promise<void>
  openLenderIdModal: () => void
  closeLenderIdModal: () => void
  openAskKl: (seed?: string) => void
  closeAskKl: () => void
  consumeAskKlSeed: () => string | null
  setAiWidgetDisabled: (disabled: boolean) => void
  setCompareLoans: (enabled: boolean) => void
  setShowRssTab: (enabled: boolean) => void
  setShowAllLoans: (enabled: boolean) => void
  setCriteriaSortMode: (mode: 'abc' | 'count') => void
  setTeamGraphsRaw: (raw: boolean) => void
  setAiServerEnabled: (enabled: boolean) => void
  showCallout: (target: string, message: string) => void
  clearCallout: () => void
  setAiCriteriaTab: (tab: string, guideRss?: boolean) => void
  getVar: (name: string) => unknown
  setVar: (name: string, value: unknown) => void
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

// Each setting of a lender ID is one ask, and a read of the profile belongs to the ask it was
// started in: a profile, or its not-found, that comes back after a newer ask (another ID, or the
// same ID set again with a profile already checked) is dropped, so A, then B, then A again never
// takes the first A's answer. Two reads in the same ask (Options reads the profile on its own)
// are both kept: neither supersedes the other.
let lenderAsk = 0

export const useUtilsStore = create<UtilsState & UtilsActions>()(
  persist(
    immer((set, get) => ({
      // -- state --
      // LEGACY MIGRATION (added 2026-06; remove ~2027-06): seed lenderId from the
      // pre-persist Options blob. persist ('kivalens-utils') wins via merge once set.
      lenderId: lsj.get<{ kiva_lender_id?: string }>('Options').kiva_lender_id ?? '',
      lenderObj: null,
      lenderDataVersion: 0,
      lenderModalOpen: false,
      askKlOpen: false,
      askKlSeed: null,
      aiWidgetDisabled: false,
      compareLoans: false,
      showRssTab: false,
      showAllLoans: false,
      showAllLoansChosen: false,
      defaultLayout: undefined,
      criteriaSortMode: 'count',
      teamGraphsRaw: false,
      aiServerEnabled: null,
      aiCallout: null,
      aiCriteriaTab: null,
      sharedVars: {},

      // ---------------------------------------------------------------
      // Actions
      // ---------------------------------------------------------------

      setLenderId: (id: string, lenderObj: LenderObj | null = null) => {
        lenderAsk++
        const nextId = id.trim()
        const attempt = useLoanStore.getState().pendingCheckout
        if (attempt?.account && attempt.account !== nextId) {
          useLoanStore.setState({ pendingCheckout: { ids: attempt.ids, at: attempt.at, checked: attempt.checked } })
        }
        set((state) => {
          state.lenderId = nextId
          state.lenderObj = nextId ? lenderObj as never : null
          state.lenderDataVersion += 1
        })
        // lenderId is persisted by zustand ('kivalens-utils'); no legacy Options
        // write, and no synthetic 'storage' event — zustand re-renders consumers.

        // Propagate to kivaloans singleton. The balancers follow it: each works its list out
        // from the catalog's lender (portfolioBalancer in server/loanFilter.mjs), and no
        // search keeps a list of its own, so nothing stored has to be let go here.
        const kl = getKivaLoans()
        kl?.setLender(nextId)

        if (nextId) {
          if (!lenderObj) {
            void get().fetchLenderObj(nextId, true)
          }
          // A new lender's own loans are read now, and the search is filtered again as that
          // read starts (lender_loans_event in useKivaLensInit).
        } else {
          // Nothing is read for no lender: filtered again here, the balancers apply nothing
          // and the line under the count asks for a lender ID.
          useLoanStore.getState().filterLoans()
        }
      },

      setLenderObj: (obj: LenderObj | null) => {
        set((state) => {
          state.lenderObj = obj as never
        })
        if (obj) {
          lsj.set('lenderObj', obj)
        }
      },

      openLenderIdModal: () => {
        set((state) => {
          state.lenderModalOpen = true
        })
      },

      closeLenderIdModal: () => {
        set((state) => {
          state.lenderModalOpen = false
        })
      },

      openAskKl: (seed?: string) => {
        // A saved open chat or a shortcut must not reopen a hidden assistant.
        if (get().aiWidgetDisabled) return
        set((state) => {
          state.askKlOpen = true
          if (seed) state.askKlSeed = seed
        })
      },

      closeAskKl: () => {
        set((state) => {
          state.askKlOpen = false
        })
      },

      consumeAskKlSeed: () => {
        const seed = get().askKlSeed
        if (seed) {
          set((state) => {
            state.askKlSeed = null
          })
        }
        return seed
      },

      setAiWidgetDisabled: (disabled: boolean) => {
        set((state) => {
          state.aiWidgetDisabled = disabled
          if (disabled) {
            state.askKlOpen = false
            state.askKlSeed = null
          }
        })
      },

      setCompareLoans: (enabled) => {
        set({ compareLoans: enabled })
        if (!enabled) useCompareStore.getState().clear()
      },

      setShowRssTab: (enabled) => {
        set((state) => {
          state.showRssTab = enabled
          if (!enabled && state.aiCriteriaTab?.tab === 'rss') state.aiCriteriaTab = null
        })
      },

      setShowAllLoans: (enabled) => {
        try {
          set({ showAllLoans: enabled, showAllLoansChosen: true })
        } catch (error) {
          reportProblem('Save unfiltered search preference: ' + reasonOf(error))
        }
        useLoanStore.getState().filterLoans()
      },

      setCriteriaSortMode: (mode: 'abc' | 'count') => {
        set((state) => {
          state.criteriaSortMode = mode
        })
      },

      setTeamGraphsRaw: (raw: boolean) => {
        set((state) => {
          state.teamGraphsRaw = raw
        })
      },

      setAiServerEnabled: (enabled: boolean) => {
        set((state) => {
          state.aiServerEnabled = enabled
        })
      },

      showCallout: (target: string, message: string) => {
        const nonce = (get().aiCallout?.nonce ?? 0) + 1
        set((state) => {
          state.aiCallout = { target, message, nonce }
        })
      },

      clearCallout: () => {
        set((state) => {
          state.aiCallout = null
        })
      },

      setAiCriteriaTab: (tab: string, guideRss = false) => {
        if (tab === 'rss' && !get().showRssTab) return
        const nonce = (get().aiCriteriaTab?.nonce ?? 0) + 1
        set((state) => {
          state.aiCriteriaTab = { tab, nonce, guideRss }
        })
      },

      fetchLenderObj: async (lenderId: string, displayError = false) => {
        if (!lenderId) return
        const ask = lenderAsk
        try {
          const kl = getKivaLoans()
          if (!kl) return

          const lender = await kl.fetchLender(lenderId)
          if (ask !== lenderAsk) return
          get().setLenderObj(lender)
        } catch (err: unknown) {
          // Nor is a superseded ask's failure taken in: a lender ID set since is never cleared.
          if (ask !== lenderAsk) return
          const error = err as { status?: number; message?: string }
          console.warn('fetchLenderObj failed', lenderId, error)
          if (displayError && (error.status === 400 || error.status === 404)) {
            const hint =
              error.status === 400
                ? 'Maybe you used your email address by mistake?'
                : 'Did you change it on Kiva recently?'
            console.error(
              `Invalid Lender ID: ${lenderId}. ${hint} It has been cleared out. Set it again to continue.`,
            )
            // Clear invalid lender id (store is the source of truth now)
            set((state) => {
              state.lenderId = ''
              state.lenderObj = null
              state.lenderDataVersion += 1
            })
            getKivaLoans()?.setLender('')
            useLoanStore.getState().filterLoans()
          }
        }
      },

      getVar: (name: string): unknown => {
        return get().sharedVars[name]
      },

      setVar: (name: string, value: unknown) => {
        set((state) => {
          state.sharedVars[name] = value
        })
      },
    })),
    {
      name: 'kivalens-utils',
      // Version 0 wrote ABC before the lender ever touched a menu. Start those
      // browsers on Count once, then retain either choice across visits.
      version: 1,
      migrate: (stored): Partial<UtilsState> => ({ ...(stored as Partial<UtilsState>), criteriaSortMode: 'count' }),
      partialize: (state) => ({
        lenderId: state.lenderId,
        aiWidgetDisabled: state.aiWidgetDisabled,
        compareLoans: state.compareLoans,
        showRssTab: state.showRssTab,
        defaultLayout: state.defaultLayout,
        defaultLoanViews: state.defaultLoanViews,
        // Automatic store writes must not turn a first-visit default into an opt-out.
        showAllLoans: state.showAllLoansChosen ? state.showAllLoans : undefined,
        criteriaSortMode: state.criteriaSortMode,
        teamGraphsRaw: state.teamGraphsRaw,
      }),
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as Partial<UtilsState>),
        showAllLoansChosen: typeof (persisted as Partial<UtilsState> | undefined)?.showAllLoans === 'boolean',
      }),
    },
  ),
)
