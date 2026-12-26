// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import SearchHome from './SearchHome'
import { useSavedMatches } from '../lib/savedMatches'
import { NoResultsHelp } from './NoResultsHelp'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { useCriteriaHistory, resetCriteriaHistoryForTests } from '../stores/criteriaHistoryStore'
import { getKivaLoans } from '../api/kiva'
import { freshCriteria } from '../lib/freshCriteria'
import { noteLinkArrival, resetArrivalForTests, sameSearch } from '../lib/arrival'
import { currentVisit, resetVisitForTests, VISITS_KEY } from '../lib/visits'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { readUsageEvents, resetUsageEventsForTests } from '../lib/rum/usageEvents'
import type { Criteria, KivaLoan } from '../types'

vi.mock('../lib/dialog', async (orig) => ({ ...(await orig<typeof import('../lib/dialog')>()), showPrompt: vi.fn(async () => 'Shared with me') }))

/**
 * The Search page's start panel, one lender at a time. Paul, 2026-09-27: "for many
 * users this isn't their first rodeo ... they have stuff in their basket, they have
 * previous saved searches, they just return to KL after being at Kiva, they have a
 * bunch of loans already selected ... build pages for each one."
 */

const NOW = Date.now()
const H = 3_600_000
const kl = getKivaLoans()
const saved = { loans: kl.indexedLoans, partners: kl.partnersFromKiva, filter: kl.filter, isReady: kl.isReady, balancerPending: kl.balancerPending }
const savedSearchesBefore = useCriteriaStore.getState().savedSearches

const loan = (id: number, over: Record<string, unknown> = {}): KivaLoan =>
  ({
    id, name: `Borrower ${id}`, status: 'fundraising', partner_id: 20, sector: 'Retail', activity: 'Retail',
    location: { country: 'Kenya', country_code: 'KE' }, image: { id: 1 }, borrowers: [], kl_still_needed: 500,
    kl_posted_date: new Date(NOW - 10 * 24 * H), ...over,
  }) as unknown as KivaLoan
const LOANS = [1, 2, 3, 4].map((id) => loan(id))
const withSector = (sector: string): Criteria => ({ ...freshCriteria(), loan: { ...freshCriteria().loan, sector } }) as Criteria

function HomeWithMatches() {
  const matches = useSavedMatches()
  return <SearchHome matches={matches} />
}

function renderHome() {
  return render(
    <I18nProvider>
      <MemoryRouter initialEntries={['/search']}>
        <Routes>
          <Route path="/search" element={<HomeWithMatches />} />
          <Route path="/basket" element={<div data-testid="basket-page" />} />
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  )
}
const card = (title: string) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement
const loansReady = (filtered: KivaLoan[] = LOANS) => useLoanStore.setState({ loans: LOANS, filteredLoans: filtered, downloading: false })
const lastVisit = (hoursAgo: number) => localStorage.setItem(VISITS_KEY, JSON.stringify({ start: NOW - hoursAgo * H - H, seen: NOW - hoursAgo * H, previousEnd: null }))

beforeEach(() => {
  localStorage.clear()
  resetVisitForTests()
  resetArrivalForTests()
  resetUsageEventsForTests()
  resetCriteriaHistoryForTests()
  kl.indexedLoans = Object.fromEntries(LOANS.map((l) => [l.id, l]))
  kl.partnersFromKiva = [{ id: 20, name: 'Partner Twenty', rating: '4.0', status: 'active' }] as never
  kl.isReady = () => true
  kl.filter = vi.fn(() => LOANS.slice(0, 3)) as never
  useLoanStore.setState({ basket: [], pendingCheckout: null, loans: [], filteredLoans: [], downloading: true })
  useUtilsStore.setState({ lenderId: '', lenderObj: null, lenderModalOpen: false, showAllLoans: false })
  useCriteriaStore.setState({ savedSearches: savedSearchesBefore, lastKnown: freshCriteria(), lastSwitch: '' as never })
})

afterEach(() => {
  cleanup()
  kl.indexedLoans = saved.loans
  kl.partnersFromKiva = saved.partners
  kl.filter = saved.filter
  kl.isReady = saved.isReady
  kl.balancerPending = saved.balancerPending
  useLoanStore.setState({ basket: [], pendingCheckout: null })
})

describe('first visit', () => {
  it('welcomes a newcomer with ready-made searches, each with what it finds now', async () => {
    useUtilsStore.setState({ showAllLoans: true })
    loansReady()
    renderHome()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Welcome to KivaLens')
    const start = card('Start with a ready-made search')
    await waitFor(() => expect(within(start).getAllByText('3 loans').length).toBeGreaterThan(0))
    fireEvent.click(within(start).getAllByRole('button', { name: /^Open / })[0])
    expect(useCriteriaStore.getState().lastSwitch).toBe('expiring_soon')
    expect(readUsageEvents().events).toMatchObject({ 'home:first_visit': 1, 'preset:expiring_soon': 1 })
    expect(card('Quick Start')).toBeInTheDocument()
  })

  it('omits an empty ready-made panel and restores it when loans match again', async () => {
    useUtilsStore.setState({ showAllLoans: true })
    kl.filter = vi.fn(() => []) as never
    loansReady()
    renderHome()
    await waitFor(() => expect(kl.filter).toHaveBeenCalled())
    expect(screen.queryByRole('heading', { name: 'Start with a ready-made search' })).toBeNull()
    kl.filter = vi.fn(() => LOANS) as never
    act(() => useLoanStore.setState(s => ({ catalogVersion: s.catalogVersion + 1 })))
    expect(screen.queryByRole('heading', { name: 'Start with a ready-made search' })).toBeNull()
    await screen.findAllByText('4 loans')
    expect(card('Start with a ready-made search')).toHaveTextContent('Expiring Soon')
  })

  it('filters before the six-row limit and hides portfolio suggestions with no loans', async () => {
    useUtilsStore.setState({ lenderId: 'jane' })
    const searches = Object.fromEntries(Array.from({ length: 7 }, (_, i) => ['Saved ' + i, withSector(i ? 'Retail' : 'Food')]))
    useCriteriaStore.setState({ savedSearches: { ...savedSearchesBefore, ...searches } })
    kl.filter = vi.fn((c: Criteria) => c.loan.sector === 'Retail' ? LOANS : []) as never
    loansReady()
    renderHome()
    const saved = card('Your saved searches')
    await waitFor(() => expect(within(saved).getAllByText('4 loans')).toHaveLength(6))
    expect(saved).not.toHaveTextContent('Saved 0')
    expect(saved).toHaveTextContent('Saved 6')
    expect(saved).toHaveTextContent('All saved searches (7)')
    expect(card('Your Kiva lending').querySelector('ul')).toBeNull()
  })
})

describe('back from Kiva', () => {
  it('leads when a basket was just handed to Kiva, and sends the lender to see what went through', () => {
    useLoanStore.setState({ basket: [{ loan_id: 1, amount: 25 }, { loan_id: 2, amount: 50 }], pendingCheckout: { ids: [1, 2], at: NOW - H } })
    renderHome()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Welcome back from Kiva')
    const c = card('Your checkout at Kiva')
    expect(c).toHaveTextContent(/2 loans \(\$75(\.00)?\) still need a check after your checkout attempt 1 hour ago\./)
    expect(c).toHaveTextContent('Select only the loans you paid for at Kiva')
    fireEvent.click(within(c).getByRole('button', { name: 'See what went through' }))
    expect(screen.getByTestId('basket-page')).toBeInTheDocument()
  })
})

describe('the basket', () => {
  it('says how the basket stands, holding its line while the loans are checked', () => {
    useLoanStore.setState({ basket: [1, 2, 3].map((id) => ({ loan_id: id, amount: 25 })) })
    const { rerender } = renderHome()
    const c = card('Your basket')
    expect(c).toHaveTextContent(/3 loans · \$75/)
    expect(within(c).getByRole('status')).toHaveTextContent('Checking your basket’s loans…')
    kl.indexedLoans = { ...kl.indexedLoans, 2: loan(2, { status: 'funded' }) }
    act(() => loansReady())
    rerender(
      <I18nProvider>
        <MemoryRouter initialEntries={['/search']}>
          <HomeWithMatches />
        </MemoryRouter>
      </I18nProvider>,
    )
    expect(within(card('Your basket')).getByRole('status')).toHaveTextContent('1 finished funding since you added it.')
    expect(card('Your basket')).toHaveClass('kl-home-card-attention')
  })
})

describe('a search from a link', () => {
  it('offers to save it, or to go back to the search the browser had', async () => {
    const mine = withSector('Agriculture')
    const shared = withSector('Retail')
    useCriteriaStore.setState({ lastKnown: shared })
    noteLinkArrival(shared, mine)
    loansReady()
    renderHome()
    const c = card('A search from a link')
    // The search itself is said once, in full, in the card above this one.
    expect(c).toHaveTextContent('The search above came from a link or a bookmark.')
    expect(c).not.toHaveTextContent('Sector: Retail')
    expect(card('Your search')).toHaveTextContent('Sector: Retail')
    fireEvent.click(within(c).getByRole('button', { name: 'Save this search' }))
    await waitFor(() => expect(within(c).getByText('Saved as “Shared with me”.')).toBeInTheDocument())
    expect(useCriteriaStore.getState().savedSearches['Shared with me']).toBeTruthy()
    fireEvent.click(within(c).getByRole('button', { name: 'Back to the search you had' }))
    expect(sameSearch(useCriteriaStore.getState().lastKnown, mine)).toBe(true)
    expect(screen.queryByRole('heading', { name: 'A search from a link' })).toBeNull()
  })
  it('goes back to the search the link replaced in the mode it needs: balancing by partner means MFI Only', async () => {
    const f = freshCriteria()
    const mine = {
      ...f,
      partner: { ...f.partner, direct: 'both' },
      portfolio: { ...f.portfolio, pb_partner: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'active', values: [] } },
    } as unknown as Criteria
    const shared = withSector('Retail')
    useCriteriaStore.setState({ lastKnown: shared })
    noteLinkArrival(shared, mine)
    loansReady()
    renderHome()
    fireEvent.click(within(card('A search from a link')).getByRole('button', { name: 'Back to the search you had' }))
    expect(useCriteriaStore.getState().lastKnown.partner.direct).toBe('mfi')
    expect(useCriteriaStore.getState().lastKnown.portfolio.pb_partner).toMatchObject({ enabled: true })
  })
})

describe('where you left off', () => {
  it('names the search left here last time, untouched, and offers a fresh start', () => {
    const kept = withSector('Retail')
    lastVisit(48)
    useCriteriaStore.setState({ lastKnown: kept })
    useCriteriaHistory.setState({ history: { entries: [{ id: 'h1', at: NOW - 50 * H, criteria: kept }], live: null } })
    loansReady()
    renderHome()
    const c = card('Where you left off')
    expect(c).toHaveTextContent('The search above is the one you had last time.')
    expect(c).not.toHaveTextContent('Sector: Retail')
    expect(card('Your search')).toHaveTextContent('Sector: Retail')
    fireEvent.click(within(c).getByRole('button', { name: 'Start fresh' }))
    expect(sameSearch(useCriteriaStore.getState().lastKnown, freshCriteria())).toBe(true)
  })
})

describe('a search made on another page, earlier in this page load', () => {
  // Paul's Show their loans on the Partners page (2026-10-06) lands here. The page
  // load began there a minute ago, two days after the last visit, and the search was
  // made five seconds ago.
  const arriveFromAnotherPage = (visitBeganAtPageLoad: boolean) => {
    lastVisit(48)
    if (visitBeganAtPageLoad) currentVisit(NOW - 60_000)
    const made = withSector('Retail')
    useCriteriaStore.setState({ lastKnown: made })
    useCriteriaHistory.setState({ history: { entries: [{ id: 'h1', at: NOW - 5_000, criteria: made }], live: null } })
    loansReady()
    renderHome()
  }

  it('is not called the search left here last time', () => {
    arriveFromAnotherPage(true)
    expect(screen.queryByRole('heading', { name: 'Where you left off' })).toBeNull()
  })

  it('would be, if the visit only began when this panel first asked: so the app begins it at page load', () => {
    arriveFromAnotherPage(false)
    expect(screen.getByRole('heading', { name: 'Where you left off' })).toBeInTheDocument()
    const main = readFileSync(path.join(process.cwd(), 'src/main.tsx'), 'utf8')
    const begins = main.indexOf('currentVisit()')
    expect(begins).toBeGreaterThan(-1)
    expect(begins).toBeLessThan(main.indexOf('createRoot('))
  })
})

describe('since the last visit', () => {
  it('counts the loans posted since, those the search finds, and the new ones in each saved search', async () => {
    lastVisit(48)
    const newer = [loan(5, { kl_posted_date: new Date(NOW - 2 * H) }), loan(6, { kl_posted_date: new Date(NOW - 3 * H) })]
    useCriteriaStore.setState({ lastKnown: withSector('Retail') })
    useLoanStore.setState({ loans: [...LOANS, ...newer], filteredLoans: [newer[0], LOANS[0]], downloading: false })
    kl.filter = vi.fn(() => [newer[1], LOANS[1]]) as never
    useCriteriaStore.setState({ savedSearches: { ...savedSearchesBefore, 'Kenya farmers': withSector('Agriculture') } as never })
    renderHome()
    const c = card('Since your last visit')
    expect(c).toHaveTextContent('You were last here 2 days ago.')
    await waitFor(() => expect(c).toHaveTextContent('2 new loans went up on Kiva. 1 of them matches your search.'))
    // The saved search's own row says how many of its loans are new, rather than listing it twice.
    expect(card('Your saved searches')).toHaveTextContent('Kenya farmers · 1 new')
    expect(c).not.toHaveTextContent('Kenya farmers')
  })

  it('counts a saved search as loading it puts it in force (Codex round 4 on 3186d57d)', async () => {
    // Saved before the exclusion was text, it holds exclude_portfolio_loans: true, which loading
    // upgrades to 'true' (asLoaded). Read without the upgrade, the row counted a loan the lender has.
    lastVisit(48)
    const newer = [loan(5, { kl_posted_date: new Date(NOW - 2 * H) }), loan(6, { kl_posted_date: new Date(NOW - 3 * H) })]
    useLoanStore.setState({ loans: [...LOANS, ...newer], filteredLoans: [LOANS[0]], downloading: false })
    kl.filter = vi.fn((c: Criteria) => (c.portfolio?.exclude_portfolio_loans === 'true' ? [newer[1], LOANS[1]] : [...newer, LOANS[1]])) as never
    const legacy = { ...withSector('Agriculture'), portfolio: { exclude_portfolio_loans: true } }
    useCriteriaStore.setState({ savedSearches: { ...savedSearchesBefore, 'Kenya farmers': legacy } as never })
    renderHome()
    await waitFor(() => expect(card('Your saved searches')).toHaveTextContent('Kenya farmers · 1 new'))
    expect(card('Your saved searches')).toHaveTextContent('2 loans')
  })

  it("says nothing new for a search waiting for the lender's portfolio, until it has its loans (Codex round 5)", async () => {
    // While the portfolio was read, the row said "4 new" beside "… loans"; the search, balanced,
    // then found one older loan and nothing new.
    useUtilsStore.setState({ lenderId: 'jane' })
    lastVisit(48)
    let pending = true
    kl.balancerPending = () => pending
    const newer = [loan(5, { kl_posted_date: new Date(NOW - 2 * H) }), loan(6, { kl_posted_date: new Date(NOW - 3 * H) })]
    useLoanStore.setState({ loans: [...LOANS, ...newer], filteredLoans: [LOANS[0]], downloading: false })
    kl.filter = vi.fn(() => (pending ? [...newer, LOANS[1]] : [LOANS[1]])) as never
    const f = freshCriteria()
    const balanced = { ...f, portfolio: { ...f.portfolio, pb_sector: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 25, allactive: 'all' } } }
    useCriteriaStore.setState({ savedSearches: { ...savedSearchesBefore, 'Spread out': balanced } as never })
    renderHome()
    const c = card('Your saved searches')
    await waitFor(() => expect(c).toHaveTextContent('Spread out'))
    await waitFor(() => expect(kl.filter).toHaveBeenCalled())
    await act(async () => {})
    expect(c).toHaveTextContent('… loans')
    expect(c).not.toHaveTextContent('new')
    pending = false
    act(() => useLoanStore.setState((st) => ({ balancerDataVersion: st.balancerDataVersion + 1 })))
    await waitFor(() => expect(c).toHaveTextContent('1 loan'))
    expect(c).not.toHaveTextContent('new')
  })
})

describe('the lender’s own Kiva lending', () => {
  it('greets them by name and suggests searches built from their portfolio', async () => {
    useUtilsStore.setState({ lenderId: 'jane', lenderObj: { lender_id: 'jane', name: 'Jane', loan_count: 42, member_since: '2015-03-01T00:00:00Z' } })
    loansReady()
    renderHome()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Welcome back, Jane')
    const c = card('Your Kiva lending')
    expect(c).toHaveTextContent('42 loans on Kiva since 2015.')
    await waitFor(() => expect(within(c).getAllByText('3 loans')).toHaveLength(2))
    expect(within(c).getByRole('link', { name: 'See your lending on Stats' })).toHaveAttribute('href', '/stats')
  })

  it("waits to count a portfolio search until the lender's portfolio has arrived, then counts it", async () => {
    // Paul, 2026-09-28: Countries I Don't Have looked unbalanced. Its count was made before the
    // portfolio arrived, so it counted every country.
    useUtilsStore.setState({ lenderId: 'jane', lenderObj: { lender_id: 'jane', name: 'Jane', loan_count: 42, member_since: '2015-03-01T00:00:00Z' } })
    let pending = true
    kl.balancerPending = () => pending
    loansReady()
    renderHome()
    const c = card('Your Kiva lending')
    // "…" is also what stands before the first count: wait until the counting has run.
    await waitFor(() => expect(kl.filter).toHaveBeenCalled())
    await act(async () => {})
    expect(within(c).getAllByText('… loans')).toHaveLength(2)
    // Open still works while it waits; the search itself balances when the data comes.
    within(c).getAllByRole('button', { name: /^Open / }).forEach((b) => expect(b).toBeEnabled())
    pending = false
    act(() => useLoanStore.setState((st) => ({ balancerDataVersion: st.balancerDataVersion + 1 })))
    await waitFor(() => expect(within(c).getAllByText('3 loans')).toHaveLength(2))
  })

  it('tags an own saved search that needs a lender ID while none is set (Paul, 2026-09-29)', async () => {
    const f = freshCriteria()
    useCriteriaStore.setState({
      savedSearches: {
        ...savedSearchesBefore,
        'My sectors': { ...f, portfolio: { ...f.portfolio, pb_sector: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } } } as never,
        'My food': withSector('Food') as never,
      },
    })
    lastVisit(48)
    loansReady()
    renderHome()
    const c = card('Your saved searches')
    const row = (name: string) => [...c.querySelectorAll('.kl-home-row')].find((r) => r.textContent?.includes(name)) as HTMLElement
    await waitFor(() => expect(row('My sectors')).toBeTruthy())
    expect(row('My sectors').querySelector('.kl-needs-lender-tag')).toHaveTextContent('Needs your Lender ID')
    expect(row('My food').querySelector('.kl-needs-lender-tag')).toBeNull()
  })

  it('shows a returning lender without an ID what setting one unlocks', () => {
    useCriteriaHistory.setState({ history: { entries: [{ id: 'h1', at: NOW - 100 * H, criteria: freshCriteria() }], live: null } })
    renderHome()
    const c = card('Add your Kiva lender ID')
    fireEvent.click(within(c).getByRole('button', { name: 'Set your Lender ID' }))
    expect(useUtilsStore.getState().lenderModalOpen).toBe(true)
    expect(screen.queryByRole('heading', { name: 'Start with a ready-made search' })).toBeNull()
  })
})

describe('filter removal with no results', () => {
  it('offers the suggestion shortcut only while the assistant is visible', () => {
    useUtilsStore.setState({ aiServerEnabled: true, aiWidgetDisabled: false })
    render(<I18nProvider><NoResultsHelp /></I18nProvider>)
    const shortcut = () => screen.queryByRole('button', { name: /Ask KivaLens for a suggestion/ })
    expect(shortcut()).toBeVisible()
    act(() => useUtilsStore.getState().setAiWidgetDisabled(true))
    expect(shortcut()).toBeNull()
    act(() => useUtilsStore.getState().setAiWidgetDisabled(false))
    expect(shortcut()).toBeVisible()
    act(() => useUtilsStore.setState({ aiServerEnabled: null }))
  })

  it('explains the gain from zero and keeps the filter removable without an estimate', () => {
    useCriteriaStore.setState({ lastKnown: withSector('Retail') })
    useUtilsStore.setState({ showAllLoans: true })
    kl.isReady = () => false
    render(<I18nProvider><NoResultsHelp /></I18nProvider>)
    const remove = screen.getByRole('button', { name: /Sector: Retail/ })
    expect(remove).toHaveAttribute('title', 'Remove Sector: Retail')
    expect(remove).not.toHaveTextContent('0')
    kl.isReady = () => true
    act(() => useLoanStore.setState(s => ({ catalogVersion: s.catalogVersion + 1 })))
    expect(remove).toHaveTextContent('+3')
    expect(remove).toHaveAttribute('title', 'Removing “Sector: Retail” would increase the number of results by 3.')
    fireEvent.click(remove)
    expect(useCriteriaStore.getState().lastKnown.loan.sector).toBeUndefined()
  })
})

describe('a handful of results', () => {
  it('says which one filter to remove, with what the search would find, and removes it', async () => {
    const narrow = { ...withSector('Retail'), loan: { ...withSector('Retail').loan, age_min: 18, age_max: 20 } } as Criteria
    useCriteriaStore.setState({ lastKnown: narrow })
    kl.filter = vi.fn((c: Criteria) => ((c.loan as Record<string, unknown>).sector ? LOANS.slice(0, 2) : LOANS)) as never
    loansReady(LOANS.slice(0, 2))
    renderHome()
    const c = card('Only 2 loans match')
    await waitFor(() => expect(within(c).getByText('4 loans')).toBeInTheDocument())
    expect(c).toHaveTextContent('Removing one of these filters would find more:')
    const remove = within(c).getByRole('button', { name: /Remove “Sector: Retail” → 4 loans/ })
    // The word the app uses everywhere else. Paul, 2026-09-29: "i think 'remove' rather than
    // 'take out' is much clearer and translates better also".
    expect(remove).toHaveTextContent(/^Remove$/)
    expect(remove).toHaveAttribute('title', 'Removing “Sector: Retail” would increase the number of results by 2.')
    fireEvent.click(remove)
    // The old preview must disappear before the next idle count runs.
    expect(remove).not.toBeInTheDocument()
    expect((useCriteriaStore.getState().lastKnown.loan as Record<string, unknown>).sector).toBeUndefined()
  })
})

describe('the search already showing', () => {
  // Paul, 2026-09-29, on "Countries I Don't Have" with its Open still offered: "when i click the
  // button it does NOTHING bc I'm already on that ... indicate that you're already doing it."
  it("says so in Open's place, and offers Open again once the search changes", async () => {
    useUtilsStore.setState({ lenderId: 'jane', lenderObj: { lender_id: 'jane', name: 'Jane', loan_count: 42, member_since: '2015-03-01T00:00:00Z' } })
    loansReady()
    renderHome()
    act(() => useCriteriaStore.getState().loadSearch('countries_i_dont_have'))
    const c = card('Your Kiva lending')
    const row = (name: string) => [...c.querySelectorAll('.kl-home-row')].find((r) => r.textContent?.includes(name)) as HTMLElement
    await waitFor(() => expect(within(c).getAllByText('3 loans')).toHaveLength(2))
    const countries = row("Countries I Don't Have")
    expect(countries).toHaveAttribute('aria-current', 'true')
    expect(within(countries).queryByRole('button')).toBeNull()
    expect(countries.querySelector('.kl-home-row-in-force')).toBeVisible()
    expect(countries.querySelector('.kl-home-row-in-force')).toHaveTextContent('✓ Showing')
    expect(countries.querySelector('.kl-home-row-in-force')).toHaveAttribute('title', "You're on this search already.")
    expect(within(row('Balance Partner Risk')).getByRole('button', { name: 'Open Balance Partner Risk' })).toBeEnabled()
    expect(row('Balance Partner Risk').querySelector('.kl-home-row-in-force')).not.toBeVisible()
    act(() => {
      const k = useCriteriaStore.getState().lastKnown
      useCriteriaStore.getState().setCriteria({ ...k, loan: { ...k.loan, sort: 'newest' } } as Criteria)
    })
    expect(row("Countries I Don't Have")).not.toHaveAttribute('aria-current')
    expect(row("Countries I Don't Have").querySelector('.kl-home-row-in-force')).not.toBeVisible()
    fireEvent.click(within(row("Countries I Don't Have")).getByRole('button', { name: "Open Countries I Don't Have" }))
    expect((useCriteriaStore.getState().lastKnown.loan as Record<string, unknown>).sort).not.toBe('newest')
    expect(row("Countries I Don't Have").querySelector('.kl-home-row-in-force')).toBeVisible()
  })

  it('does the same for a starting point on a first visit', async () => {
    loansReady()
    renderHome()
    act(() => useCriteriaStore.getState().loadSearch('expiring_soon'))
    const c = card('Start with a ready-made search')
    const row = [...c.querySelectorAll('.kl-home-row')].find((r) => r.textContent?.includes('Expiring Soon')) as HTMLElement
    expect(row.querySelector('.kl-home-row-in-force')).toBeVisible()
    expect(within(row).queryByRole('button')).toBeNull()
    expect(within(c).getAllByRole('button', { name: /^Open / }).length).toBeGreaterThan(0)
  })
})

describe('the search on screen', () => {
  // Paul, 2026-12-09: "it sometimes can be really difficult to see just exactly what criteria you
  // have changed from normal ... without going through every tab, there's no summary anywhere".
  const titles = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
  const f = freshCriteria()
  // Paul's own example: repaid within 6 months, borrowers younger than 25.
  const his = { ...f, loan: { ...f.loan, repaid_in_max: 6, age_max: 25 } } as Criteria

  it('shows the unfiltered count and default sort after Reset when the lender opts in', () => {
    useUtilsStore.setState({ showAllLoans: true })
    useLoanStore.setState({ basket: [{ loan_id: 1, amount: 25 }] })
    loansReady()
    renderHome()
    expect(titles()[0]).toBe('Your search')
    expect(titles()).toContain('Your basket')
    const c = card('Your search')
    expect(c).toHaveTextContent('This search finds 4 loans.')
    expect(c).toHaveTextContent('No specific criteria set (matches all loans)')
    expect(c).toHaveTextContent('Sorted by final repayment date, the default.')
    expect(c).not.toHaveTextContent('Reset')
  })

  it('lists every criterion set, a section per criteria tab, in the Saved tab’s words, with no label above them', () => {
    const search = { ...his, loan: { ...his.loan, sort: 'expiring' }, partner: { ...his.partner, direct: 'mfi', partner_risk_rating_min: 3 } } as Criteria
    useCriteriaStore.setState({ lastKnown: search })
    loansReady()
    renderHome()
    const c = card('Your search')
    // The lines are the search's criteria; Paul, 2026-12-10: "it's self explanatory that those are the current search criteria".
    expect(c).not.toHaveTextContent('Reset')
    expect(c).not.toHaveTextContent('No specific criteria set')
    // Sections sit one level under the card's own heading.
    const borrower = within(c).getByRole('heading', { name: 'Borrower', level: 4 }).closest('section') as HTMLElement
    expect(within(borrower).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Repaid in (mo): up to 6', 'Age: up to 25', 'Sort: Expiring'])
    const partner = within(c).getByRole('heading', { name: 'Partner', level: 4 }).closest('section') as HTMLElement
    expect(within(partner).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['MFI / Direct: MFI Only', 'Risk Rating (stars): at least 3'])
    // A sort of its own is one of the lines, so the default is not claimed.
    expect(c).not.toHaveTextContent('Sorted by final repayment date, the default.')
  })

  it('explains the hourly rate and the increase, without confusing the increase with the new total', async () => {
    useUtilsStore.setState({ showAllLoans: true })
    const search = { ...f, loan: { ...f.loan, dollars_per_hour_min: 50 } } as Criteria
    useCriteriaStore.setState({ lastKnown: search })
    const withoutRate = Array<KivaLoan>(LOANS.length + 7191).fill(LOANS[0])
    kl.filter = vi.fn((c: Criteria) => c.loan.dollars_per_hour_min == null ? withoutRate : LOANS) as never
    renderHome()
    const remove = within(card('Your search')).getByRole('button', { name: 'Remove $/hour: at least 50' })
    expect(remove).toHaveAttribute('title', 'Remove $/hour: at least 50')
    act(() => loansReady())
    await waitFor(() => expect(remove).toHaveTextContent('+7,191'))
    const hint = 'Removing “$/hour: at least $50 per hour” would increase the number of results by 7,191.'
    expect(remove).toHaveAttribute('title', hint)
    expect(remove).toHaveAccessibleDescription(hint)
    act(() => useLoanStore.setState({ downloading: true }))
    expect(remove).toHaveAttribute('title', 'Remove $/hour: at least 50')
    expect(remove).not.toHaveTextContent('7,191')
  })

  it('distinguishes an unchanged count from a decrease when a filter is removed', async () => {
    useUtilsStore.setState({ showAllLoans: true })
    useCriteriaStore.setState({ lastKnown: withSector('Retail') })
    loansReady(LOANS.slice(0, 3))
    renderHome()
    const remove = within(card('Your search')).getByRole('button', { name: 'Remove Sector: Retail' })
    await waitFor(() => expect(remove).toHaveTextContent('+0'))
    expect(remove).toHaveAttribute('title', 'Removing “Sector: Retail” would not change the number of results.')
    act(() => loansReady())
    await waitFor(() => expect(remove).toHaveTextContent('-1'))
    expect(remove).toHaveAttribute('title', 'Removing “Sector: Retail” would decrease the number of results by 1.')
  })

  it('follows every change to the search, and holds its count line while the loans load', () => {
    renderHome()
    const c = card('Your search')
    expect(c).toHaveTextContent('No filters')
    act(() => useCriteriaStore.setState({ lastKnown: his }))
    expect(c).toHaveTextContent('This search finds … loans.')
    act(() => loansReady(LOANS.slice(0, 1)))
    expect(c).toHaveTextContent('This search finds 1 loan.')
    expect(c).toHaveTextContent('Repaid in (mo): up to 6')
    act(() => useCriteriaStore.getState().startFresh())
    expect(c).toHaveTextContent('No filters')
    expect(c).not.toHaveTextContent('Repaid in (mo)')
  })

  it('names the saved search it is, and the one it started from once changed', () => {
    loansReady()
    renderHome()
    const c = card('Your search')
    act(() => useCriteriaStore.getState().loadSearch('expiring_soon'))
    expect(c).toHaveTextContent('This is the saved search “Expiring Soon”.')
    act(() => {
      const now = useCriteriaStore.getState().lastKnown
      useCriteriaStore.getState().setCriteria({ ...now, loan: { ...now.loan, sector: 'Retail' } } as Criteria)
    })
    expect(c).toHaveTextContent('Started from the saved search “Expiring Soon”, then changed.')
    expect(c).not.toHaveTextContent('This is the saved search')
    // Reset is no longer that search, as the Saved Searches button says too.
    act(() => useCriteriaStore.getState().startFresh())
    expect(c).not.toHaveTextContent('Expiring Soon')
  })

  it('names a saved search it equals however it was reached', () => {
    useCriteriaStore.setState({ savedSearches: { ...savedSearchesBefore, 'My retail': withSector('Retail') as never }, lastKnown: withSector('Retail') })
    loansReady()
    renderHome()
    expect(card('Your search')).toHaveTextContent('This is the saved search “My retail”.')
  })

  it('says the partner settings it keeps but cannot apply outside MFI Only', () => {
    const bothMode = { ...f, partner: { ...f.partner, direct: 'both', partner_risk_rating_min: 3 } } as Criteria
    useCriteriaStore.setState({ lastKnown: bothMode })
    loansReady()
    renderHome()
    const c = card('Your search')
    expect(c).toHaveTextContent('No filters')
    expect(c).toHaveTextContent('Kept but not applied, because partner settings work only in MFI Only:')
    expect(c).toHaveTextContent('Risk Rating (stars): at least 3')
    act(() => useCriteriaStore.setState({ lastKnown: { ...bothMode, partner: { ...bothMode.partner, direct: 'mfi' } } as Criteria }))
    expect(c).not.toHaveTextContent('Kept but not applied')
    expect(within(c).getByRole('heading', { name: 'Partner', level: 4 })).toBeInTheDocument()
  })
})
