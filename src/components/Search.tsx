import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMatchView, useResultSubset, useSavedMatches, visibleLoans } from '../lib/savedMatches'
import { useCriteriaInUrl } from '../lib/useCriteriaInUrl'
import { useRevealOnOpen } from '../lib/useRevealOnOpen'
import { useLoanSwipe } from '../lib/useLoanSwipe'
import { Container, Col, Row, Alert, Button } from '../ui'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { PAYS_BACK_FAST } from '../stores/criteriaStore'
import { resultCapsText } from '../lib/describeCriteria'
import { Criteria } from './Criteria'
import { LayoutContext, RequestedCriterion, useSearchLayout } from '../lib/criteriaLayout'
import { LoanComparison } from './LoanComparison'
import LoanResults from './LoanResults'
import Loan from './Loan'
import LoadingLoansPanel from './LoadingLoansPanel'
import FilteringProgress from './FilteringProgress'
import ResultsHeader from './ResultsHeader'
import BulkAddModal from './BulkAddModal'
import { NoResultsHelp } from './NoResultsHelp'
import { parseSearchPreset, parseSearchPresetTab } from '../lib/searchPreset'
import { useI18n } from '../i18n'
import { shouldRunSearch } from '../lib/freshCriteria'
import { pluralCategory } from '../lib/pluralCategory'
import { useShowCriteria } from '../lib/criteriaVisibility'
import BalancingNote from './BalancingNote'
import LenderIdNotice, { ExcludeNeedsLenderIdLine } from './LenderIdNotice'
import SearchHome, { PersonalSearches, ReadyMadeSearches } from './SearchHome'

// The columns stack in portrait. A short landscape phone needs the full
// width too, even though it crosses the three-column breakpoint.
const phoneLayout = globalThis.matchMedia?.('(width < 768px), (width < 992px) and (height <= 500px)')
function watchPhoneLayout(change: () => void) {
  phoneLayout?.addEventListener('change', change)
  return () => phoneLayout?.removeEventListener('change', change)
}

// The Search cards and the loan have separate scroll areas. Keep the cards
// mounted under the loan, out of the tab order until the lender returns.
function LoanDrawer({ loanId, phone, children }: { loanId: number | null; phone: boolean; children: ReactNode }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const { search } = useLocation()
  const home = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const previousPartner = useRef<number | null>(null)
  const [shown, setShown] = useState(loanId)
  if (loanId && loanId !== shown) setShown(loanId)

  function closeLoan() {
    // A rotation or a direct link can leave the Search cards off screen.
    if (phone) home.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
    // A shared loan link need not have a Search entry behind it.
    navigate({ pathname: '/search', search }, { replace: true })
  }

  const swipe = useLoanSwipe(phone ? loanId : null, closeLoan)

  useLayoutEffect(() => {
    const el = panel.current
    if (!el) return
    if (loanId) {
      opener.current = document.activeElement?.closest<HTMLElement>('.loan_list_item') ?? null
      // The Partner tab can show the same content across several borrowers.
      // Other tabs and a new partner still start at the top.
      const partner = useLoanStore.getState().getLoan(loanId)?.partner_id ?? null
      if (!partner || partner !== previousPartner.current || !el.querySelector('.PartnerDetail')) el.scrollTop = 0
      previousPartner.current = partner
      el.focus({ preventScroll: true })
      return
    }
    previousPartner.current = null

    // The list may have changed or scrolled off screen above the cards on a phone.
    const link = opener.current
    const rect = link?.getBoundingClientRect()
    const linkVisible = rect && rect.bottom > 0 && rect.top < window.innerHeight
    const target = linkVisible && !phoneLayout?.matches ? link : home.current
    target?.focus({ preventScroll: true })

    // The route changes immediately. Retain the inert loan only for the slide
    // out, unless a new loan opens first. Reduced motion has nothing to await.
    let current = true
    Promise.allSettled(el.getAnimations().map(a => a.finished)).then(() => {
      if (current) setShown(null)
    })
    return () => { current = false }
  }, [loanId])

  return (
    <>
      <div ref={home} className="kl-search-home" tabIndex={-1} inert={!!loanId}>{children}</div>
      {shown ? (
        <section ref={panel} className={phone ? 'kl-loan-drawer kl-loan-phone' : 'kl-loan-drawer'} aria-label={t('loan')} tabIndex={-1} inert={!loanId}
          {...swipe}
          onKeyDown={event => {
            if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return
            event.preventDefault()
            closeLoan()
          }}>
          <Loan loanId={shown} onClose={closeLoan} />
        </section>
      ) : null}
    </>
  )
}

// ---------------------------------------------------------------------------
// Search page — criteria panel + loan list + detail area
// ---------------------------------------------------------------------------

export function Search() {
  const { t, number, locale } = useI18n()
  const allMatches = useLoanStore((s) => s.filteredLoans)
  const criteria = useCriteriaStore((s) => s.lastKnown)
  const showAll = useUtilsStore(s => s.showAllLoans)
  const setShowAllLoans = useUtilsStore(s => s.setShowAllLoans)
  const resultsRef = useRef<HTMLDivElement>(null)
  const compare = useUtilsStore(s => s.compareLoans)
  const hasQuery = shouldRunSearch(criteria, showAll)
  const subset = useResultSubset(criteria)
  const matches = useSavedMatches(PAYS_BACK_FAST)
  const focusResults = () => resultsRef.current?.focus({ preventScroll: true })
  const filteredLoans = useMemo(() => visibleLoans(allMatches, subset), [allMatches, subset])
  const downloading = useLoanStore((s) => s.downloading)
  const secondaryStatus = useLoanStore((s) => s.secondaryStatus)
  const backgroundResyncState = useLoanStore((s) => s.backgroundResyncState)
  const loanCount = filteredLoans.length
  const totalFundraising = useLoanStore((s) => s.loanCount)
  const countGaps = useLoanStore((s) => s.countGaps)
  // The caps named as the search summary names them; null once the search has none,
  // so a count from the paint before a cap was removed is not said without its cause.
  const capsText = useMemo(() => resultCapsText(criteria, t), [criteria, t])
  // Loans left out by the MFI/Direct choice or by the already-lent filter, each
  // counted within every other criterion, and matching loans the result caps leave
  // out; only the ones that are not zero.
  const gapNotes = [
    countGaps.directNotShown > 0 && t(pluralCategory(locale, countGaps.directNotShown) === 'one' ? 'direct_loans_not_shown_one' : 'direct_loans_not_shown', { count: number(countGaps.directNotShown) }),
    countGaps.mfiNotShown > 0 && t(pluralCategory(locale, countGaps.mfiNotShown) === 'one' ? 'mfi_loans_not_shown_one' : 'mfi_loans_not_shown', { count: number(countGaps.mfiNotShown) }),
    countGaps.alreadyLentHidden > 0 && t(pluralCategory(locale, countGaps.alreadyLentHidden) === 'one' ? 'already_lent_hidden_one' : 'already_lent_hidden', { count: number(countGaps.alreadyLentHidden) }),
    countGaps.heldByCaps > 0 && capsText && t(pluralCategory(locale, countGaps.heldByCaps) === 'one' ? 'held_by_caps_one' : 'held_by_caps', { count: number(countGaps.heldByCaps), caps: capsText }),
  ].filter(Boolean) as string[]
  // A loan opened from the list opens below it on a phone; see useRevealOnOpen.
  const detailRef = useRevealOnOpen<HTMLDivElement>()
  const setSelectedId = useLoanStore((s) => s.setSelectedId)
  const { id: routeLoanId } = useParams<{ id: string }>()
  const selectedId = routeLoanId ? parseInt(routeLoanId, 10) : null
  const phone = useSyncExternalStore(watchPhoneLayout, () => phoneLayout?.matches ?? false)
  const phoneLoan = phone && !!selectedId
  const [searchParams, setSearchParams] = useSearchParams()
  const presetHandled = useRef(false)

  // KivaLens Lite help can hand off a bounded, non-personal starting search.
  // Consume it exactly once, then remove it from the route so returning to Search
  // does not unexpectedly overwrite criteria the lender changed afterward.
  useEffect(() => {
    if (presetHandled.current) return
    const rawPreset = searchParams.get('preset')
    const rawTab = searchParams.get('tab')
    if (rawPreset === null && rawTab === null) return

    presetHandled.current = true
    const preset = parseSearchPreset(rawPreset)
    const tab = parseSearchPresetTab(rawTab)
    if (preset) useCriteriaStore.getState().setCriteria(preset)
    if (tab) useUtilsStore.getState().setAiCriteriaTab(tab)

    const remaining = new URLSearchParams(searchParams)
    remaining.delete('preset')
    remaining.delete('tab')
    setSearchParams(remaining, { replace: true })
  }, [searchParams, setSearchParams])

  // The address carries the search itself: an address that names criteria is the
  // search, and from then on the bar follows what is on screen. It waits for the
  // one-shot preset above, which replaces criteria wholesale.
  // Waits for the one-shot preset above, which replaces criteria wholesale and
  // then takes itself out of the address, so this turns on by that same render.
  useCriteriaInUrl(!searchParams.has('preset') && !searchParams.has('tab'))

  // The route owns the drawer. Keep the results highlight and Ask in sync.
  useEffect(() => {
    setSelectedId(selectedId)
  }, [selectedId, setSelectedId])

  const guideRss = useUtilsStore(s => s.aiCriteriaTab?.guideRss)
  const guideField = useUtilsStore(s => s.aiCallout?.target.startsWith('crit-'))
  const [showCriteria, toggleShowCriteria] = useShowCriteria(guideRss || guideField)
  const layout = useSearchLayout(showCriteria ? undefined : toggleShowCriteria)
  const [hasHadLoans, setHasHadLoans] = useState(false)
  const [showBulkAdd, setShowBulkAdd] = useState(false)

  // "N loans" toast on every filter run, like the old react-notification bar
  const [notification, setNotification] = useState('')
  // A short visit to a loan must not bring the old count back over the cards.
  if (phoneLoan && notification) setNotification('')
  const firstFilterRun = useRef(true)
  useEffect(() => {
    if (!hasQuery) return
    if (firstFilterRun.current) {
      firstFilterRun.current = false
      if (filteredLoans.length === 0) return
    }
    setNotification(t(pluralCategory(locale, filteredLoans.length) === 'one' ? 'home_loans_one' : 'home_loans', { count: number(filteredLoans.length) }))
    const timer = setTimeout(() => setNotification(''), 5000)
    return () => clearTimeout(timer)
  }, [filteredLoans, t, locale, number, hasQuery])

  // Track whether we ever had results
  if (loanCount > 0 && !hasHadLoans) {
    setHasHadLoans(true)
  }

  const [requestedField, setRequestedField] = useState<string>()
  function editCriterion(id: string) {
    if (!showCriteria) toggleShowCriteria()
    const [group, key] = id.split('.')
    const field = key === 'include' || key === 'exclude' ? 'exclude_portfolio_loans' : key
    setRequestedField(field)
    useUtilsStore.getState().setAiCriteriaTab(group === 'loan' ? 'borrower' : group)
    requestAnimationFrame(() => {
      setRequestedField(undefined)
      const panel = document.querySelector('.kl-search-criteria-col .tab-pane.active')
      const row = panel?.querySelector<HTMLElement>('[data-aikl="crit-' + field + '"]')
      if (!row) return
      const disabled = row.closest<HTMLElement>('[inert]')?.parentElement
      const target = disabled ?? row.querySelector<HTMLElement>('input:not([type="hidden"]):not(:disabled), [role="slider"], select')
        ?? row.querySelector<HTMLElement>('button:not(:disabled)')
      target?.focus({ preventScroll: true })
      row.scrollIntoView?.({ block: 'center' })
    })
  }

  const openBulkAdd = useCallback(() => setShowBulkAdd(true), [])

  // Column widths matching the old app's 4-3-5 grid
  const listCol = 3
  const detailCol = showCriteria ? 5 : 9

  return <LayoutContext.Provider value={layout}>
    <Container fluid className="px-2">
      {showBulkAdd ? <BulkAddModal candidates={filteredLoans} onHide={() => setShowBulkAdd(false)} /> : null}
      {hasQuery && notification ? (
        <div className="notification-bar">
          <span className="notification-bar-message">{notification}</span>
        </div>
      ) : null}
      {/* On a phone the criteria stack above the results, so the notice comes first there. */}
      <LenderIdNotice className="d-md-none" />
      <Row>
        {/* The full-screen editor uses these field definitions even when the
            column is hidden. Only a confirmed layout change reveals it. */}
        {(showCriteria || layout.editing) && (
          <Col md={4} hidden={!showCriteria} className="kl-search-criteria-col" inert={phoneLoan}
            data-guide-field={guideField || undefined}>
            <RequestedCriterion.Provider value={requestedField}><Criteria /></RequestedCriterion.Provider>
          </Col>
        )}

        {/* Loan list */}
        <Col md={listCol} data-aikl="results" className="results-col"
          ref={resultsRef} inert={phoneLoan} role="region" aria-label={t('loans')} tabIndex={-1}>
          {hasQuery && <FilteringProgress />}
          <ResultsHeader showCriteria={showCriteria} onToggleCriteria={toggleShowCriteria} onBulkAdd={hasQuery ? openBulkAdd : undefined} />
          {compare && hasQuery && <LoanComparison results={filteredLoans} />}
          <LenderIdNotice className="d-none d-md-block" />

          {!hasQuery ? (
            <div className="kl-search-idle">
              <PersonalSearches matches={matches} onOpen={focusResults} />
              <ReadyMadeSearches matches={matches} onOpen={focusResults} center />
              <div className="kl-search-start">
                <Button variant="primary" className="btn-wrap" aria-describedby="kl-show-all-note"
                  onClick={() => {
                    setShowAllLoans(true)
                    focusResults()
                  }}>
                  {t('search_show_all_action')}
                </Button>
                <small id="kl-show-all-note">{t('search_show_all_note')}</small>
              </div>
            </div>
          ) : <>
            {secondaryStatus ? (
              <Alert variant="warning" className="not-rounded" style={{ marginBottom: 0 }}>
                {t('more_loans_still_loading_carry')} {secondaryStatus}
              </Alert>
            ) : null}

            {backgroundResyncState === 'started' ? (
              <Alert variant="info" className="not-rounded" style={{ marginBottom: 0 }}>
                {t('continue_using_site_while_loans')}
              </Alert>
            ) : null}

            {subset && <div className="kl-subset" role="status">
              <strong>{t(subset.group)} <span className="badge">{number(loanCount)}</span></strong>
              <button type="button" className="kl-link-button" onClick={() => useMatchView.setState({ subset: null })}>{t('show_all')}</button>
            </div>}
            {loanCount > 0 ? (
              <div className="loan-count-bar">
                {t('showing_shown_total_fundraising_loans', {
                  shown: number(loanCount),
                  total: number(totalFundraising),
                })}
                {gapNotes.length > 0 && <div className="kl-count-gaps">{gapNotes.join(' · ')}</div>}
                <BalancingNote />
                <ExcludeNeedsLenderIdLine />
              </div>
            ) : null}

            {!subset && (hasHadLoans || totalFundraising > 0) && loanCount === 0 && !downloading ? <NoResultsHelp /> : null}

            <LoadingLoansPanel />
            {/* No fixed height: the list flex-fills the column, which is capped to
                the viewport like its neighbours (see .results-col). */}
            <LoanResults key={subset?.group ?? 'all'} loans={filteredLoans} compare={compare} />
          </>}
        </Col>

        <Col ref={detailRef} md={detailCol} className="kl-search-detail">
          <LoanDrawer loanId={selectedId} phone={phone}>
            <SearchHome matches={matches} onEdit={editCriterion} savedInCenter={!hasQuery} />
          </LoanDrawer>
        </Col>
      </Row>
    </Container>
  </LayoutContext.Provider>
}

export default Search
