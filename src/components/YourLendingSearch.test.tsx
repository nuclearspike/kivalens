// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { SliceChart } from './YourLending'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { getKivaLoans } from '../api/kiva'
import type { BalancerSlice } from '../stores/criteriaStore'
import type { LendingBreakdown } from '../lib/lendingBreakdown'
import type { KivaLoan, Partner } from '../types'

/**
 * Paul, 2026-12-15, asked whether the Your Lending bars should also open Search: "Yes,
 * add it". A bar counts the lender's past loans of one kind; choosing it offers
 * today's fundraising loans of that kind on Search, numbered by what Search finds.
 *
 * The real search engine runs over this test's loans, so "the number Search shows" is
 * what the search itself finds, not a mock's answer.
 */

const partner = (id: number, name: string, countries: Array<[string, string, string]>): Partner =>
  ({
    id,
    name,
    status: 'active',
    countries: countries.map(([iso_code, countryName, region]) => ({ iso_code, name: countryName, region })),
    start_date: '2015-01-01',
  }) as unknown as Partner

const CONSERVA = partner(655, 'Conserva', [['MX', 'Mexico', 'Central America']])
const EAST_AFRICA = partner(701, 'East Africa Partner', [
  ['KE', 'Kenya', 'Africa'],
  ['UG', 'Uganda', 'Africa'],
])

let nextId = 1
const loan = (partnerId: number | null, sector: string, [code, country]: [string, string], women: number, funded = 0): KivaLoan =>
  ({
    id: nextId++,
    name: `Borrower ${nextId}`,
    status: 'fundraising',
    partner_id: partnerId,
    sector,
    activity: sector === 'Food' ? 'Fruits & Vegetables' : 'General Store',
    loan_amount: 1000,
    funded_amount: funded,
    kl_percent_women: women,
    location: { country_code: code, country },
  }) as unknown as KivaLoan

const MX: [string, string] = ['MX', 'Mexico']
const KE: [string, string] = ['KE', 'Kenya']
const UG: [string, string] = ['UG', 'Uganda']
const US: [string, string] = ['US', 'United States']

const LENT = loan(701, 'Food', KE, 100)
const LOANS = [
  loan(655, 'Food', MX, 100),
  loan(655, 'Food', MX, 0),
  loan(701, 'Food', KE, 100),
  loan(701, 'Retail', UG, 200 / 3),
  // As many women as men: Kiva's Unspecified, in neither gender's search.
  loan(701, 'Food', KE, 50),
  loan(null, 'Retail', US, 0),
  // Already lent to: Search hides it, and so does the count.
  LENT,
  // Fully funded though Kiva still lists it as fundraising: no search shows it.
  loan(655, 'Food', MX, 100, 1000),
]

/** A lender's past loans as Kiva's SuperGraph answers for each chart. */
const slice = (id: string, name: string | null, value: number): BalancerSlice => ({ id, name, value, percent: value * 10 })
const SLICES: Record<LendingBreakdown, BalancerSlice[]> = {
  sector: [slice('12', 'Food', 6), slice('7', 'Retail', 1), slice('6', 'Health', 1)],
  activity: [slice('169', 'Fruits & Vegetables', 5)],
  country: [slice('2', 'Kenya', 4), slice('1', 'Mexico', 3), slice('999', 'Atlantis', 1)],
  region: [slice('Africa', 'Africa', 4), slice('Lemuria', 'Lemuria', 1)],
  gender: [slice('female', 'Female', 7), slice('male', 'Male', 2), slice('unspecified', 'Unspecified', 1)],
  partner: [slice('-1', null, 3), slice('701', 'East Africa Partner', 2)],
}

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
const savedFetch = useCriteriaStore.getState().fetchBalancerData

function Address() {
  const { pathname } = useLocation()
  return <div data-testid="address">{pathname}</div>
}

const titles: Record<LendingBreakdown, string> = {
  sector: 'By Sector',
  country: 'By Country',
  activity: 'By Activity',
  region: 'By Region',
  gender: 'By Gender',
  partner: 'By Field Partner',
}

async function open(sliceBy: LendingBreakdown) {
  render(
    <MemoryRouter initialEntries={['/stats']}>
      <Address />
      <Routes>
        <Route path="/stats" element={<SliceChart sliceBy={sliceBy} label={titles[sliceBy]} />} />
        <Route path="/search" element={<div>the search page</div>} />
      </Routes>
    </MemoryRouter>,
  )
  await screen.findByRole('list', { name: titles[sliceBy] })
}

const chart = (sliceBy: LendingBreakdown) => screen.getByRole('list', { name: titles[sliceBy] })
const bar = (sliceBy: LendingBreakdown, name: string) => within(chart(sliceBy)).getByRole('button', { name: new RegExp(`^${name}:`) })
/** Opens a bar's menu and gives its one action. */
async function action(sliceBy: LendingBreakdown, name: string) {
  fireEvent.click(bar(sliceBy, name))
  return screen.findByRole('menuitem')
}
/** What Search would show for the search now in force: the real filter, every loan. */
const searchCount = () => kl.filter(useCriteriaStore.getState().lastKnown, false).length

beforeEach(() => {
  kl.partnersFromKiva = []
  kl.processPartners([CONSERVA, EAST_AFRICA])
  kl.loansFromKiva = LOANS
  kl.isReadyFlag = true
  kl.lenderId = 'examplelender'
  kl.lenderLoans = { examplelender: [LENT.id] }
  useLoanStore.setState({ loans: LOANS, downloading: false, lenderLoansLoading: false })
  useUtilsStore.setState({ lenderId: 'examplelender' })
  useCriteriaStore.setState({
    fetchBalancerData: vi.fn(async (sliceBy: string) => ({ slices: SLICES[sliceBy as LendingBreakdown], total_sum: 10 })),
  } as never)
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
  useCriteriaStore.setState({ fetchBalancerData: savedFetch })
  useCriteriaStore.getState().setCriteria(savedCriteria)
})

describe('a Your Lending bar offers today’s loans of its kind on Search', () => {
  it('opens one action, with the bar’s figures above it and the number Search finds in a badge', async () => {
    await open('sector')
    const item = await action('sector', 'Food')
    expect(screen.getByRole('menu', { name: 'Food' })).toHaveTextContent('Food: 6 loans (60.0%)')
    expect(item).toHaveTextContent('Show Food loans in Search')
    // 4 fundraising Food loans: not the one already lent to, not the fully funded one.
    expect(item).toHaveAccessibleName('Show Food loans in Search: 4 fundraising loans')
    expect(within(item).getByText('4')).toHaveClass('badge')
    await waitFor(() => expect(item).toHaveFocus())
  })

  it('choosing it opens Search with only that kind, from Reset, and Search finds the badge’s number', async () => {
    await open('sector')
    fireEvent.click(await action('sector', 'Food'))
    expect(screen.getByTestId('address')).toHaveTextContent('/search')
    const { loan, partner, portfolio } = useCriteriaStore.getState().lastKnown
    expect(loan).toEqual({ name: '', use: '', sector: 'Food' })
    expect(partner).toEqual({ direct: 'both' })
    expect(portfolio.exclude_portfolio_loans).toBe('true')
    expect(searchCount()).toBe(4)
  })

  it('every chart’s bars search for their own kind, each finding its badge’s number', async () => {
    const cases: Array<[LendingBreakdown, string, string, Record<string, unknown>, Record<string, unknown>, number]> = [
      ['sector', 'Retail', 'Show Retail loans in Search', { sector: 'Retail' }, { direct: 'both' }, 2],
      ['activity', 'Fruits & Vegetables', 'Show loans for Fruits & Vegetables in Search', { activity: 'Fruits & Vegetables' }, { direct: 'both' }, 4],
      ['country', 'Kenya', 'Show Kenya loans in Search', { country_code: 'KE' }, { direct: 'both' }, 2],
      // A region is every country its partners list in it, as the region balancer reads it.
      ['region', 'Africa', 'Show loans in the Africa region in Search', { country_code: 'KE,UG' }, { direct: 'both' }, 3],
      // Most borrowers women: 51% and up. As many women as men is in neither.
      ['gender', 'Female', 'Show loans to women in Search', { percent_female_min: 51 }, { direct: 'both' }, 3],
      ['gender', 'Male', 'Show loans to men in Search', { percent_female_max: 49 }, { direct: 'both' }, 2],
      ['partner', 'East Africa Partner', 'Show loans through East Africa Partner in Search', {}, { direct: 'mfi', partners: '701' }, 3],
      ['partner', 'Direct loans \\(no field partner\\)', 'Show direct loans in Search', {}, { direct: 'direct' }, 1],
    ]
    for (const [sliceBy, name, words, loanCriteria, partnerCriteria, count] of cases) {
      await open(sliceBy)
      const item = await action(sliceBy, name)
      expect(item).toHaveTextContent(words)
      expect(within(item).getByText(String(count))).toHaveClass('badge')
      fireEvent.click(item)
      expect(screen.getByTestId('address')).toHaveTextContent('/search')
      const { loan, partner } = useCriteriaStore.getState().lastKnown
      expect({ sliceBy, name, loan, partner }).toEqual({ sliceBy, name, loan: { name: '', use: '', ...loanCriteria }, partner: partnerCriteria })
      expect({ sliceBy, name, found: searchCount() }).toEqual({ sliceBy, name, found: count })
      cleanup()
    }
  })

  it('a bar no search can single out is drawn, named by its figures, and offers nothing', async () => {
    for (const [sliceBy, name, figures] of [
      ['gender', 'Unspecified', 'Unspecified: 1 loan (10.0%)'],
      ['region', 'Lemuria', 'Lemuria: 1 loan (10.0%)'],
      ['country', 'Atlantis', 'Atlantis: 1 loan (10.0%)'],
    ] as const) {
      await open(sliceBy)
      expect(within(chart(sliceBy)).queryByRole('button', { name: new RegExp(`^${name}`) })).toBeNull()
      const picture = within(chart(sliceBy)).getByRole('img', { name: figures })
      expect(picture).toHaveAttribute('title', figures)
      cleanup()
    }
  })

  it('a kind with no fundraising loans today still opens Search, its zero badge grey rather than green', async () => {
    await open('sector')
    const item = await action('sector', 'Health')
    expect(item).toHaveAccessibleName('Show Health loans in Search: 0 fundraising loans')
    expect(within(item).getByText('0')).toHaveClass('badge', 'bg-secondary')
    fireEvent.keyDown(item, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    expect(within(await action('sector', 'Food')).getByText('4')).toHaveClass('bg-success')
  })

  it('names one past loan as one loan', async () => {
    await open('sector')
    expect(bar('sector', 'Retail')).toHaveAccessibleName('Retail: 1 loan (10.0%)')
  })

  it('before the loans have loaded, still opens the search, without a number it cannot know', async () => {
    kl.isReadyFlag = false
    await open('sector')
    const item = await action('sector', 'Food')
    expect(item.querySelector('.badge')).toBeNull()
    expect(item).toHaveAccessibleName('Show Food loans in Search')
    fireEvent.click(item)
    expect(useCriteriaStore.getState().lastKnown.loan).toEqual({ name: '', use: '', sector: 'Food' })
  })

  it('Esc closes the action and leaves the lender on the bar', async () => {
    await open('gender')
    await action('gender', 'Female')
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    })
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    expect(bar('gender', 'Female')).toHaveFocus()
    expect(screen.getByTestId('address')).toHaveTextContent('/stats')
  })
})
