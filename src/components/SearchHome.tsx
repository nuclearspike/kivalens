import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Button } from '../ui'
import { useI18n } from '../i18n'
import { shouldRunSearch } from '../lib/freshCriteria'
import { getKivaLoans } from '../api/kiva'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { DEFAULT_SAVED_SEARCH_NAMES, PAYS_BACK_FAST, asLoaded, balancesWhenLoaded, inSavedSearchMode, isSearchInForce } from '../stores/criteriaStore'
import { NeedsLenderIdTag } from './LenderIdNotice'
import { SearchInForceTag } from './SearchInForce'
import { useShallow } from 'zustand/react/shallow'
import { useCriteriaHistory } from '../stores/criteriaHistoryStore'
import { pastFilterMatches } from '../lib/criteriaHistory'
import { kivaDescribeDeps } from '../lib/kivaDescribeDeps'
import type { Criteria, KivaLoan } from '../types'
import { clearLinkArrival, sameSearch, useLinkArrival } from '../lib/arrival'
import { postedAt, showMatches, type SavedSearchResults, useMatchView } from '../lib/savedMatches'
import { currentVisit } from '../lib/visits'
import { greeting, searchStages, type StageId } from '../lib/searchStages'
import { criteriaDetails, describeCriteria, partnerLinesNotApplied, removalTitle, type DescribeDeps } from '../lib/describeCriteria'
import { FilterTextSize, LayoutChoices } from './CriteriaLayout'
import { SearchActions } from './SearchActions'
import { removalSuggestions, suggestionLine, type RemovalSuggestion } from '../lib/removalSuggestions'
import { buildBasketMix, concentrationWarnings, sanitizeLimits } from '../lib/basketMix'
import { lsj } from '../lib/localStorage'
import { pluralCategory } from '../lib/pluralCategory'
import { noteEvent } from '../lib/rum/usageEvents'
import { showPrompt } from '../lib/dialog'
import { showLenderIDModal } from '../lib/showLenderIdModal'
import { WELCOME_PROMPT } from '../lib/askKivaLensWelcome'
import { BasketSpreadLine } from './BasketMix'
import KivaImage from './KivaImage'

/**
 * The Search page's right-hand panel when no loan is open: it meets the lender
 * where they are rather than welcoming everyone as a newcomer (Paul, 2026-09-27).
 * Which cards show, and in what order, is src/lib/searchStages.ts; this draws them.
 *
 * The first card is always the search on screen, said in full: everything it changes
 * from Reset in the Saved tab's words (describeCriteria), how many loans it finds, and
 * which saved search it is. Paul, 2026-12-09: "without going through every tab,
 * there's no summary anywhere of what the criteria is." It follows every change.
 *
 * Everything that decides a card is already in the browser when the page opens,
 * except saved-search lists. Keep pending counts distinct from confirmed zeroes,
 * so a portfolio search remains available while its data arrives.
 */

/** Built-in searches that need no lender ID: a newcomer's starting points. */
const STARTING_POINTS = ['expiring_soon', PAYS_BACK_FAST.name, 'only_one_more_lender_needed', 'popular', 'large_groups_evenly_men_women', 'young_parent']
/** Built-in searches read from the lender's own portfolio. */
const PORTFOLIO_POINTS = ['countries_i_dont_have', 'balance_partner_risk']
/** Saved searches listed before "All saved searches". */
const SAVED_SHOWN = 6
// Out of sight, out of the tab order and the accessibility tree, and still taking its room.
const KEEP_ROOM = { visibility: 'hidden' } as const
const DAY_MS = 86_400_000

type CountedSuggestion = RemovalSuggestion & { count: number }

interface HomeCounts {
  newTotal: number
  newMatch: number
  /** For a handful of results: the filters whose removal would find more. */
  widen: CountedSuggestion[]
}

function idle(fn: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const h = requestIdleCallback(fn, { timeout: 1500 })
    return () => cancelIdleCallback(h)
  }
  const h = setTimeout(fn, 50)
  return () => clearTimeout(h)
}

function Card({ title, tone, children }: { title: ReactNode; tone?: 'attention' | 'personal'; children: ReactNode }) {
  const id = useId()
  return (
    <section className={`kl-home-card${tone ? ` kl-home-card-${tone}` : ''}`} aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  )
}

function SearchRows({ names, matches, stage, extra, onOpen }: {
  names: string[]
  matches: SavedSearchResults
  stage: StageId
  extra?: (name: string) => ReactNode
  onOpen?: () => void
}) {
  const { t, number, locale } = useI18n()
  const savedSearches = useCriteriaStore(s => s.savedSearches)
  const lastKnown = useCriteriaStore(s => s.lastKnown)
  const subset = useMatchView(s => s.subset)
  // Open and the current-search mark share a cell so counts stay aligned.
  return <ul className="kl-home-list" data-stage={stage}>{names.map(name => {
    const count = matches.totals.get(name)
    const countText = count === null ? t('no_filters_set') : count === undefined
      ? t('home_loans', { count: '…' })
      : t(pluralCategory(locale, count) === 'one' ? 'home_loans_one' : 'home_loans', { count: number(count) })
    const inForce = !subset && isSearchInForce(savedSearches[name], lastKnown)
    return (
      <li key={name} className="kl-home-row" aria-current={inForce ? 'true' : undefined}>
        <span className="kl-home-row-name" title={t(name)}>
          {t(name)}
          {extra?.(name)}
        </span>
        <span className="kl-home-row-count">{countText}</span>
        <span className="kl-home-row-action">
          <span style={inForce ? KEEP_ROOM : undefined}>
            <Button
              size="sm"
              variant={stage === 'saved' ? 'outline-success' : 'outline-secondary'}
              onClick={() => {
                if (stage !== 'first_visit' || currentVisit().previousEnd === null) noteEvent(`home:${stage}`)
                showMatches(name)
                onOpen?.()
              }}
              aria-label={t('home_open_name', { name: t(name) })}
            >
              {t('home_open')}
            </Button>
          </span>
          <span style={inForce ? undefined : KEEP_ROOM}>
            <SearchInForceTag className="kl-home-row-in-force" />
          </span>
        </span>
      </li>
    )
  })}</ul>
}

// Rank each group separately. Deliberate opens come first. For searches
// without counts, use earlier visits so edits do not reorder the list.
function useSearchOrder(names: string[]) {
  const uses = useCriteriaStore(s => s.searchUses)
  const saved = useCriteriaStore(s => s.savedSearches)
  const start = useMemo(() => currentVisit().start, [])
  const prior = useCriteriaHistory(useShallow(s => s.history.entries.filter(entry => entry.at < start)))
  return useMemo(() => {
    const remaining = new Set(names)
    const ranked = uses.map(use => use.name).filter(name => remaining.delete(name))
    if (!prior.length) return [...ranked, ...remaining]
    const score = pastFilterMatches(prior)
    const rest = [...remaining].map(name => ({
      name, count: saved[name] ? score(asLoaded(saved[name])) : 0,
    }))
    return [...ranked, ...rest.sort((a, b) => b.count - a.count).map(row => row.name)]
  }, [names, uses, prior, saved])
}

function usePersonalNames() {
  const saved = useCriteriaStore(s => s.savedSearches)
  return useMemo(() => Object.keys(saved).filter(name => !DEFAULT_SAVED_SEARCH_NAMES.has(name)), [saved])
}

export function PersonalSearches({ matches, onOpen }: { matches: SavedSearchResults; onOpen?: () => void }) {
  const { t, number, locale } = useI18n()
  const lenderId = useUtilsStore(s => s.lenderId)
  const savedSearches = useCriteriaStore(s => s.savedSearches)
  const names = useSearchOrder(usePersonalNames())
  const visible = names.filter(name => matches.totals.get(name) !== 0).slice(0, SAVED_SHOWN)
  if (!visible.length) return null

  const newTag = (name: string) => {
    const groups = matches.counts?.get(name)
    if (!groups?.new_posts) return null
    const k = groups.new_posts.length
    const qualified = groups.newly_qualified
    return <>
      {k > 0 && <button type="button" className="kl-link-button kl-home-new" title={t('new_posts_hint')}
        aria-label={t('new_posts') + ' ' + number(k)} onClick={() => { showMatches(name, 'new_posts', groups.new_posts!); onOpen?.() }}>
        {' '}{t(pluralCategory(locale, k) === 'one' ? 'home_new_in_search_one' : 'home_new_in_search', { count: number(k) })}
      </button>}
      {!!qualified?.length && <button type="button" className="kl-link-button" title={t('newly_qualified_hint')}
        onClick={() => { showMatches(name, 'newly_qualified', qualified); onOpen?.() }}>
        {t('newly_qualified')} <b>{number(qualified.length)}</b>
      </button>}
    </>
  }

  return (
    <Card title={t('home_saved_title')} tone="personal">
      <SearchRows names={visible} matches={matches} stage="saved" onOpen={onOpen} extra={name => <>
        {newTag(name)}
        {!lenderId && balancesWhenLoaded(savedSearches[name]) ? <NeedsLenderIdTag /> : null}
      </>} />
      <p className="kl-home-note">
        <Link to="/saved" onClick={() => noteEvent('home:saved')}>{t('home_saved_all', { count: number(names.length) })}</Link>
      </p>
    </Card>
  )
}

export function ReadyMadeSearches({ matches, onOpen, center = false }: {
  matches: SavedSearchResults
  onOpen?: () => void
  center?: boolean
}) {
  const { t } = useI18n()
  const saved = useCriteriaStore(s => s.savedSearches)
  const points = useSearchOrder(STARTING_POINTS).filter(name =>
    (center && name === PAYS_BACK_FAST.name) || (saved[name] && matches.totals.get(name) !== 0))
  if (!points.length) return null
  const empty = points.every(name => matches.totals.get(name) === 0)
  return (
    <Card title={t('home_start_title')}>
      <p className="kl-home-note">{t(empty ? 'search_start_hint' : 'home_start_body')}</p>
      <SearchRows names={points} matches={matches} stage="first_visit" onOpen={onOpen} />
    </Card>
  )
}

export default function SearchHome({ matches, onEdit, savedInCenter }: {
  matches: SavedSearchResults
  onEdit?: (id: string) => void
  savedInCenter?: boolean
}) {
  const i18n = useI18n()
  const { t, tx, number, currency, relativeTime, locale, data } = i18n
  const navigate = useNavigate()
  const basket = useLoanStore((s) => s.basket)
  const pendingCheckout = useLoanStore((s) => s.pendingCheckout)
  const allLoans = useLoanStore((s) => s.loans)
  const downloading = useLoanStore((s) => s.downloading)
  const filteredLoans = useLoanStore((s) => s.filteredLoans)
  const balancerDataVersion = useLoanStore((s) => s.balancerDataVersion)
  const lastKnown = useCriteriaStore((s) => s.lastKnown)
  const savedSearches = useCriteriaStore((s) => s.savedSearches)
  const lastSwitch = useCriteriaStore((s) => s.lastSwitch)
  const lenderId = useUtilsStore((s) => s.lenderId)
  const lenderObj = useUtilsStore((s) => s.lenderObj)
  const aiServerEnabled = useUtilsStore((s) => s.aiServerEnabled)
  const aiWidgetDisabled = useUtilsStore((s) => s.aiWidgetDisabled)
  const history = useCriteriaHistory((s) => s.history)
  const link = useLinkArrival()
  const visit = useMemo(() => currentVisit(), [])
  const [now] = useState(() => Date.now())

  const loansReady = !downloading && allLoans.length > 0
  const deps: DescribeDeps = useMemo(() => kivaDescribeDeps(t, data, number), [t, data, number])
  const describe = (c: Criteria) => describeCriteria(c, deps)
  const showAll = useUtilsStore(s => s.showAllLoans)
  const hasQuery = shouldRunSearch(lastKnown, showAll)
  const lines = describe(lastKnown)
  const ownSaved = usePersonalNames()
  const top = history.entries[0]
  const fromEarlierVisit = !!top && top.at < visit.start && sameSearch(top.criteria, lastKnown)
  const onLinkedSearch = !!link && sameSearch(lastKnown, link.arrived)

  const stages = searchStages({
    now,
    onLinkedSearch,
    pendingCheckout,
    basketCount: basket.length,
    loansReady,
    resultCount: hasQuery ? filteredLoans.length : 0,
    searchIsDefault: lines.length === 0,
    searchUnchangedThisVisit: fromEarlierVisit,
    searchFromEarlierVisit: fromEarlierVisit,
    previousVisitEnd: visit.previousEnd,
    ownSavedSearchCount: ownSaved.length,
    historyBeforeVisit: history.entries.some((e) => e.at < visit.start),
    lenderId,
  })
  const has = (s: StageId) => stages.includes(s)
  const stagesKey = stages.join(',')

  // Counted after paint, when the page is idle, and again when what they count changes.
  const catalogVersion = useLoanStore(s => s.catalogVersion)
  const search = useMemo(() => ({ lastKnown, lenderId, filteredLoans, catalogVersion, balancerDataVersion, showAll }),
    [lastKnown, lenderId, filteredLoans, catalogVersion, balancerDataVersion, showAll])
  const [counts, setCounts] = useState<(HomeCounts & { search: typeof search }) | null>(null)
  useEffect(() => {
    if (!loansReady) return
    return idle(() => {
      try {
        countNow()
      } catch (e) {
        // Placeholders never hang on "Counting…": the numbers are left out, and the
        // error still reaches the collector as an uncaught one (src/lib/rum/errors.ts).
        setCounts({ search, newTotal: 0, newMatch: 0, widen: [] })
        setTimeout(() => {
          throw e
        })
      }
    })
    function countNow() {
      const kl = getKivaLoans()
      if (!kl?.isReady()) return
      const prev = visit.previousEnd
      let newTotal = 0
      let newMatch = 0
      if (prev !== null && has('new_since')) {
        newTotal = allLoans.filter((l) => postedAt(l as KivaLoan) > prev).length
        newMatch = filteredLoans.filter((l) => postedAt(l as KivaLoan) > prev).length
      }
      const widen = has('few_results')
        ? removalSuggestions(lastKnown, lenderId, kl, showAll)
          .filter((s): s is CountedSuggestion => s.count !== undefined && s.count > filteredLoans.length)
          .slice(0, 3)
        : []
      setCounts({ search, newTotal, newMatch, widen })
    }
    // `has` reads `stages`, which stagesKey stands for.
  }, [loansReady, allLoans, search, savedSearches, visit.previousEnd, stagesKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const one = (v: number) => pluralCategory(locale, v) === 'one'
  const loansText = (count: number) => t(one(count) ? 'home_loans_one' : 'home_loans', { count: number(count) })
  const act = (stage: StageId) => noteEvent(`home:${stage}`)

  // --- the basket, read without changing it (the basket page tidies it) ---
  const kl = getKivaLoans()
  const entries = useMemo(() => useLoanStore.getState().getBasket(), [basket, allLoans]) // eslint-disable-line react-hooks/exhaustive-deps
  const basketTotal = basket.reduce((sum, b) => sum + (b.amount || 0), 0)
  const fundraising = (l: KivaLoan | undefined) => !!l && l.status === 'fundraising'
  const finished = entries.filter((e) => !fundraising(e.loan)).length
  const missing = loansReady && kl ? basket.filter((b) => !kl.getById(b.loan_id)).length : 0
  const expiring = entries.filter((e) => {
    const d = e.loan && (e.loan as { kl_planned_expiration_date?: Date }).kl_planned_expiration_date
    return fundraising(e.loan) && d instanceof Date && d.getTime() - now < DAY_MS
  }).length
  const overAsk = entries.filter((e) => fundraising(e.loan) && typeof e.loan?.kl_still_needed === 'number' && e.amount > e.loan.kl_still_needed).length
  const mix = useMemo(() => buildBasketMix(entries, (id) => kl?.getPartner(id)), [entries]) // eslint-disable-line react-hooks/exhaustive-deps
  const warnings = useMemo(() => concentrationWarnings(mix, null, sanitizeLimits(lsj.get('Options'))), [mix])

  const greet = greeting(stages)
  const heading =
    greet === 'back_from_kiva'
      ? t('home_back_from_kiva')
      : greet === 'welcome'
        ? t('welcome_kivalens')
        : lenderObj?.name
          ? t('home_welcome_back_name', { name: lenderObj.name })
          : t('home_welcome_back')

  // --- the search on screen, said in full: first, whatever else the panel shows ---
  // Which saved search it is, if any: the one it was opened from (lastSwitch, which the
  // Saved Searches button names too), else any the lender's or KivaLens's that it equals.
  const savedInForce = useMemo(() => {
    if (lastSwitch && isSearchInForce(savedSearches[lastSwitch], lastKnown)) return lastSwitch
    const names = Object.keys(savedSearches ?? {})
    const own = names.filter((n) => !DEFAULT_SAVED_SEARCH_NAMES.has(n))
    return [...own, ...names.filter((n) => DEFAULT_SAVED_SEARCH_NAMES.has(n))].find((n) => isSearchInForce(savedSearches[n], lastKnown)) ?? null
  }, [savedSearches, lastKnown, lastSwitch])
  // Opened from a saved search and changed since: Reset, History and a link each clear lastSwitch.
  const startedFrom = !savedInForce && lastSwitch && savedSearches[lastSwitch] ? lastSwitch : null
  const notApplied = partnerLinesNotApplied(lastKnown, deps)
  const findsText = !hasQuery ? t('no_filters_set') : loansReady
    ? t(one(filteredLoans.length) ? 'home_search_finds_one' : 'home_search_finds', { count: number(filteredLoans.length) })
    : t('home_search_finds', { count: '…' })

  let quickStart: ReactNode = null
  const cards: ReactNode[] = [
    <Card key="search" title={t('home_search_title')}>
      <p>
        <strong>{findsText}</strong>
      </p>
      {savedInForce ? (
        <p>{t('home_search_saved', { name: t(savedInForce) })}</p>
      ) : startedFrom ? (
        <p>{t('home_search_from_saved', { name: t(startedFrom) })}</p>
      ) : null}
      <SearchActions lines={lines} kept={notApplied} deps={deps} edit={onEdit} />
    </Card>,
    !savedInCenter && has('saved') && <PersonalSearches key="saved" matches={matches} />,
    <Card key="layout" title={t('layout_panel_title')}>
      <FilterTextSize />
      <LayoutChoices />
    </Card>,
  ]
  for (const stage of stages) {
    if (stage === 'link' && link) {
      // The search the link replaced comes back as it runs, like any other picked from a list.
      const previous = inSavedSearchMode(link.previous)
      const previousLines = describe(previous)
      cards.push(
        <Card key={stage} title={t('home_link_title')}>
          <p>{t('home_link_body')}</p>
          <div className="kl-home-actions">
            <LinkSaveButton onSaved={() => act('link')} />
            {previousLines.length > 0 ? (
              <Button
                size="sm"
                variant="outline-secondary"
                title={criteriaDetails(previousLines, t)}
                onClick={() => {
                  act('link')
                  useCriteriaStore.getState().setCriteria(previous)
                  clearLinkArrival()
                }}
              >
                {t('home_link_back')}
              </Button>
            ) : null}
          </div>
        </Card>,
      )
    } else if (stage === 'back_from_kiva' && pendingCheckout) {
      const sent = pendingCheckout.ids.length
      const amount = basket.filter((b) => pendingCheckout.ids.includes(b.loan_id)).reduce((s, b) => s + (b.amount || 0), 0)
      cards.push(
        <Card key={stage} title={t('home_checkout_title')} tone="attention">
          <p>
            {t(one(sent) ? 'home_checkout_body_one' : 'home_checkout_body', { count: number(sent), amount: currency(amount), when: relativeTime(pendingCheckout.at, now) })}
          </p>
          <p className="kl-home-note">{t(lenderId && pendingCheckout.account === lenderId ? 'home_checkout_verify_lender' : 'home_checkout_verify_ask')}</p>
          <div className="kl-home-actions">
            <Button size="sm" variant="primary" onClick={() => { act(stage); navigate('/basket') }}>
              {t('home_checkout_action')}
            </Button>
          </div>
        </Card>,
      )
    } else if (stage === 'basket') {
      const problems: string[] = []
      if (finished > 0) problems.push(t(one(finished) ? 'home_basket_finished_one' : 'home_basket_finished', { count: number(finished) }))
      if (missing > 0) problems.push(t(one(missing) ? 'home_basket_missing_one' : 'home_basket_missing', { count: number(missing) }))
      if (expiring > 0) problems.push(t(one(expiring) ? 'home_basket_expiring_one' : 'home_basket_expiring', { count: number(expiring) }))
      if (overAsk > 0) problems.push(t(one(overAsk) ? 'home_basket_over_one' : 'home_basket_over', { count: number(overAsk) }))
      const status = !loansReady ? t('home_basket_checking') : problems.length ? problems.join(' ') : t('home_basket_all_good')
      cards.push(
        <Card key={stage} title={t('home_basket_title')} tone={problems.length ? 'attention' : undefined}>
          <p>
            <strong>{t(one(basket.length) ? 'home_basket_summary_one' : 'home_basket_summary', { count: number(basket.length), amount: currency(basketTotal) })}</strong>
          </p>
          {entries.length > 0 ? (
            <ul className="kl-home-faces" aria-label={t('home_basket_borrowers')}>
              {entries.slice(0, 6).map((e) =>
                e.loan ? (
                  <li key={e.id}>
                    <Link to={`/basket/${e.id}`} title={e.loan.name} onClick={() => act(stage)}>
                      <KivaImage type="square" loan={e.loan} image_width={80} width={40} height={40} />
                    </Link>
                  </li>
                ) : null,
              )}
            </ul>
          ) : null}
          {/* Always present while the basket has loans, so a check finishing moves nothing (Paul's rule 43). */}
          <p className={`kl-home-status${problems.length ? ' kl-home-status-attention' : ''}`} role="status">{status}</p>
          {loansReady && entries.length > 1 ? <BasketSpreadLine mix={mix} warnings={warnings} onSeeWhy={() => { act(stage); navigate('/basket') }} /> : null}
          <div className="kl-home-actions">
            <Button size="sm" variant="primary" onClick={() => { act(stage); navigate('/basket') }}>
              {t('home_basket_action')}
            </Button>
          </div>
        </Card>,
      )
    } else if (stage === 'few_results') {
      // Never subtract a new result count from a previous search's preview.
      const widen = counts?.search === search ? counts.widen.map(w => suggestionLine(w, deps)) : undefined
      cards.push(
        <Card key={stage} title={t(one(filteredLoans.length) ? 'home_few_title_one' : 'home_few_title', { count: number(filteredLoans.length) })}>
          {widen === undefined ? (
            <p className="kl-home-note">{t('home_counting')}</p>
          ) : widen.length === 0 ? (
            <p className="kl-home-note">{t('home_few_nothing')}</p>
          ) : (
            <>
              <p>{t('home_few_body')}</p>
              <ul className="kl-home-list">
                {widen.map((w) => (
                  <li key={w.id} className="kl-home-row">
                    <span className="kl-home-row-name">
                      <strong>{w.label}:</strong> {w.value}
                    </span>
                    <span className="kl-home-row-count">{loansText(w.count)}</span>
                    <Button
                      size="sm"
                      variant="outline-secondary"
                      onClick={() => {
                        act(stage)
                        useCriteriaStore.getState().setCriteria(w.without(lastKnown))
                      }}
                      title={removalTitle(w, w.count - filteredLoans.length, i18n)}
                      aria-label={t('remove_label_value_count_loans', { label: w.label, value: w.value, count: number(w.count) })}
                    >
                      {t('home_few_remove')}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>,
      )
    } else if (stage === 'new_since' && visit.previousEnd !== null) {
      const sortedNewest = (lastKnown.loan as Record<string, unknown> | undefined)?.sort === 'newest'
      cards.push(
        <Card key={stage} title={t('home_new_title')}>
          <p>{t('home_new_when', { when: relativeTime(visit.previousEnd, now) })}</p>
          <p>
            {counts === null
              ? t('home_counting')
              : `${t(one(counts.newTotal) ? 'home_new_total_one' : 'home_new_total', { count: number(counts.newTotal) })} ${
                  !hasQuery || counts.newTotal === 0 ? '' : counts.newMatch === 0 ? t('home_new_none_match') : t(one(counts.newMatch) ? 'home_new_match_one' : 'home_new_match', { count: number(counts.newMatch) })
                }`}
          </p>
          {hasQuery && counts && counts.newMatch > 0 && !sortedNewest ? (
            <div className="kl-home-actions">
              <Button
                size="sm"
                variant="outline-secondary"
                onClick={() => {
                  act(stage)
                  useCriteriaStore.getState().setCriteria({ ...lastKnown, loan: { ...(lastKnown.loan ?? {}), sort: 'newest' } } as Criteria)
                }}
              >
                {t('home_new_newest_first')}
              </Button>
            </div>
          ) : null}
        </Card>,
      )
    } else if (stage === 'continuing') {
      cards.push(
        <Card key={stage} title={t('home_continue_title')}>
          <p>{t('home_continue_body')}</p>
          <p className="kl-home-note">{t('home_continue_history')}</p>
          <div className="kl-home-actions">
            <Button size="sm" variant="outline-secondary" onClick={() => { act(stage); useCriteriaStore.getState().startFresh() }}>
              {t('home_start_fresh')}
            </Button>
          </div>
        </Card>,
      )
    } else if (stage === 'lender') {
      const since = lenderObj?.member_since ? new Date(lenderObj.member_since).getUTCFullYear() : null
      const loanCount = lenderObj?.loan_count
      const points = PORTFOLIO_POINTS.filter(name => savedSearches[name] && matches.totals.get(name) !== 0)
      cards.push(
        <Card key={stage} title={t('home_lender_title')}>
          <p>
            {loanCount === undefined
              ? t('home_lender_reading')
              : since
                ? t(one(loanCount) ? 'home_lender_stats_one' : 'home_lender_stats', { count: number(loanCount), year: String(since) })
                : t(one(loanCount) ? 'home_lender_stats_noyear_one' : 'home_lender_stats_noyear', { count: number(loanCount) })}
          </p>
          {points.length > 0 && <>
            <p className="kl-home-note">{t('home_lender_suggest')}</p>
            <SearchRows names={points} matches={matches} stage={stage} />
          </>}
          <p className="kl-home-note">
            <Link to="/stats" onClick={() => act(stage)}>{t('home_lender_stats_link')}</Link>
          </p>
        </Card>,
      )
    } else if (stage === 'lender_pitch') {
      cards.push(
        <Card key={stage} title={t('home_pitch_title')}>
          <p>{t('home_pitch_body')}</p>
          <p className="kl-home-note">{t('lender_id_hint')}</p>
          <div className="kl-home-actions">
            <Button size="sm" variant="primary" onClick={() => { act(stage); showLenderIDModal() }}>
              {t('set_lender_id_2')}
            </Button>
          </div>
        </Card>,
      )
    } else if (stage === 'first_visit') {
      quickStart = (
        <Card title={t('quick_start')}>
          <ol className="kl-home-steps">
            <li>{t('use_criteria_left_filter_loans')}</li>
            <li>{t('click_loan_review_details_repayment')}</li>
            <li>{t('click_lend_loans_like')}</li>
            <li>{t('go_basket_tab_transfer_loans')}</li>
          </ol>
          {!lenderId ? (
            <p className="kl-home-note">
              {tx('set_lender_id_purpose', {
                link: (
                  <button type="button" className="kl-link-button" onClick={() => { act(stage); showLenderIDModal() }}>
                    {t('set_lender_id_2')}
                  </button>
                ),
              })}
            </p>
          ) : null}
          <div className="kl-home-actions">
            {aiServerEnabled && !aiWidgetDisabled ? (
              <Button size="sm" variant="primary" onClick={() => { act(stage); useUtilsStore.getState().openAskKl(t(WELCOME_PROMPT)) }}>
                {t('need_help_getting_started_chat')}
              </Button>
            ) : null}
            <Link className="kl-home-link" to="/about">{t('learn_more')}</Link>
          </div>
        </Card>
      )
    }
  }

  return (
    <div className="kl-home" data-aikl="welcome">
      <h2 className="kl-home-heading">{heading}</h2>
      {cards}
      {hasQuery && <ReadyMadeSearches matches={matches} />}
      {quickStart}
    </div>
  )
}

/** Save the linked search under a name; says so in place afterwards. */
function LinkSaveButton({ onSaved }: { onSaved: () => void }) {
  const { t } = useI18n()
  const [saved, setSaved] = useState<string | null>(null)
  if (saved) return <span className="kl-home-done" role="status">{t('home_link_saved', { name: saved })}</span>
  return (
    <Button
      size="sm"
      variant="primary"
      onClick={async () => {
        const name = await showPrompt(t('enter_name_saved_search_criteria'), { title: t('save_search') })
        if (!name?.trim()) return
        useCriteriaStore.getState().saveSearch(name.trim())
        setSaved(name.trim())
        onSaved()
      }}
    >
      {t('home_link_save')}
    </Button>
  )
}
