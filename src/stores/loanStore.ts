import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import { setAutoFreeze } from 'immer'

// The Loans singleton mutates loan objects in-place (Object.assign in
// mergeExtraLoanData, mergeLoanAndNotify, etc.).  Immer's auto-freeze would
// make those objects read-only and break mutations, so we disable it.
setAutoFreeze(false)
import type { BasketItem, Criteria, KivaLoan, ProgressEvent, RunningTotals } from '../types'
import { lsj } from '../lib/localStorage'
import { LENDER_LOANS_FILTER_DEPENDENCY } from '../lib/filterReadiness'
import { getKivaLoans } from '../api/kiva'
import { useCriteriaStore } from './criteriaStore'
import { useUtilsStore } from './utilsStore'
import { shouldRunSearch } from '../lib/freshCriteria'
import { isFundraising, partnerModeGaps, partnerRangeValues, rangeDistributions, type RangeDistributions } from '../../server/loanFilter.mjs'
import { DATA_MAX_KEYS, partnerSliderMaxima, rangeBinSpecs } from '../lib/sliderConfig'
import { afterNextPaint } from '../lib/afterNextPaint'
import { forgetLoans, markUnavailable, rememberLoans, type BasketSource } from '../lib/replacements'
import { lendAmountFor } from '../lib/kivaCheckout'
import { BASKET_MAX } from '../../server/lendAmount.mjs'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * A change to the basket the lender did not make: loans that finished funding or
 * are gone from Kiva, amounts lowered to what a loan still needs. Counts, so the
 * page says them in the lender's language; a string is a message already translated.
 */
export type BasketNotice = string | { funded: number; lowered: number } | { unavailable: number }

export interface BasketEntry {
  id: number
  amount: number
  loan: KivaLoan | undefined
}

/**
 * Outcome of verifying one orphan basket id against Kiva.
 *  - loan present + fundraising  -> keep (hydrate; it was just missing locally)
 *  - loan present, not fundraising -> remove (funded/expired/in_repayment/...)
 *  - loan === null               -> remove (Kiva reports the id invalid/gone)
 *  - transientError === true     -> keep (couldn't verify; retry later)
 */
export type OrphanProbe = {
  id: number
  loan?: { status?: string } | null
  transientError?: boolean
}

/**
 * Pure decision logic for reconcileBasketOrphans (exported for testing).
 * Safety rule: only confirmed-fundraising loans are kept, and loans we could
 * not verify (transientError) are left alone. Everything else — confirmed
 * non-fundraising or confirmed gone — is removable.
 */
export function partitionBasketOrphans(
  probes: OrphanProbe[],
): { removeIds: number[]; fundraising: number[] } {
  const removeIds: number[] = []
  const fundraising: number[] = []
  for (const p of probes) {
    if (p.transientError) continue // couldn't verify — never destroy on doubt
    if (p.loan?.status === 'fundraising') fundraising.push(p.id)
    else removeIds.push(p.id) // non-fundraising, or confirmed gone (loan null)
  }
  return { removeIds, fundraising }
}

export interface LoanState {
  /** All loans loaded from Kiva */
  loans: KivaLoan[]
  catalogVersion: number
  /** Last filtered result set */
  filteredLoans: KivaLoan[]
  /** Whether a filter pass returned the same result as last time */
  filteredSameAsLast: boolean
  /** Histograms behind the range sliders: per slider, the loans matching every
   *  OTHER criterion, binned along its scale. Null until first computed, or
   *  when the lender turned criteria graphs off in Options. */
  rangeDistributions: RangeDistributions | null
  /** Upper ends of the partner sliders that follow the data (years on Kiva, loans
   *  posted, fundraising loans), from the loaded partners. Empty until computed. */
  sliderMaxima: Record<string, number>
  /** Loans matching every other criterion that the MFI/Direct mode or the
   *  already-lent filter keeps out of view — what the count bar explains. */
  countGaps: { directNotShown: number; mfiNotShown: number; alreadyLentHidden: number; heldByCaps: number }
  /** Basket items persisted to localStorage */
  basket: BasketItem[]
  sources: BasketSource[]
  /** Loans that can still be lent to (fundraising, not fully funded): the total in
   *  "Showing X of Y". Also a recompute trigger for option lists. */
  loanCount: number
  /** Download / initial-load progress */
  downloading: boolean
  /** The catalog failed to load and no loans are coming (Loans.catalogFailed): pages that wait on it say so. */
  catalogFailed: boolean
  downloadProgress: ProgressEvent | null
  /** Currently selected loan id (for detail view) */
  selectedId: number | null
  /** Live running totals from the websocket channel */
  runningTotals: RunningTotals | null
  /** Secondary-load status label */
  secondaryStatus: string | null
  /** Background resync state label */
  backgroundResyncState: string | null
  /** Transient notice shown when the basket is auto-adjusted (loans removed/capped) */
  /** What the basket page tells the lender changed: text already in their language, or counts it words (BasketNoticeText). */
  basketNotice: BasketNotice | null
  /** True while the lender's funded-loan list is downloading (portfolio exclusion pending) */
  lenderLoansLoading: boolean
  /** Async dependencies that can still change an active filtering result. */
  pendingFilterDependencies: string[]
  /** Slices of the lender's portfolio Kiva would not return, so a balancer on them is not applied. */
  balancerFailures: Array<{ sliceBy: string; include: string }>
  /** Moves on each Try again of the lender's portfolio, so what shows it reads again. */
  balancerRetries: number
  /** Goes up each time part of the lender's portfolio arrives or fails, so counts that waited for it count again. */
  balancerDataVersion: number
  /** Snapshot of loan ids sent to Kiva at checkout, awaiting outcome confirmation (T1.1) */
  pendingCheckout: {
    ids: number[]
    at: number
    account?: string
    alreadySupported?: number[]
    checked?: number[]
    resolved?: Partial<Record<'portfolio' | 'manual' | 'closed', number[]>>
  } | null
}

export interface LoanActions {
  // ---- Basket -----------------------------------------------------------
  /** Adds a loan at lendAmountFor what it still needs: KIVA_LEND_AMOUNT, or less for a loan that needs less. There is no amount to choose. */
  addToBasket: (loanId: number, original?: Criteria) => void
  closeBasketLoan: (id: number) => void
  replaceClosedLoan: (closedId: number, choice: KivaLoan) => void
  removeFromBasket: (loanId: number) => void
  batchAddToBasket: (items: BasketItem[]) => void
  batchRemoveFromBasket: (loanIds: number[], decision?: 'portfolio' | 'manual') => void
  clearBasket: () => void
  /** Set every basket item to lendAmountFor what its loan still needs now, and drop the loans that need nothing */
  adjustBasketAmountsToWhatsLeft: () => void
  /** Return hydrated basket entries (with loan objects attached) */
  getBasket: () => BasketEntry[]
  /** Check whether a loan is in the basket */
  inBasket: (loanId: number) => boolean
  /** Verify basket ids that have no local loan data against Kiva and drop the
   *  ones that are no longer fundraising (funded/expired/refunded/gone). */
  reconcileBasketOrphans: () => Promise<void>

  // ---- Loans ------------------------------------------------------------
  setLoans: (loans: KivaLoan[]) => void
  setFilteredLoans: (loans: KivaLoan[], sameAsLast: boolean) => void
  filterLoans: (criteria?: Criteria, force?: boolean) => void
  setSelectedId: (id: number | null) => void
  setDownloading: (downloading: boolean) => void
  setDownloadProgress: (progress: ProgressEvent | null) => void
  setRunningTotals: (totals: RunningTotals | null) => void
  setSecondaryStatus: (label: string | null) => void
  setBackgroundResyncState: (state: string | null) => void
  setBasketNotice: (msg: BasketNotice | null) => void
  setLenderLoansLoading: (loading: boolean) => void
  setFilterDependencyLoading: (key: string, loading: boolean) => void
  /** Try again for every slice of the lender's portfolio Kiva would not return. */
  retryPortfolioReads: () => void
  /** Record the loan ids sent to Kiva so the outcome can be reconciled on return */
  beginCheckout: (ids: number[]) => void
  clearPendingCheckout: () => void
  getLoan: (id: number) => KivaLoan | undefined

  // ---- Refresh ----------------------------------------------------------
  refreshBasketLoans: () => Promise<void>
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

const NO_GAPS = { directNotShown: 0, mfiNotShown: 0, alreadyLentHidden: 0, heldByCaps: 0 }

// Newest-wins ticket for the deferred histogram computation in filterLoans.
let distributionJob = 0

// Unchanged histograms keep their reference, so the sliders do not re-render.
// The total in "Showing X of Y": loans a search could show. Loans that funded while
// the page was open stay loaded for their open detail, but are not counted.
function countFundraising(loans: readonly KivaLoan[]): number {
  let n = 0
  for (const loan of loans) if (isFundraising(loan)) n += 1
  return n
}

function sameDistributions(a: RangeDistributions | null, b: RangeDistributions | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  // The per-bar counts through result caps change with a cap even when the bars do not.
  if (!!a.shown !== !!b.shown) return false
  const pairs: Array<[Record<string, number[]>, Record<string, number[]>]> = [[a.loan, b.loan], [a.partner, b.partner]]
  if (a.shown && b.shown) pairs.push([a.shown.loan, b.shown.loan], [a.shown.partner, b.shown.partner])
  for (const [left, right] of pairs) {
    const keys = Object.keys(right)
    if (keys.length !== Object.keys(left).length) return false
    for (const key of keys) {
      const x = left[key]
      const y = right[key]
      if (!x || x.length !== y.length) return false
      for (let i = 0; i < y.length; i++) if (x[i] !== y[i]) return false
    }
  }
  return true
}

/** What a loan is added at, from what the loaded loan still needs (lendAmountFor). */
function amountFor(loanId: number): number {
  return lendAmountFor(getKivaLoans()?.getById(loanId)?.kl_still_needed)
}

/**
 * A basket item at what it goes to Kiva at: never more than amountFor its loan,
 * whoever asks. It may be less, as a caller filling up to a total may hand in.
 */
function atKivasAmount(item: BasketItem): BasketItem {
  const most = amountFor(item.loan_id)
  const amount = Number(item.amount)
  return { ...item, amount: amount > 0 ? Math.min(amount, most) : most }
}

// Retire a loan in the same storage write as its removal. A later addition of
// the same loan must never inherit the previous attempt.
function retireCheckoutLoans(state: Pick<LoanState, 'basket' | 'pendingCheckout'>, decision?: 'portfolio' | 'manual' | 'closed') {
  const attempt = state.pendingCheckout
  if (!attempt) return
  const held = new Set(state.basket.map(b => b.loan_id))
  const ids = attempt.ids.filter(id => held.has(id))
  if (!ids.length) state.pendingCheckout = null
  else if (ids.length !== attempt.ids.length) {
    if (decision) {
      const removed = attempt.ids.filter(id => !held.has(id))
      attempt.resolved ??= {}
      attempt.resolved[decision] = [...(attempt.resolved[decision] ?? []), ...removed]
    }
    if (attempt.checked) attempt.checked = attempt.checked.filter(id => held.has(id))
    attempt.ids = ids
  }
}

function total(items: BasketItem[]) {
  return items.reduce((sum, b) => sum + b.amount, 0)
}

export const useLoanStore = create<LoanState & LoanActions>()(
  persist(
    immer((set, get) => ({
      // -- state --
      loans: [],
      catalogVersion: 0,
      filteredLoans: [],
      filteredSameAsLast: false,
      rangeDistributions: null,
      sliderMaxima: {},
      countGaps: NO_GAPS,
      basket: lsj.getA<BasketItem>('basket'),
      sources: [],
      loanCount: 0,
      downloading: true,
      catalogFailed: false,
      downloadProgress: null,
      selectedId: null,
      runningTotals: null,
      secondaryStatus: null,
      backgroundResyncState: null,
      basketNotice: null,
      lenderLoansLoading: false,
      pendingFilterDependencies: [],
      balancerFailures: [],
      balancerRetries: 0,
      balancerDataVersion: 0,
      pendingCheckout: null,

      // ---------------------------------------------------------------
      // Basket actions
      // ---------------------------------------------------------------

      addToBasket: (loanId, original) => {
        const loan = getKivaLoans()?.getById(loanId)
        const criteria = original ?? useCriteriaStore.getState().lastKnown
        const fromResults = original || get().filteredLoans.some(l => l.id === loanId)
        set((state) => {
          if (state.basket.some((bi) => bi.loan_id === loanId)) return
          const amount = amountFor(loanId)
          if (total(state.basket) + amount > BASKET_MAX) return
          state.basket.push({ loan_id: loanId, amount })
          if (loan && fromResults) rememberLoans(state.sources, criteria, [loan])
        })
      },

      replaceClosedLoan: (closedId, choice) => {
        const source = get().sources.find(g => g.loans.some(l => l.id === closedId && l.removed))
        if (!source || get().inBasket(choice.id)) return
        set(state => {
          if (total(state.basket) + amountFor(choice.id) > BASKET_MAX) return
          forgetLoans(state.sources, new Set([closedId]))
          rememberLoans(state.sources, source.criteria, [choice])
          state.basket.push({ loan_id: choice.id, amount: amountFor(choice.id) })
        })
      },

      closeBasketLoan: id => {
        set(state => {
          if (!state.basket.some(b => b.loan_id === id)) return
          state.basket = state.basket.filter(b => b.loan_id !== id)
          state.basketNotice = { funded: 1, lowered: 0 }
          markUnavailable(state.sources, new Set([id]), state.pendingCheckout?.ids)
          retireCheckoutLoans(state, 'closed')
        })
      },

      removeFromBasket: (loanId: number) => {
        set((state) => {
          forgetLoans(state.sources, new Set([loanId]))
          state.basket = state.basket.filter((bi) => bi.loan_id !== loanId)
          retireCheckoutLoans(state)
        })
      },

      batchAddToBasket: (items: BasketItem[]) => {
        set((state) => {
          // Dedup against what's already in the basket AND within `items` itself,
          // mirroring addToBasket's single-item guard so no caller can create
          // duplicate basket entries.
          const seen = new Set(state.basket.map((bi) => bi.loan_id))
          const toAdd: BasketItem[] = []
          for (const it of items) {
            if (seen.has(it.loan_id)) continue
            seen.add(it.loan_id)
            toAdd.push(atKivasAmount(it))
          }
          if (toAdd.length && total(state.basket) + total(toAdd) <= BASKET_MAX) {
            state.basket = state.basket.concat(toAdd)
            const added = new Set(toAdd.map(b => b.loan_id))
            const loans = get().filteredLoans.filter(l => added.has(l.id))
            rememberLoans(state.sources, useCriteriaStore.getState().lastKnown, loans)
          }
        })
      },

      batchRemoveFromBasket: (loanIds, decision) => {
        if (!loanIds.length) return
        set((state) => {
          forgetLoans(state.sources, new Set(loanIds))
          state.basket = state.basket.filter(
            (bi) => !loanIds.includes(bi.loan_id),
          )
          retireCheckoutLoans(state, decision)
        })
      },

      clearBasket: () => {
        set((state) => {
          state.basket = []
          state.sources = []
          retireCheckoutLoans(state)
        })
      },

      adjustBasketAmountsToWhatsLeft: () => {
        const entries = get().getBasket()
        const originalAmounts = new Map(get().basket.map((bi) => [bi.loan_id, bi.amount]))
        set((state) => {
          // Each item counts for what its loan is added at now. That lowers an item
          // whose loan needs less than before. It also raises one back, because a
          // loan's need grows again when someone else's basket at Kiva lets it go,
          // and the lender has no control here to raise it with. A loan with
          // nothing left counts 0 and is dropped below.
          for (const entry of entries) {
            if (!entry.loan) continue
            const bi = state.basket.find((b) => b.loan_id === entry.id)
            const left = entry.loan.kl_still_needed
            if (bi && left != null) bi.amount = left > 0 ? lendAmountFor(left) : 0
          }
          const before = state.basket.length
          // Remove items with zero amount (fully funded)
          state.basket = state.basket.filter((bi) => bi.amount > 0)
          // Remove non-fundraising loans
          const nonFundraising = entries
            .filter((e) => e.loan && e.loan.status !== 'fundraising')
            .map((e) => e.id)
          if (nonFundraising.length) {
            state.basket = state.basket.filter(
              (bi) => !nonFundraising.includes(bi.loan_id),
            )
          }
          // T1.5: tell the user what silently changed. Count removals and
          // amount reductions (among surviving items) and surface a notice.
          const removed = before - state.basket.length
          if (removed) {
            const kept = new Set(state.basket.map(b => b.loan_id))
            markUnavailable(state.sources, new Set([...originalAmounts.keys()].filter(id => !kept.has(id))), state.pendingCheckout?.ids)
            retireCheckoutLoans(state, 'closed')
          }
          let reduced = 0
          for (const bi of state.basket) {
            const orig = originalAmounts.get(bi.loan_id)
            if (orig != null && bi.amount < orig) reduced++
          }
          if (removed > 0 || reduced > 0) state.basketNotice = { funded: removed, lowered: reduced }
        })
      },

      getBasket: (): BasketEntry[] => {
        const { basket } = get()
        const kl = getKivaLoans()
        return basket
          .map((bi) => ({
            id: bi.loan_id,
            amount: bi.amount,
            loan: kl?.getById(bi.loan_id),
          }))
          .filter((bi) => bi.loan !== undefined)
      },

      inBasket: (loanId: number): boolean => {
        return get().basket.some((bi) => bi.loan_id === loanId)
      },

      reconcileBasketOrphans: async (): Promise<void> => {
        const kl = getKivaLoans()
        const state = get()
        // Only after the dataset has loaded; otherwise a missing loan just means
        // "not downloaded yet" and we'd wrongly purge still-fundraising loans.
        if (!kl || state.downloading || state.loans.length === 0) return
        const orphanIds = state.basket
          .map((bi) => bi.loan_id)
          .filter((id) => !kl.getById(id))
        if (!orphanIds.length) return
        // Verify each orphan independently. Kiva's batch loans() endpoint 404s
        // the WHOLE request if any single id is invalid, so one dead id would
        // mask the status of the others. Per-id isolates each outcome.
        await kl.withLoanRead(async read => {
          const answers: OrphanProbe[] = await Promise.all(
            orphanIds.map(async (id): Promise<OrphanProbe> => {
              try {
                const loans = await kl.fetchLoansByIds([id])
                const loan = loans.find((l) => l.id === id)
                // Only act on the loan we actually asked for. A success that
                // didn't return it is ambiguous — keep rather than destroy.
                return loan ? { id, loan } : { id, transientError: true }
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e)
                // "Invalid loan ID" => the loan is gone (removable). Anything
                // else (network / 5xx) is transient => keep and retry later.
                const gone = /InvalidIdentifier|Invalid loan ID/i.test(msg)
                return { id, loan: gone ? null : undefined, transientError: !gone }
              }
            }),
          )
          // Recheck after the entire group settles. Another lookup may have
          // verified a loan while a slower orphan was still in flight.
          const probes = answers.filter(p => !p.transientError && kl.acceptLoanRead(p.id, read))
          const { removeIds, fundraising } = partitionBasketOrphans(probes)
          // Still-fundraising orphans were merely absent from the local set;
          // hydrate them so they display instead of vanishing from the basket.
          const loanById = new Map(
            probes.filter((p) => p.loan).map((p) => [p.id, p.loan as unknown as KivaLoan]),
          )
          const fundraisingLoans = fundraising
            .map((id) => loanById.get(id))
            .filter((l): l is KivaLoan => Boolean(l))
          if (fundraisingLoans.length) kl.setKivaLoans(fundraisingLoans, false, false, read)
          if (!fundraisingLoans.length && !removeIds.length) return
          set((s) => {
            if (fundraisingLoans.length) {
              // Sync the store's reactive loan array with the singleton so basket
              // entries recompute and the newly hydrated loans show.
              s.loans = kl.loansFromKiva as never
              s.catalogVersion++
              s.loanCount = countFundraising(kl.loansFromKiva)
            }
            if (removeIds.length) {
              const gone = new Set(removeIds.filter(id => s.basket.some(b => b.loan_id === id)))
              markUnavailable(s.sources, gone, s.pendingCheckout?.ids)
              s.basket = s.basket.filter((bi) => !removeIds.includes(bi.loan_id))
              retireCheckoutLoans(s, 'closed')
              s.basketNotice = { unavailable: removeIds.length }
            }
          })
        })
      },

      // ---------------------------------------------------------------
      // Loan actions
      // ---------------------------------------------------------------

      setLoans: (loans: KivaLoan[]) => {
        set((state) => {
          state.loans = loans as never
          state.catalogVersion++
          state.loanCount = countFundraising(loans)
          state.downloading = false
        })
      },

      setFilteredLoans: (loans: KivaLoan[], sameAsLast: boolean) => {
        set((state) => {
          state.filteredLoans = loans as never
          state.filteredSameAsLast = sameAsLast
        })
      },

      filterLoans: (criteria?: Criteria, force = false) => {
        const kl = getKivaLoans()
        if (!kl || !kl.isReady()) return

        // If no criteria supplied, pull from criteria store
        if (!criteria) {
          criteria = useCriteriaStore.getState().getLastCriteria()
        }

        const prev = get().filteredLoans
        // Every catalog refresh also comes through here. Keep the catalog and
        // its slider previews available, but never run an idle results query.
        const run = shouldRunSearch(criteria, useUtilsStore.getState().showAllLoans)
        const next = run ? kl.filter(criteria, true) : []
        if (!run) kl.lastFiltered = next
        const same =
          prev === next ||
          (prev != null &&
            next != null &&
            prev.length === next.length &&
            prev.every((v, i) => v.id === next[i]?.id))

        set((state) => {
          // kl.filter() always returns a fresh array. When the result is
          // identical to last time (a no-op re-filter, e.g. an echoed criteria
          // push), keep the SAME reference so filteredLoans subscribers (Search,
          // the loan list, Live) don't re-render on every such pass.
          //
          // `force` overrides that: a background resync mutates funded_amount on
          // existing loans IN PLACE, so the id-set is unchanged (same === true)
          // even though the data changed. Without forcing, the funding bars would
          // never re-render until a loan was evicted. The background_updated path
          // passes force=true; it fires ~once per 10-min resync, so there is no
          // idle-render cost. (filteredLoans is not persisted, so no extra write.)
          if (!same || (force && run)) state.filteredLoans = next as never
          if (!run) state.countGaps = NO_GAPS
          state.filteredSameAsLast = same
          state.loanCount = countFundraising(kl.loansFromKiva)
        })

        // The slider histograms follow the same criteria, but only after the
        // result list has been PAINTED: the lender sees the loans first, then
        // the bars catch up a frame later. Only the newest request is computed.
        // They depend on the criteria, not on the result list, so they are
        // refreshed even when the list came back identical.
        const job = ++distributionJob
        const forCriteria = criteria
        afterNextPaint(() => {
          if (job !== distributionJob) return
          const ctx = kl.filterContext()
          // The sliders' data-derived upper ends and the histograms are published
          // together, so a slider's scale and its bars always describe the same layout.
          const maxima = partnerSliderMaxima(partnerRangeValues(ctx, DATA_MAX_KEYS))
          const hidden = !!lsj.get<{ hide_criteria_graphs?: boolean }>('Options').hide_criteria_graphs
          const next = hidden ? null : rangeDistributions(forCriteria, ctx, rangeBinSpecs(maxima))
          const sameMaxima = DATA_MAX_KEYS.every((key) => get().sliderMaxima[key] === maxima[key])
          // What the count bar explains, from the same criteria and the same pass: the
          // explanation arrives with the bars, a frame after the results.
          const { directNotShown, mfiNotShown, alreadyLentHidden, heldByCaps } = run ? partnerModeGaps(forCriteria, ctx) : NO_GAPS
          const gaps = get().countGaps
          const sameGaps = gaps.directNotShown === directNotShown && gaps.mfiNotShown === mfiNotShown && gaps.alreadyLentHidden === alreadyLentHidden && gaps.heldByCaps === heldByCaps
          if (sameMaxima && sameGaps && sameDistributions(get().rangeDistributions, next)) return
          set((state) => {
            state.rangeDistributions = next as never
            if (!sameMaxima) state.sliderMaxima = maxima
            if (!sameGaps) state.countGaps = { directNotShown, mfiNotShown, alreadyLentHidden, heldByCaps }
          })
        })
      },

      setSelectedId: (id: number | null) => {
        set((state) => {
          state.selectedId = id
        })
      },

      setDownloading: (downloading: boolean) => {
        set((state) => {
          state.downloading = downloading
        })
      },

      setDownloadProgress: (progress: ProgressEvent | null) => {
        set((state) => {
          state.downloadProgress = progress as never
        })
      },

      setRunningTotals: (totals: RunningTotals | null) => {
        set((state) => {
          state.runningTotals = totals as never
        })
      },

      setSecondaryStatus: (label: string | null) => {
        set((state) => {
          state.secondaryStatus = label
        })
      },

      setBackgroundResyncState: (state_label: string | null) => {
        set((s) => {
          s.backgroundResyncState = state_label
        })
      },

      setBasketNotice: (msg: BasketNotice | null) => {
        set((state) => {
          state.basketNotice = msg
        })
      },

      setLenderLoansLoading: (loading: boolean) => {
        set((state) => {
          state.lenderLoansLoading = loading
          if (loading) {
            if (!state.pendingFilterDependencies.includes(LENDER_LOANS_FILTER_DEPENDENCY)) {
              state.pendingFilterDependencies.push(LENDER_LOANS_FILTER_DEPENDENCY)
            }
          } else {
            state.pendingFilterDependencies = state.pendingFilterDependencies.filter(
              (key) => key !== LENDER_LOANS_FILTER_DEPENDENCY,
            )
          }
        })
      },

      retryPortfolioReads: () => {
        getKivaLoans()?.retryBalancerData()
        set((state) => {
          state.balancerFailures = []
          state.balancerRetries += 1
        })
        get().filterLoans()
      },

      setFilterDependencyLoading: (key: string, loading: boolean) => {
        set((state) => {
          if (loading) {
            if (!state.pendingFilterDependencies.includes(key)) {
              state.pendingFilterDependencies.push(key)
            }
          } else {
            state.pendingFilterDependencies = state.pendingFilterDependencies.filter(
              (pendingKey) => pendingKey !== key,
            )
          }
        })
      },

      beginCheckout: (ids: number[]) => {
        set((state) => {
          if (state.pendingCheckout || !ids.length) return
          const kl = getKivaLoans()
          const account = kl?.lenderLoansVerified && kl.lenderId
          const before = account && kl.lenderLoans[account]
          state.pendingCheckout = {
            ids, at: Date.now(),
            ...(account && before ? { account, alreadySupported: ids.filter(id => before.includes(id)) } : {}),
          }
        })
      },

      clearPendingCheckout: () => {
        set((state) => {
          state.pendingCheckout = null
        })
      },

      getLoan: (id: number): KivaLoan | undefined => {
        return getKivaLoans()?.getById(id)
      },

      // ---------------------------------------------------------------
      // Refresh
      // ---------------------------------------------------------------

      refreshBasketLoans: async () => {
        const kl = getKivaLoans()
        if (!kl) return
        const ids = get().basket.map((bi) => bi.loan_id)
        await kl.refreshLoans(ids)
        get().adjustBasketAmountsToWhatsLeft()
      },
    })),
    {
      name: 'kivalens-basket',
      // Persist the basket and any in-flight checkout so the outcome can be
      // reconciled after the user returns (even via the checkout tab / a reload).
      partialize: (state) => ({ basket: state.basket, pendingCheckout: state.pendingCheckout, sources: state.sources }),
      // A basket stored while an amount could still be chosen here may hold $50 or
      // $100 against a loan. It is read back at what the loan will go to Kiva at, so
      // the totals on screen are the ones Kiva will show.
      merge: (persisted, current) => {
        const stored = persisted as Partial<LoanState> | undefined
        return {
          ...current,
          ...stored,
          sources: Array.isArray(stored?.sources) ? stored.sources.filter(g => g?.criteria?.loan && Array.isArray(g.loans)) : [],
          ...(Array.isArray(stored?.basket) ? { basket: stored.basket.map(atKivasAmount) } : {}),
        }
      },
    },
  ),
)
