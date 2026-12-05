import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import { lsj } from '../lib/localStorage'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { getKivaLoans } from '../api/kiva'
import { useCriteriaStore } from './criteriaStore'
import { useLoanStore } from './loanStore'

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
  /** Sticky sort for criteria multi-select dropdowns: alphabetical or by count. */
  criteriaSortMode: 'abc' | 'count'
  /** Sticky: the Teams graphs draw Kiva's totals as sent instead of totalled in date order. */
  teamGraphsRaw: boolean
  /** Server global switch (ASK_KIVALENS_ENABLED + key present); null until checked. */
  aiServerEnabled: boolean | null
  /** AI spotlight: point a bouncing arrow + callout at a UI element (by data-aikl). */
  aiCallout: { target: string; message: string; nonce: number } | null
  /** AI request to switch the Search criteria tab (borrower/partner/portfolio/rss). */
  aiCriteriaTab: { tab: string; nonce: number } | null
  /** Shared variables (legacy compat for var.get / var.set pattern) */
  sharedVars: Record<string, unknown>
}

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
  setCriteriaSortMode: (mode: 'abc' | 'count') => void
  setTeamGraphsRaw: (raw: boolean) => void
  setAiServerEnabled: (enabled: boolean) => void
  showCallout: (target: string, message: string) => void
  clearCallout: () => void
  setAiCriteriaTab: (tab: string) => void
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
      criteriaSortMode: 'abc',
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
        const previousId = get().lenderId
        set((state) => {
          state.lenderId = nextId
          state.lenderObj = nextId ? lenderObj as never : null
          state.lenderDataVersion += 1
        })
        // lenderId is persisted by zustand ('kivalens-utils'); no legacy Options
        // write, and no synthetic 'storage' event — zustand re-renders consumers.

        // Another lender's lists are that lender's: let go of them before this lender's are
        // read, or the filter keeps standing in with them (a list is used until its slice
        // arrives) and the search hides loans by a portfolio that is no longer the lender's.
        if (nextId && previousId && previousId !== nextId) {
          try {
            useCriteriaStore.getState().releasePortfolioBalancers()
          } catch (e) {
            // The catalog must still follow the lender below, whatever the stored searches hold.
            reportProblem(`Letting go of the previous lender's balancer lists failed: ${reasonOf(e)}`)
          }
        }

        // Propagate to kivaloans singleton
        const kl = getKivaLoans()
        kl?.setLender(nextId)

        if (nextId) {
          if (!lenderObj) {
            void get().fetchLenderObj(nextId, true)
          }
          useCriteriaStore.getState().updateBalancers()
        } else {
          // Let go of what this lender's portfolio put into the balancers.
          useCriteriaStore.getState().releasePortfolioBalancers()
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
          if (disabled) state.askKlOpen = false
        })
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

      setAiCriteriaTab: (tab: string) => {
        const nonce = (get().aiCriteriaTab?.nonce ?? 0) + 1
        set((state) => {
          state.aiCriteriaTab = { tab, nonce }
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
      partialize: (state) => ({
        lenderId: state.lenderId,
        aiWidgetDisabled: state.aiWidgetDisabled,
        criteriaSortMode: state.criteriaSortMode,
        teamGraphsRaw: state.teamGraphsRaw,
      }),
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as Partial<UtilsState>),
      }),
    },
  ),
)
