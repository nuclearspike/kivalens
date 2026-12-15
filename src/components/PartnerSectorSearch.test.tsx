// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import PartnerDetail from './PartnerDetail'
import { useCriteriaStore, useLoanStore } from '../stores'
import { getKivaLoans } from '../api/kiva'
import type { KivaLoan, Partner } from '../types'

/**
 * Paul, 2026-12-15: "instead of clicking a graph and it's selecting all elements of
 * the graph, that when you click a graph element on a partner, that if I were to
 * select on the services in the graph shown, it would offer me the option to go to
 * search where I'm selected to that partner, but for that sector."
 *
 * The real search engine runs over this test's loans, so "the number Search shows"
 * is what the search itself finds, not a mock's answer.
 */

const partner = (id: number, name: string): Partner =>
  ({ id, name, status: 'active', countries: [], kl_regions: [], start_date: '2015-01-01' }) as unknown as Partner

const CONSERVA = partner(655, 'Conserva')
const OTHER = partner(700, 'Other Partner')

let nextId = 1
const loan = (partnerId: number, sector: string, funded = 0): KivaLoan =>
  ({
    id: nextId++,
    name: `Borrower ${nextId}`,
    status: 'fundraising',
    partner_id: partnerId,
    sector,
    loan_amount: 1000,
    funded_amount: funded,
    location: { country_code: 'MX', country: 'Mexico' },
  }) as unknown as KivaLoan

// Conserva: Food 3, Services 2, Retail 1, and a Food loan Kiva still lists as
// fundraising though it is fully funded, which no search shows. The other partner's
// loans are in no bar of Conserva's.
const FOOD = [loan(655, 'Food'), loan(655, 'Food'), loan(655, 'Food')]
const SERVICES = [loan(655, 'Services'), loan(655, 'Services')]
const RETAIL = [loan(655, 'Retail')]
const FULLY_FUNDED = loan(655, 'Food', 1000)
const ELSEWHERE = [loan(700, 'Services'), loan(700, 'Services'), loan(700, 'Food')]
const LOANS = [...FOOD, ...SERVICES, ...RETAIL, FULLY_FUNDED, ...ELSEWHERE]

const kl = getKivaLoans()
const saved = {
  ready: kl.isReadyFlag,
  loans: kl.loansFromKiva,
  partners: kl.partnersFromKiva,
  active: kl.activePartners,
  lenderId: kl.lenderId,
  lenderLoans: kl.lenderLoans,
}
const savedCriteria = useCriteriaStore.getState().lastKnown

function Address() {
  const { pathname } = useLocation()
  return <div data-testid="address">{pathname}</div>
}

const open = () =>
  render(
    <MemoryRouter initialEntries={['/partners/655']}>
      <Address />
      <Routes>
        <Route path="/partners/655" element={<PartnerDetail partner={CONSERVA} />} />
        <Route path="/search" element={<div>the search page</div>} />
      </Routes>
    </MemoryRouter>,
  )

const chart = () => screen.getByRole('list', { name: 'Fundraising Loans by Sector' })
const bar = (name: string) => within(chart()).getByRole('button', { name: new RegExp(`^${name}:`) })
/** What Search would show for the search now in force: the real filter, every loan. */
const searchCount = () => kl.filter(useCriteriaStore.getState().lastKnown, false).length

beforeEach(() => {
  kl.partnersFromKiva = []
  kl.processPartners([CONSERVA, OTHER])
  kl.loansFromKiva = LOANS
  kl.isReadyFlag = true
  kl.lenderId = undefined as unknown as string
  kl.lenderLoans = {}
  useLoanStore.setState({ loans: LOANS, downloading: false, lenderLoansLoading: false })
})

afterEach(() => {
  cleanup()
  kl.isReadyFlag = saved.ready
  kl.loansFromKiva = saved.loans
  kl.partnersFromKiva = saved.partners
  kl.activePartners = saved.active
  kl.lenderId = saved.lenderId
  kl.lenderLoans = saved.lenderLoans
  useLoanStore.setState({ loans: [], downloading: false, lenderLoansLoading: false })
  useCriteriaStore.getState().setCriteria(savedCriteria)
})

describe('a partner’s sector chart: one bar offers that sector’s loans on Search', () => {
  it('draws a button for each sector, most first, numbered by what this partner’s search finds', () => {
    open()
    const bars = within(chart()).getAllByRole('button')
    // Food is 3, not 4: the fully funded loan is in no search.
    expect(bars.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Food: 3 fundraising loans',
      'Services: 2 fundraising loans',
      'Retail: 1 fundraising loan',
    ])
    expect(bars.every((b) => b.getAttribute('aria-haspopup') === 'menu')).toBe(true)
    // Each bar shows its number; none waits for a hover.
    expect(within(bar('Food')).getByText('3')).toBeInTheDocument()
    // The count over the page is the same search's: Show loans gives these 6.
    expect(screen.getByText('6 fundraising loans')).toBeInTheDocument()
  })

  it('offers one action when a bar is chosen, and moves focus to it', async () => {
    open()
    fireEvent.click(bar('Services'))
    expect(bar('Services')).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: 'Services' })
    const items = within(menu).getAllByRole('menuitem')
    expect(items).toHaveLength(1)
    expect(items[0]).toHaveTextContent('Show this partner’s Services loans in Search')
    // The number it opens, as a badge.
    expect(within(items[0]).getByText('2')).toHaveClass('badge')
    await waitFor(() => expect(items[0]).toHaveFocus())
  })

  it('opens Search on only this partner and only that sector, in MFI Only, finding the bar’s number', () => {
    open()
    fireEvent.click(bar('Services'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Show this partner’s Services loans in Search/ }))
    expect(screen.getByTestId('address')).toHaveTextContent('/search')
    const now = useCriteriaStore.getState().lastKnown
    // Reset, then the partner and the sector: nothing left from the search before.
    expect(now.loan).toEqual({ name: '', use: '', sector: 'Services' })
    expect(now.partner).toEqual({ direct: 'mfi', partners: '655' })
    expect(now.portfolio).toMatchObject({ exclude_portfolio_loans: 'true' })
    // The other partner's two Services loans are not in it.
    expect(searchCount()).toBe(2)
  })

  it('gives every bar the number its own search then shows', () => {
    open()
    for (const [name, count] of [['Food', 3], ['Services', 2], ['Retail', 1]] as const) {
      fireEvent.click(bar(name))
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`Show this partner’s ${name} loans`) }))
      expect(searchCount()).toBe(count)
      cleanup()
      open()
    }
  })

  it('leaves out the loans the lender already lent to, as Search does', () => {
    kl.lenderId = 'lender'
    kl.lenderLoans = { lender: [SERVICES[0].id] }
    open()
    expect(bar('Services')).toHaveAccessibleName('Services: 1 fundraising loan')
    fireEvent.click(bar('Services'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Services loans in Search/ }))
    expect(searchCount()).toBe(1)
  })

  it('closes on Escape and gives focus back to the bar it came from', async () => {
    open()
    fireEvent.click(bar('Food'))
    await waitFor(() => expect(screen.getByRole('menuitem')).toHaveFocus())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(bar('Food')).toHaveFocus()
    expect(bar('Food')).toHaveAttribute('aria-expanded', 'false')
  })

  it('draws a loan Kiva sent without a sector, and offers no search for it', () => {
    const noSector = { ...loan(655, ''), sector: undefined } as unknown as KivaLoan
    kl.loansFromKiva = [...LOANS, noSector]
    useLoanStore.setState({ loans: kl.loansFromKiva })
    open()
    expect(within(chart()).getByRole('img', { name: 'Unknown: 1 fundraising loan' })).toBeInTheDocument()
    expect(within(chart()).getAllByRole('button')).toHaveLength(3)
    expect(screen.getByText('7 fundraising loans')).toBeInTheDocument()
  })

  it('is not one focusable drawing that a click selects whole', () => {
    open()
    // The chart library's surface was one role="application" target with no bar of its own.
    expect(screen.queryByRole('application')).toBeNull()
    expect(within(chart()).getAllByRole('listitem')).toHaveLength(3)
  })

  it('Show loans still opens the partner’s loans in every sector', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Show Loans' }))
    const now = useCriteriaStore.getState().lastKnown
    expect(now.loan).toEqual({ name: '', use: '' })
    expect(now.partner).toEqual({ direct: 'mfi', partners: '655' })
    expect(searchCount()).toBe(6)
  })
})
