// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { getKivaLoans } from '../api/kiva'
import { useLoanStore, useCriteriaStore, useUtilsStore } from '../stores'
import { useCompareStore } from '../stores/compareStore'
import { countVisitMatches, useMatchView, useSavedMatches } from '../lib/savedMatches'
import { searchChanges } from '../lib/searchChanges'
import { initializeSearchDefaults } from '../stores/searchDefaults'
import * as problems from '../lib/reportProblem'
import { basketPlan } from '../lib/basketPlan'
import { closestLoans } from '../lib/replacements'
import { freshCriteria } from '../lib/freshCriteria'
import type { KivaLoan } from '../types'
import BulkAddModal from './BulkAddModal'
import SearchHome from './SearchHome'
import Search from './Search'
import Options from './Options'
import { currentVisit, resetVisitForTests, VISITS_KEY } from '../lib/visits'
import Basket from './Basket'

const kl = getKivaLoans()
const initial = useLoanStore.getState()
const initialUtils = useUtilsStore.getState()
const original = useCriteriaStore.getState()
const loan = (id: number, country: string, partner: number, months: number) => ({
  id, name: 'Borrower ' + id, status: 'fundraising', loan_amount: 500, funded_amount: 475, kl_still_needed: 25,
  location: { country, country_code: country === 'Kenya' ? 'KE' : 'UG' }, image: { id: 1 },
  borrowers: [], borrower_count: 1, use: 'Seeds', sector: 'Agriculture', activity: 'Farming', partner_id: partner,
  terms: {}, kls_repaid_in: months, kls_final_repayment: new Date(Date.UTC(2027, months, 1)),
  kl_posted_date: new Date(2025, 1, 1), kl_repayments: [],
}) as unknown as KivaLoan
let loans: KivaLoan[]
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  resetVisitForTests()
  localStorage.clear()
  loans = [loan(1, 'Kenya', 11, 7), loan(2, 'Kenya', 11, 8), loan(3, 'Uganda', 12, 10)]
  vi.spyOn(kl, 'isReady').mockReturnValue(true)
  vi.spyOn(kl, 'getById').mockImplementation(id => loans.find(l => l.id === id)!)
  vi.spyOn(kl, 'fetchDescrAndRepayments').mockResolvedValue(undefined)
  vi.spyOn(kl, 'filter').mockImplementation(c => loans.filter(l => l.status === 'fundraising' &&
    (!c.loan?.repaid_in_max || l.kls_repaid_in! <= Number(c.loan.repaid_in_max)) &&
    (!c.loan?.sector || c.loan.sector === l.sector)))
  useUtilsStore.setState({ lenderId: '' })
  useCriteriaStore.setState({ lastKnown: freshCriteria(), savedSearches: {} })
  useLoanStore.setState({ loans, filteredLoans: loans, loanCount: 3, downloading: false, basket: [] })
})
afterEach(() => {
  cleanup()
  useCompareStore.getState().clear()
  useMatchView.setState({ subset: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  useLoanStore.setState(initial, true)
  useUtilsStore.setState(initialUtils, true)
  useCriteriaStore.setState(original, true)
})

it('waits for a filter on first load, refresh and Reset, without treating a sort as a filter', async () => {
  const { filterLoans } = useLoanStore.getState()
  filterLoans()
  filterLoans(undefined, true)
  expect(kl.filter).not.toHaveBeenCalled()
  expect(useLoanStore.getState().filteredLoans).toEqual([])
  render(<MemoryRouter><Search /></MemoryRouter>)
  expect(screen.getByRole('radio', { name: 'Simple' })).toBeChecked()
  const results = within(document.querySelector<HTMLElement>('.results-col')!)
  expect(results.getByRole('button', { name: /^Open Pays Back Fast/ })).toBeVisible()
  const showAll = () => results.queryByRole('button', { name: 'Show all loans' })
  expect(showAll()).toBeVisible()
  expect(screen.queryByText(/This search finds|No loans match/)).toBeNull()
  const { setCriteria, startFresh } = useCriteriaStore.getState()
  act(() => setCriteria({ ...freshCriteria(), loan: { sort: 'newest', name: '  ' } }))
  expect(kl.filter).not.toHaveBeenCalled()
  act(() => setCriteria({ ...freshCriteria(), loan: { repaid_in_max: 8 } }))
  expect(await screen.findByText('Borrower 1')).toBeVisible()
  expect(screen.queryByText('Borrower 3')).toBeNull()
  expect(screen.queryByLabelText(/Compare Borrower/)).toBeNull()
  expect(document.querySelector('.kl-compare-bar')).toBeNull()
  act(() => setCriteria({ ...freshCriteria(), loan: { repaid_in_max: 6 } }))
  expect(document.querySelector('.no-results-help')).toBeVisible()
  expect(showAll()).toBeNull()
  vi.mocked(kl.filter).mockClear()
  act(() => startFresh())
  expect(kl.filter).not.toHaveBeenCalled()
  expect(document.querySelector('.no-results-help, .notification-bar, .loan-count-bar, .loan_list_item')).toBeNull()
  fireEvent.click(showAll()!)
  expect(showAll()).toBeNull()
  expect(useUtilsStore.getState().showAllLoans).toBe(true)
  expect(results.getAllByRole('link')).toHaveLength(3)
  expect(useLoanStore.getState().basket).toHaveLength(0)
})

const readyMadeCounts = () => Array.from(document.querySelectorAll('.kl-search-idle .kl-home-row-count'), el => el.textContent)
const finishRecount = () => act(() => { vi.advanceTimersByTime(60) })

it('waits for the catalog even if the engine has loans before the description request starts', () => {
  vi.useFakeTimers()
  useCriteriaStore.setState({ savedSearches: {
    expiring_soon: { ...freshCriteria(), loan: { repaid_in_max: 8 } },
    pays_back_fast_ex_short: { ...freshCriteria(), loan: { use: 'Seeds' } },
  } })
  // The engine is ready while the catalog still awaits changes since the batch.
  useLoanStore.setState({ downloading: true, loans: [] })
  vi.mocked(kl.filter).mockImplementation(c => c.loan?.use ? [] : loans.slice(0, 2))
  render(<MemoryRouter><Search /></MemoryRouter>)
  finishRecount()
  expect(readyMadeCounts()).toEqual(['… loans', '… loans'])
  act(() => useLoanStore.setState({ loans, downloading: false, pendingFilterDependencies: ['loan-descriptions'] }))
  finishRecount()
  expect(readyMadeCounts()).toEqual(['2 loans', '… loans'])
})

it('keeps the last ready-made counts through repeated updates and replaces each one when ready', () => {
  vi.useFakeTimers()
  useCriteriaStore.setState({ savedSearches: {
    expiring_soon: { ...freshCriteria(), loan: { repaid_in_max: 8 } },
    popular: { ...freshCriteria(), loan: { repaid_in_max: 6 } },
    pays_back_fast_ex_short: { ...freshCriteria(), loan: { use: 'Seeds' } },
  } })
  render(<MemoryRouter><Search /></MemoryRouter>)
  expect(readyMadeCounts()).toEqual(['… loans', '… loans', '… loans'])
  finishRecount()
  expect(readyMadeCounts()).toEqual(['2 loans', '3 loans'])

  act(() => useLoanStore.setState({ downloading: true }))
  expect(readyMadeCounts()).toEqual(['2 loans', '3 loans'])
  act(() => useLoanStore.setState(s => ({ catalogVersion: s.catalogVersion + 1 })))
  expect(readyMadeCounts()).toEqual(['2 loans', '3 loans'])
  finishRecount()
  expect(readyMadeCounts()).toEqual(['2 loans', '3 loans'])

  // Only the keyword search must wait for descriptions, even after a recount.
  loans = loans.slice(0, 1)
  act(() => useLoanStore.setState({ loans, downloading: false, pendingFilterDependencies: ['loan-descriptions'] }))
  expect(readyMadeCounts()).toEqual(['2 loans', '3 loans'])
  finishRecount()
  expect(readyMadeCounts()).toEqual(['1 loan', '3 loans'])
  act(() => useLoanStore.setState({ pendingFilterDependencies: [] }))
  expect(readyMadeCounts()).toEqual(['1 loan', '3 loans'])
  finishRecount()
  expect(readyMadeCounts()).toEqual(['1 loan', '1 loan'])
})

it('drops only the changed search count and never borrows counts from a different lender', () => {
  vi.useFakeTimers()
  const saved = {
    expiring_soon: { ...freshCriteria(), loan: { repaid_in_max: 8 } },
    pays_back_fast_ex_short: { ...freshCriteria(), loan: { repaid_in_max: 10 } },
  }
  useCriteriaStore.setState({ savedSearches: saved })
  render(<MemoryRouter><Search /></MemoryRouter>)
  finishRecount()
  expect(readyMadeCounts()).toEqual(['2 loans', '3 loans'])
  act(() => useCriteriaStore.setState({ savedSearches: {
    ...saved, pays_back_fast_ex_short: { ...freshCriteria(), loan: { repaid_in_max: 7 } },
  } }))
  expect(readyMadeCounts()).toEqual(['2 loans', '… loans'])
  finishRecount()
  expect(readyMadeCounts()).toEqual(['2 loans', '1 loan'])
  act(() => useUtilsStore.setState({ lenderId: 'another' }))
  expect(readyMadeCounts()).toEqual(['… loans', '… loans'])
})

it('moves the ready-made searches from above Show all loans to the right and back on Reset', async () => {
  useCriteriaStore.setState({ savedSearches: {
    expiring_soon: { ...freshCriteria(), loan: { repaid_in_max: 8 } },
    popular: { ...freshCriteria(), loan: { repaid_in_max: 6 } },
  } })
  useLoanStore.getState().filterLoans()
  render(<MemoryRouter><Search /></MemoryRouter>)
  const results = document.querySelector<HTMLElement>('.results-col')!
  const ready = () => screen.getByRole('region', { name: 'Start with a ready-made search' })
  const showAll = () => within(results).getByRole('button', { name: 'Show all loans' })
  expect(results).toContainElement(ready())
  expect(ready().compareDocumentPosition(showAll()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByText('Choose a filter to see loans here.')).toBeNull()
  await within(ready()).findByText('2 loans')
  expect(ready()).not.toHaveTextContent('Popular')
  fireEvent.click(within(ready()).getByRole('button', { name: 'Open Expiring Soon' }))
  expect(await screen.findByText('Borrower 1')).toBeVisible()
  expect(results).toHaveFocus()
  expect(document.querySelector('.kl-home')).toContainElement(ready())
  expect(ready().querySelector('[aria-current=true]')).toHaveTextContent('Expiring Soon')
  expect(useUtilsStore.getState().showAllLoans).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(results).toContainElement(ready())
  fireEvent.click(showAll())
  expect(document.querySelector('.kl-home')).toContainElement(ready())
  expect(useUtilsStore.getState().showAllLoans).toBe(true)
})

it('keeps Pays Back Fast in the center at zero matches and preserves a customized version', async () => {
  useCriteriaStore.setState({ savedSearches: {
    popular: { ...freshCriteria(), loan: { repaid_in_max: 1 } },
    pays_back_fast_ex_short: { ...freshCriteria(), loan: { repaid_in_max: 4 } },
  } })
  useLoanStore.getState().filterLoans()
  render(<MemoryRouter><Search /></MemoryRouter>)
  const center = within(document.querySelector<HTMLElement>('.kl-search-idle')!)
  expect(await center.findByText('0 loans')).toBeVisible()
  expect(center.queryByText('Popular')).toBeNull()
  expect(center.getByRole('button', { name: 'Show all loans' })).toBeVisible()
  fireEvent.click(center.getByRole('button', { name: /^Open Pays Back Fast/ }))
  expect(useCriteriaStore.getState().lastKnown.loan.repaid_in_max).toBe(4)
  expect(useCriteriaStore.getState().lastSwitch).toBe('pays_back_fast_ex_short')
  expect(useLoanStore.getState().filteredLoans).toEqual([])
  expect(screen.getByRole('button', { name: 'Reset' })).toBeVisible()
})

it('offers the built-in Pays Back Fast after a rename without adding it back to Saved', async () => {
  loans[0].kls_repaid_in = 5
  const saved = { 'My version': { ...freshCriteria(), loan: { repaid_in_max: 10 } } }
  useCriteriaStore.setState({ savedSearches: saved })
  render(<MemoryRouter><Search /></MemoryRouter>)
  const center = within(document.querySelector<HTMLElement>('.kl-search-idle')!)
  const open = center.getByRole('button', { name: /^Open Pays Back Fast/ })
  expect(await center.findByText('1 loan')).toBeVisible()
  fireEvent.click(open)
  expect(await screen.findByText('Borrower 1')).toBeVisible()
  expect(screen.queryByText('Borrower 2')).toBeNull()
  expect(useCriteriaStore.getState().lastKnown).toMatchObject({
    loan: { repaid_in_max: 6, still_needed_min: 25 },
    portfolio: { exclude_portfolio_loans: 'true' },
  })
  expect(useCriteriaStore.getState().lastSwitch).toBeNull()
  expect(useCriteriaStore.getState().savedSearches).toEqual(saved)
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.getByRole('button', { name: /^Open Pays Back Fast/ })).toBeVisible()
})

it.each([
  ['2026-12-26T03:43:35Z', false, 'all', 'detailed', 'detailed'],
  ['2026-12-26T03:43:36Z', false, 'simple', 'detailed', 'detailed'],
  ['2026-12-26T11:10:19Z', false, 'simple', 'detailed', 'detailed'],
  ['2026-12-26T11:10:20Z', false, 'simple', 'basic', 'detailed'],
  ['2026-12-26T22:51:53Z', false, 'simple', 'basic', 'detailed'],
  ['2026-12-26T22:51:54Z', false, 'simple', 'basic', 'basic'],
  ['2026-12-26T22:51:54Z', true, 'all', 'detailed', 'detailed'],
] as const)('keeps the defaults from %s (already returning: %s)', (at, returning, criteria, cards, drawer) => {
  const start = Date.parse(at)
  localStorage.setItem(VISITS_KEY, JSON.stringify({
    start, seen: start + 60_000, previousEnd: returning ? start - 7_200_000 : null,
  }))
  initializeSearchDefaults(currentVisit(Date.parse('2026-12-27T12:00Z')))
  const defaults = { defaultLayout: criteria, defaultLoanViews: { cards, drawer } }
  expect(useUtilsStore.getState()).toMatchObject({ ...defaults, showAllLoans: true })
  expect(JSON.parse(localStorage.getItem('kivalens-utils')!).state).toMatchObject(defaults)
})

it('keeps Simple after the new lender saves a search and returns with a basket', () => {
  initializeSearchDefaults(currentVisit())
  useCriteriaStore.setState({ savedSearches: { Farms: freshCriteria() } })
  useLoanStore.setState({ basket: [{ loan_id: 1, amount: 25 }] })
  resetVisitForTests()
  initializeSearchDefaults(currentVisit(Date.now() + 2 * 60 * 60_000))
  expect(useUtilsStore.getState()).toMatchObject({ defaultLayout: 'simple', showAllLoans: true })
})

it('recognizes a saved search without a prior visit even if the Options write fails', () => {
  useCriteriaStore.setState({ savedSearches: { Farms: { ...freshCriteria(), loan: { sector: 'Agriculture' } } } })
  const visit = currentVisit()
  const report = vi.spyOn(problems, 'reportProblem').mockImplementation(() => {})
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('Storage full') })
  initializeSearchDefaults(visit)
  expect(report).toHaveBeenCalledWith('Save search defaults: Storage full')
  expect(useUtilsStore.getState()).toMatchObject({ defaultLayout: 'all', showAllLoans: true, compareLoans: false })
})

it('still shows loans if the browser cannot remember the choice', () => {
  useLoanStore.getState().filterLoans()
  const report = vi.spyOn(problems, 'reportProblem').mockImplementation(() => {})
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('Storage full') })
  useUtilsStore.getState().setShowAllLoans(true)
  expect(report).toHaveBeenCalledWith('Save unfiltered search preference: Storage full')
  expect(useLoanStore.getState().filteredLoans).toHaveLength(3)
})

it('skips a saved search with only a sort and counts it once the lender opts in', () => {
  const saved = { Sorted: { ...freshCriteria(), loan: { sort: 'newest' } } }
  const counts = (showAll: boolean) => countVisitMatches(saved, loans, '', currentVisit(), [], showAll)
  expect(counts(false).get('Sorted')?.total).toBeNull()
  expect(kl.filter).not.toHaveBeenCalled()
  expect(counts(true).get('Sorted')?.total).toBe(3)
})

it('starts with the RSS tab off for an existing lender and keeps it separate from search defaults', () => {
  useCriteriaStore.setState({ savedSearches: { Farms: { ...freshCriteria(), loan: { sector: 'Agriculture' } } } })
  initializeSearchDefaults(currentVisit())
  render(<MemoryRouter><Options /></MemoryRouter>)
  const rss = screen.getByRole('checkbox', { name: 'Show the RSS tab in Search' })
  expect(rss).not.toBeChecked()
  expect(rss).toHaveAccessibleDescription(/feed reader.*If you do not know what RSS is, do not click this checkbox\./)
  const before = useCriteriaStore.getState().lastKnown
  fireEvent.click(rss)
  expect(rss).toBeChecked()
  expect(useUtilsStore.getState()).toMatchObject({ showRssTab: true, showAllLoans: true, compareLoans: false })
  expect(useCriteriaStore.getState().lastKnown).toBe(before)
  fireEvent.click(rss)
  expect(rss).not.toBeChecked()
})

it('makes comparison and unfiltered results independent browser choices in Advanced', () => {
  const options = () => render(<MemoryRouter><Options /></MemoryRouter>)
  const all = () => screen.getByRole('checkbox', { name: 'Show all loans when no filters are selected' })
  const compare = () => screen.getByRole('checkbox', { name: 'Compare loans in search results' })
  useLoanStore.getState().filterLoans()
  options()
  expect(all()).not.toBeChecked()
  expect(compare()).not.toBeChecked()
  fireEvent.click(all())
  expect(useLoanStore.getState().filteredLoans).toHaveLength(3)
  expect(compare()).not.toBeChecked()
  fireEvent.click(compare())
  cleanup()
  render(<MemoryRouter><Search /></MemoryRouter>)
  fireEvent.click(screen.getByLabelText('Compare Borrower 1'))
  expect(useLoanStore.getState().basket).toHaveLength(0)
  cleanup()
  options()
  expect(all()).toBeChecked()
  expect(compare()).toBeChecked()
  fireEvent.click(compare())
  expect(useCompareStore.getState().selected.size).toBe(0)
  fireEvent.click(all())
  expect(useLoanStore.getState().filteredLoans).toHaveLength(0)
})

it('separates recent posts from older loans that meet the same saved search for the first time', async () => {
  loans[0].kls_repaid_in = 9
  const saved = { ...freshCriteria(), loan: { repaid_in_max: 8 } }
  useCriteriaStore.setState({ savedSearches: { 'My farms': saved } })
  const first = render(<MemoryRouter><Search /></MemoryRouter>)
  await screen.findByText('My farms')
  await screen.findByText('1 loan')
  first.unmount()
  const visit = JSON.parse(localStorage.getItem(VISITS_KEY)!)
  // The same browser next day, after the first loan crossed the threshold.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(visit.seen + 86400000)
  resetVisitForTests()
  loans[0].kls_repaid_in = 7
  loans[2].kls_repaid_in = 7
  loans[2].kl_posted_date = new Date(visit.seen + 1000)
  render(<MemoryRouter><Search /></MemoryRouter>)
  const region = within(screen.getByRole('region', { name: 'Your saved searches' }))
  expect(await region.findByRole('button', { name: /New posts.*1/ })).toBeInTheDocument()
  fireEvent.click(await region.findByRole('button', { name: /Newly qualified.*1/ }))
  expect(screen.getByText('Borrower 1')).toBeInTheDocument()
  expect(screen.queryByText('Borrower 2')).toBeNull()
  expect(screen.queryByText('Borrower 3')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show All' }))
  expect(screen.getByText('Borrower 2')).toBeInTheDocument()
})

it('lets a lender choose a final cap or an additional budget even with an existing basket', () => {
  useLoanStore.getState().addToBasket(1)
  render(<BulkAddModal onHide={vi.fn()} />)
  fireEvent.change(screen.getByRole('slider'), { target: { value: '50' } })
  expect(screen.getByText('Loans to add: 2 · $50')).toBeVisible()
  fireEvent.click(screen.getByRole('radio', { name: 'Basket total' }))
  expect(screen.getByText('Loans to add: 1 · $25')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Add a bunch!' }))
  expect(useLoanStore.getState().basket.map(b => b.loan_id)).toEqual([1, 2])
})

it('previews and commits exactly the country spread the lender selects', () => {
  render(<BulkAddModal onHide={vi.fn()} />)
  fireEvent.change(screen.getByRole('slider'), { target: { value: '50' } })
  expect(screen.getByText('Borrower 2')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('radio', { name: 'More countries' }))
  expect(screen.getByText('Borrower 3')).toBeInTheDocument()
  expect(screen.queryByText('Borrower 2')).toBeNull()
  expect(useLoanStore.getState().basket).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Add a bunch!' }))
  expect(useLoanStore.getState().basket.map(b => b.loan_id)).toEqual([1, 3])
})

function HomeWithMatches() {
  const matches = useSavedMatches()
  return <SearchHome matches={matches} />
}

it('offers the nearest useful bound on an empty search and restores the whole search', async () => {
  const c = { ...freshCriteria(), loan: { repaid_in_max: 6, sector: 'Agriculture' } }
  useCriteriaStore.setState({ lastKnown: c })
  useLoanStore.setState({ filteredLoans: [] })
  render(<MemoryRouter><HomeWithMatches /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /Repaid in.*up to 7/ }))
  expect(useCriteriaStore.getState().lastKnown.loan).toEqual({ repaid_in_max: 7, sector: 'Agriculture' })
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(useCriteriaStore.getState().lastKnown).toEqual(c)
})

it('removes only the selected summary line and previews the actual difference', async () => {
  useCriteriaStore.setState({ lastKnown: { ...freshCriteria(), loan: { repaid_in_max: 7, sector: 'Agriculture' } } })
  useLoanStore.setState({ filteredLoans: [loans[0]] })
  render(<MemoryRouter><HomeWithMatches /></MemoryRouter>)
  const summary = within(screen.getByRole('region', { name: 'Your search' }))
  expect(await summary.findByText('+2')).toBeInTheDocument()
  fireEvent.click(summary.getByRole('button', { name: /Remove.*Repaid in/ }))
  expect(useCriteriaStore.getState().lastKnown.loan).toEqual({ sector: 'Agriculture' })
})

it('compares all five results in display order with one click and keeps the manual choices separate', () => {
  useUtilsStore.setState({ compareLoans: true, showAllLoans: true })
  loans = [...loans, loan(4, 'Kenya', 13, 9), loan(5, 'Uganda', 14, 10), loan(6, 'Kenya', 15, 11)]
  const results = [loans[4], loans[1], loans[2], loans[0], loans[3]]
  useLoanStore.setState({ loans, filteredLoans: results, loanCount: loans.length })
  render(<MemoryRouter><Search /></MemoryRouter>)
  const compareAll = () => fireEvent.click(screen.getByRole('button', { name: 'Compare all' }))
  const dialog = () => within(screen.getByRole('dialog'))
  compareAll()
  expect(dialog().getAllByText(/^Borrower \d+$/).map(el => el.textContent))
    .toEqual(results.map(l => l.name))
  expect(dialog().queryByText('Borrower 6')).toBeNull()
  expect(useCompareStore.getState().selected.size).toBe(0)
  expect(useLoanStore.getState().basket).toHaveLength(0)
  fireEvent.click(dialog().getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByLabelText('Compare Borrower 5'))
  fireEvent.click(screen.getByLabelText('Compare Borrower 2'))
  compareAll()
  fireEvent.click(dialog().getAllByRole('button', { name: 'Remove' })[0])
  expect(dialog().queryByText('Borrower 5')).toBeNull()
  fireEvent.click(dialog().getByRole('button', { name: 'Close' }))
  expect([...useCompareStore.getState().selected.keys()]).toEqual([5, 2])
  compareAll()
  expect(dialog().getByText('Borrower 5')).toBeVisible()
})

it('switches at five displayed results, including a subset, and requires two to compare', () => {
  useUtilsStore.setState({ compareLoans: true, showAllLoans: true })
  loans = [...loans, loan(4, 'Kenya', 13, 9), loan(5, 'Uganda', 14, 10), loan(6, 'Kenya', 15, 11)]
  useLoanStore.setState({ loans, filteredLoans: loans, loanCount: loans.length })
  const criteria = freshCriteria()
  useCriteriaStore.setState({ lastKnown: criteria, lastSwitch: 'Farms', savedSearches: { Farms: criteria } })
  render(<MemoryRouter><Search /></MemoryRouter>)
  const all = () => screen.queryByRole('button', { name: 'Compare all' })
  expect(all()).toBeNull()
  expect(screen.getByRole('button', { name: /Compare.*0/ })).toBeDisabled()
  act(() => useMatchView.setState({ subset: { name: 'Farms', lender: '', criteria, group: 'new_posts', ids: new Set([3, 1]) } }))
  fireEvent.click(screen.getByRole('button', { name: 'Compare all' }))
  const table = within(screen.getByRole('dialog'))
  expect(table.getAllByRole('columnheader')).toHaveLength(3)
  expect(table.getByText('Borrower 1')).toBeVisible()
  expect(table.getByText('Borrower 3')).toBeVisible()
  fireEvent.click(table.getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: 'Show All' }))
  expect(all()).toBeNull()
  for (const count of [5, 4, 3, 2, 1, 0, 6]) {
    act(() => useLoanStore.setState({ filteredLoans: loans.slice(0, count) }))
    if (count > 5) expect(all()).toBeNull()
    else if (count < 2) expect(all()).toBeDisabled()
    else expect(all()).toBeEnabled()
  }
})

it('compares selected rows without opening a loan or adding anything', async () => {
  useUtilsStore.setState({ compareLoans: true, showAllLoans: true })
  render(<MemoryRouter><Search /></MemoryRouter>)
  fireEvent.click(await screen.findByLabelText('Compare Borrower 1'))
  fireEvent.click(screen.getByLabelText('Compare Borrower 3'))
  fireEvent.click(screen.getByRole('button', { name: /Compare.*2/ }))
  const table = within(screen.getByRole('dialog')).getByRole('table')
  expect(table).toHaveTextContent('Borrower 1')
  expect(table).toHaveTextContent('Borrower 3')
  expect(table).not.toHaveTextContent('Borrower 2')
  expect(table.querySelectorAll('.kl-different').length).toBeGreaterThan(0)
  expect(useLoanStore.getState().basket).toHaveLength(0)
})

it('offers replacements from the original search and changes the basket only on request', async () => {
  useCriteriaStore.setState({ lastKnown: { ...freshCriteria(), loan: { repaid_in_max: 8 } } })
  useLoanStore.getState().addToBasket(1)
  useCriteriaStore.setState({ lastKnown: freshCriteria() })
  loans[0].status = 'funded'
  useLoanStore.getState().adjustBasketAmountsToWhatsLeft()
  render(<MemoryRouter><Basket /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /Find a replacement/ }))
  const box = within(screen.getByRole('dialog'))
  expect(box.getByText('Borrower 2')).toBeInTheDocument()
  expect(box.queryByText('Borrower 3')).toBeNull()
  expect(useLoanStore.getState().basket).toHaveLength(0)
  fireEvent.click(box.getByRole('button', { name: /Lend/ }))
  expect(useLoanStore.getState().basket).toEqual([{ loan_id: 2, amount: 25 }])
})

it('keeps a stable prior visit on reload and never borrows another lender or search baseline', () => {
  const c = { ...freshCriteria(), loan: { repaid_in_max: 8 } }
  const first = { start: Date.now() - 7200000, seen: Date.now() - 3600000, previousEnd: null }
  const next = { start: Date.now(), seen: Date.now(), previousEnd: first.seen }
  expect(countVisitMatches({ a: c }, loans, 'first', first, []).get('a')?.newly_qualified).toBeNull()
  loans[2].kls_repaid_in = 8
  // An old loan absent from the first catalog has no evidence of a status change.
  const another = loan(4, 'Uganda', 11, 7)
  loans.push(another)
  for (let i = 0; i < 2; i++) {
    expect(countVisitMatches({ a: c }, loans, 'first', next, []).get('a')).toEqual({
      total: 4, new_posts: [], newly_qualified: [3],
    })
  }
  expect(countVisitMatches({ a: { ...c, loan: { repaid_in_max: 9 } } }, loans, 'first', next, []).get('a')?.newly_qualified).toBeNull()
  expect(countVisitMatches({ a: c }, loans, 'next', next, []).get('a')?.newly_qualified).toBeNull()
})

it('does not roll the last visit back when a previously hidden tab closes', () => {
  const old = currentVisit(Date.now() - 7200000)
  const recent = { start: Date.now() - 5000, seen: Date.now() - 4000, previousEnd: old.seen }
  localStorage.setItem(VISITS_KEY, JSON.stringify(recent))
  window.dispatchEvent(new Event('pagehide'))
  expect(JSON.parse(localStorage.getItem(VISITS_KEY)!)).toEqual(recent)
})

it('keeps the newer visit when an old tab refreshes in the background', () => {
  const saved = { a: { ...freshCriteria(), loan: { repaid_in_max: 8 } } }
  const old = { start: 1, seen: 2, previousEnd: null }
  const recent = { start: Date.now() - 5000, seen: Date.now() - 4000, previousEnd: old.seen }
  countVisitMatches(saved, loans, '', recent, [])
  loans[2].kls_repaid_in = 8
  countVisitMatches(saved, loans, '', old, [])
  const next = { start: Date.now(), seen: Date.now(), previousEnd: recent.seen }
  expect(countVisitMatches(saved, loans, '', next, []).get('a')?.newly_qualified).toEqual([3])
})

it('finds the closest fractional stop and respects the opposite end and result cap', () => {
  const c = { ...freshCriteria(), loan: { limit_results: 3 },
    partner: { direct: 'mfi', partner_risk_rating_min: 4.15, partner_risk_rating_max: 4.5 } }
  const count = (next: typeof c | ReturnType<typeof freshCriteria>) => {
    const min = Number(next.partner.partner_risk_rating_min ?? 0)
    const max = Number(next.partner.partner_risk_rating_max ?? 5)
    return Math.min(Number(next.loan.limit_results), [1, 3.5, 4.5, 5].filter(v => v >= min && v <= max).length)
  }
  const field = 'partner.partner_risk_rating'
  const results = [...searchChanges(c, [field], 1, {}, count, true)].filter(result => result?.kind === 'adjust')
  expect(results[0]?.change.criteria.partner).toMatchObject({ partner_risk_rating_max: 5, partner_risk_rating_min: 4.15 })
  const limited = { ...c, loan: { limit_results: 1 } }
  expect([...searchChanges(limited, [field], 1, {}, count, true)].some(r => r?.kind === 'adjust')).toBe(false)
})

it('uses current basket holdings and original rank for country and partner ties', () => {
  const existing = [{ id: 1, loan: loans[0], amount: 25 }]
  const basket = [{ loan_id: 1, amount: 25 }]
  for (const spread of ['country', 'partner'] as const) {
    const plan = basketPlan([...loans, loans[2]], basket, existing, 50, spread)
    expect(plan.map(row => row.id)).toEqual([3, 2])
  }
  expect(basketPlan(loans, basket, existing, 50, 'sort').map(r => r.id)).toEqual([2, 3])
})

it('requires a fresh click after a loan changes in place between preview and submission', () => {
  const close = vi.fn()
  render(<BulkAddModal onHide={close} />)
  loans[1].status = 'funded'
  fireEvent.click(screen.getByRole('button', { name: 'Add a bunch!' }))
  expect(close).not.toHaveBeenCalled()
  expect(useLoanStore.getState().basket).toHaveLength(0)
  expect(screen.getByRole('alert')).toHaveTextContent('The loans changed')
  expect(screen.queryByText('Borrower 2')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Add a bunch!' }))
  expect(useLoanStore.getState().basket.map(b => b.loan_id)).toEqual([1, 3])
})

it('keeps the search across a reload, but never offers replacements for a checkout or a deliberate removal', async () => {
  const state = useLoanStore.getState()
  state.batchAddToBasket(loans.map(l => ({ loan_id: l.id, amount: 25 })))
  await useLoanStore.persist.rehydrate()
  const [source] = useLoanStore.getState().sources
  expect(source.loans).toHaveLength(3)
  expect(closestLoans(source.loans[0], [loans[2], loans[1]], new Set()).map(l => l.id)).toEqual([2, 3])
  expect(closestLoans(source.loans[0], loans, new Set([2])).map(l => l.id)).toEqual([3])
  state.removeFromBasket(1)
  state.beginCheckout([2])
  state.closeBasketLoan(2)
  state.closeBasketLoan(3)
  const updated = useLoanStore.getState()
  expect(updated.sources.flatMap(s => s.loans)).toMatchObject([{ id: 3, removed: true }])
  expect(updated.basket).toHaveLength(0)
  updated.removeFromBasket(3)
  expect(useLoanStore.getState().sources).toHaveLength(0)
})
