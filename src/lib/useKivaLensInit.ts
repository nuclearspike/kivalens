import { useEffect, useRef } from 'react'
import { createKivaLoans, getKivaLoans } from '../api/kiva'
import type { Loans } from '../api/kiva'
import { useLoanStore } from '../stores/loanStore'
import { useCriteriaStore } from '../stores/criteriaStore'
import { useUtilsStore } from '../stores/utilsStore'
import { lsj } from './localStorage'
import { forgetLegacyInstallId } from './rum/identity'
import { applyBalancerData, publishBalancerState } from './balancerEvents'

/**
 * Bootstrap hook — creates the KivaLoans singleton, starts the download,
 * and wires notification events to the Zustand stores.
 *
 * Call once from the root layout component.
 *
 * The singleton creation + init is guarded by a ref so it only runs once,
 * but the notification subscription runs on every mount.  This is critical
 * for React strict mode where the effect mounts → unmounts → remounts.
 */
/**
 * The catalog has arrived: the list shows the search as it stands now. It is not the
 * search read when the app started: the lender may have changed it while the catalog
 * loaded, and filtering with the startup copy would show results for a search no
 * longer in force (the panel and the MFI Only dialog would describe another one).
 */
export function showLoadedCatalog(kl: Pick<Loans, 'loansFromKiva'>) {
  const store = useLoanStore.getState()
  store.setLoans(kl.loansFromKiva)
  store.setDownloading(false)
  useLoanStore.setState({ catalogFailed: false })
  store.filterLoans()
}

export function useKivaLensInit() {
  const initialized = useRef(false)

  useEffect(() => {
    const criteria = useCriteriaStore.getState().getLastCriteria()
    let kl: Loans

    // Create & init the singleton only once
    if (!initialized.current) {
      initialized.current = true
      const options = lsj.get<Record<string, any>>('Options')
      const seededLenderId = useUtilsStore.getState().lenderId
      kl = createKivaLoans(10 * 60_000) // 10 minute resync interval
      // setLender() announces synchronously during init(), before this hook installs
      // its event subscriber. Seed the store first so initial portfolio loading is
      // never missed; the eventual "done" event clears it normally.
      useLoanStore.getState().setLenderLoansLoading(Boolean(seededLenderId))
      // Source the lender id from the store (single source of truth); the rest of
      // the engine config still comes from the Options blob.
      kl.init(
        criteria,
        () => ({
          ...lsj.get<Record<string, any>>('Options'),
          kiva_lender_id: useUtilsStore.getState().lenderId,
        }),
        {
          maxConcurrent: options.maxConcurrent ?? 8,
        },
      )
      // An install number earlier versions stored; nothing reads it (see identity.ts).
      forgetLegacyInstallId()
      if (seededLenderId) {
        void useUtilsStore.getState().fetchLenderObj(seededLenderId, false)
      }

      // Load the authoritative facet taxonomy (sectors/activities/themes/tags)
      // the server pulls from Kiva's GraphQL — the dropdowns merge this with
      // their hard-coded baseline so the lists are always complete.
      void fetch('/api/options')
        .then((r) => (r.ok ? r.json() : null))
        .then((opts) => {
          if (opts) useCriteriaStore.getState().setAllOptions(opts)
        })
        .catch((err) => {
          // Non-fatal: dropdowns fall back to the hard-coded baseline. Surface
          // it rather than swallowing silently so failures are diagnosable.
          console.warn('KivaLens: failed to load facet options from /api/options', err)
        })
    } else {
      kl = getKivaLoans()
    }

    // Subscribe to notification events — must happen on every mount
    const unsubscribe = kl.onNotify((msg) => {
      const store = useLoanStore.getState()

      // Download progress
      if (msg.loan_load_progress) {
        store.setDownloadProgress(msg.loan_load_progress)
      }

      // Loans finished loading
      if (msg.loans_loaded) showLoadedCatalog(kl)

      // All descriptions loaded (secondary pass)
      if (msg.all_descriptions_loaded) {
        store.setLoans(kl.loansFromKiva)
        store.filterLoans()
      }

      // Background resync updates
      if (msg.backgroundResync) {
        const state = (msg.backgroundResync as { state?: string }).state
        store.setBackgroundResyncState(state ?? null)
      if (state === 'done') {
        // Evict now-funded/expired loans so the in-memory dataset stays bounded to
        // the live fundraising set (+ basket loans) instead of growing every
        // resync — the slow client memory leak behind the multi-GB tab.
        kl.pruneNonFundraising([...store.basket.map((b) => b.loan_id), ...(store.selectedId ? [store.selectedId] : [])])
        store.setLoans(kl.loansFromKiva)
        store.filterLoans()
        // Clear the resync banner after a moment
        setTimeout(() => store.setBackgroundResyncState(null), 3000)
      }
      }

      // New loans discovered by the background resync
      if (msg.new_loans) {
        store.setLoans(kl.loansFromKiva)
        store.filterLoans()
      }

      // Background resync changed existing loans (funded amounts, etc.).
      // funded_amount is mutated in place, so the filter result's id-set is
      // unchanged — force a fresh filteredLoans array so the funding bars
      // actually re-render (otherwise the no-op guard in filterLoans swallows it).
      if (msg.background_updated) {
        store.setLoans(kl.loansFromKiva)
        store.filterLoans(undefined, true)
      }

      // Loan no longer fundraising: drop it from the list AND prune it from
      // the basket (the original app's advertised "Basket Pruning")
      if (msg.loan_not_fundraising) {
        const gone = msg.loan_not_fundraising as { id: number }
        // T1.5: don't silently drop a basket loan — tell the user why.
        if (store.inBasket(gone.id)) {
          store.setBasketNotice('A loan in your basket is no longer accepting contributions and was removed.')
        }
        store.removeFromBasket(gone.id)
        store.setLoans(kl.loansFromKiva)
        store.filterLoans()
      }

      // Running totals
      if (msg.running_totals_change) {
        store.setRunningTotals(msg.running_totals_change as any)
      }

      // Secondary load status
      if (msg.secondary_load) {
        store.setSecondaryStatus(msg.secondary_load as string)
      }
      if (msg.secondary_load_label) {
        store.setSecondaryStatus(msg.secondary_load_label as string)
      }

      if (msg.filter_dependency_event) {
        store.setFilterDependencyLoading(
          msg.filter_dependency_event.key,
          msg.filter_dependency_event.state === 'started',
        )
      }

      // The catalog failed to load: pages waiting on it stop saying it is coming.
      if (msg.failed) useLoanStore.setState({ catalogFailed: kl.catalogFailed })

      // Another lender, or none: what is known of that lender's portfolio is theirs.
      if (msg.lender_loans_event) publishBalancerState(kl)

      // Portfolio-exclusion (T1.4): track the load so the UI can reveal that
      // exclusion is pending instead of silently showing already-funded loans.
      if (msg.lender_loans_event === 'started') {
        store.setLenderLoansLoading(true)
        // The list follows the new lender's portfolio at once, as its status line does,
        // not the previous lender's until this lender's own loans are read.
        store.filterLoans()
      }
      if (msg.lender_loans_event === 'done') {
        store.setLenderLoansLoading(false)
        useCriteriaStore.getState().updateBalancers()
        store.filterLoans()
      }

      if (msg.balancer_data_event) applyBalancerData(kl, msg.balancer_data_event)
    })

    // Portfolio reads the catalog took over at startup started, or failed, before this listened.
    publishBalancerState(kl)

    // If the singleton already has data (strict-mode re-mount race), sync now
    if (kl.isReady()) showLoadedCatalog(kl)

    return () => {
      unsubscribe()
      // Don't kill the singleton — it must survive strict-mode remounts
    }
  }, [])
}
