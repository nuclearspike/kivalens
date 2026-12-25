// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { filterLoans, matchingLoans } from '../../server/loanFilter.mjs'
import type { Criteria } from '../types'

/**
 * The criteria panel with result caps, on a stand-in catalog run by the real search
 * engine: a dropdown's counts and a range slider's hint say what choosing returns,
 * as the list under "Limit to 1 per Country" would show it (Codex, 2026-12-08,
 * finding 10: with Newest and one loan per country the sector dropdown had no
 * Agriculture count although choosing Agriculture returned one loan, and the range
 * hint counted the loans that match, not the ones the list keeps).
 */

const kiva = vi.hoisted(() => ({ kl: null as unknown }))
vi.mock('../api/kiva', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/kiva')>()),
  getKivaLoans: () => kiva.kl,
}))

import { CriteriaTabs } from './CriteriaTabs'
import { Search as SearchPage } from './Search'
import { useCriteriaStore, useLoanStore } from '../stores'

const mkLoan = (o: Record<string, unknown>) => ({
  status: 'fundraising', funded_amount: 0, loan_amount: 1000,
  location: { country_code: 'KE', country: 'Kenya' }, terms: { repayment_interval: 'Monthly' },
  kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_still_needed: 500,
  kl_percent_funded: 50, kl_name_arr: [], kls_use_or_descr_arr: [], posted_date: '2026-06-01',
  name: 'Ana', image: { id: 1 }, ...o,
})
const KE = { country_code: 'KE', country: 'Kenya' }
const PH = { country_code: 'PH', country: 'Philippines' }
const UG = { country_code: 'UG', country: 'Uganda' }
// Newest first, one per country keeps 2 (Retail, Kenya), 4 (Food, Philippines) and 6
// (Food, Uganda): no Agriculture loan, though choosing Agriculture keeps loan 1.
const loans = [
  mkLoan({ id: 1, sector: 'Agriculture', location: KE, kl_newest_sort: 1, loan_amount: 300 }),
  mkLoan({ id: 2, sector: 'Retail', location: KE, kl_newest_sort: 9, loan_amount: 700 }),
  mkLoan({ id: 3, sector: 'Retail', location: PH, kl_newest_sort: 2, loan_amount: 1200, borrower_count: 2 }),
  mkLoan({ id: 4, sector: 'Food', location: PH, kl_newest_sort: 8, loan_amount: 2500, borrower_count: 2 }),
  mkLoan({ id: 5, sector: 'Food', location: UG, kl_newest_sort: 3, loan_amount: 4000, borrower_count: 2 }),
  mkLoan({ id: 6, sector: 'Food', location: UG, kl_newest_sort: 7, loan_amount: 900, borrower_count: 2 }),
  mkLoan({ id: 7, sector: 'Retail', location: UG, kl_newest_sort: 5, loan_amount: 650, borrower_count: 2 }),
]
const ctx = { loans, activePartners: [], atheistListProcessed: false, balancerSlices: () => null }
kiva.kl = {
  isReady: () => true,
  filter: (c: Partial<Criteria>) => filterLoans(c, ctx),
  matching: (c: Partial<Criteria>) => matchingLoans(c, ctx),
  filterContext: () => ctx,
  balancerPending: () => false,
  balancerSettled: () => true,
  balancerExpiresAt: () => null,
  balancerRefused: () => false,
  catalogFailed: false,
  onNotify: () => () => {},
  activePartners: [],
  atheistListProcessed: false,
  get loansFromKiva() {
    return ctx.loans
  },
}

const onePerCountry = {
  loan: { sort: 'newest', limit_to: { enabled: true, count: 1, limit_by: 'Country' } },
  partner: { direct: 'both' },
  portfolio: {},
} as unknown as Criteria
const shown = (loan: Record<string, unknown>) =>
  filterLoans({ ...onePerCountry, loan: { ...onePerCountry.loan, ...loan } }, ctx).length

function Search() {
  return (
    <I18nProvider>
      <MemoryRouter>
        <CriteriaTabs />
      </MemoryRouter>
    </I18nProvider>
  )
}

const row = (key: string) => document.querySelector(`[data-aikl="crit-${key}"]`) as HTMLElement

/** Opens a dropdown and reads each option's count by its label ('' for none). */
function openCounts(key: string): Record<string, string> {
  const input = within(row(key)).getByRole('combobox')
  fireEvent.focus(input)
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  const counts: Record<string, string> = {}
  for (const option of document.querySelectorAll('.Select__option')) {
    const count = option.querySelector('.kl-opt-count')?.textContent ?? ''
    counts[(option.textContent ?? '').slice(0, (option.textContent ?? '').length - count.length)] = count
  }
  return counts
}

beforeEach(() => {
  vi.useFakeTimers()
  useCriteriaStore.getState().setCriteria(onePerCountry)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('criteria panel counts under "Limit to 1 per Country"', () => {
  it('the sector dropdown counts what choosing each sector returns, and says the cap applies', () => {
    render(<Search />)
    // The list itself: one loan per country, none of them Agriculture.
    expect(useLoanStore.getState().filteredLoans?.map((l) => l.id)).toEqual([2, 4, 6])
    const counts = openCounts('sector')
    expect(shown({ sector: 'Agriculture' })).toBe(1)
    expect(counts.Agriculture).toBe('1')
    expect(counts.Retail).toBe(String(shown({ sector: 'Retail' }))) // 3: one in each country
    expect(counts.Food).toBe(String(shown({ sector: 'Food' }))) // 2: Philippines and Uganda
    expect(document.querySelector('.kl-opt-note')).toHaveTextContent('Counts apply Limit to 1 per Country, as the results do')
  })

  it('a range hint says the loans the range returns, of those that match, and names the cap', () => {
    render(<Search />)
    // The histograms (and the bars' counts) arrive after the list is painted.
    act(() => vi.advanceTimersByTime(250))
    const [low] = within(row('loan_amount')).getAllByRole('slider')
    // The low handle moves one stop up from no limit, to $25: every loan matches.
    act(() => {
      fireEvent.keyDown(low, { key: 'ArrowRight', keyCode: 39 })
    })
    const tip = document.querySelector('.kl-range-tip') as HTMLElement
    expect(tip).not.toBeNull()
    const total = tip.querySelector('.kl-range-tip-total') as HTMLElement
    expect(shown({ loan_amount_min: 25 })).toBe(3)
    expect(total).toHaveTextContent(/: 3 of 7 loans$/)
    expect(tip.querySelector('.kl-range-tip-note')).toHaveTextContent('Limit to 1 per Country')
  })

  it("the bar under a moving handle says what choosing that bar returns", () => {
    render(<Search />)
    act(() => vi.advanceTimersByTime(250))
    fireEvent.click(within(document.body).getByRole('button', { name: /More criteria/ }))
    const [low] = within(row('borrower_count')).getAllByRole('slider')
    act(() => {
      fireEvent.keyDown(low, { key: 'ArrowRight', keyCode: 39 })
    })
    const lines = [...document.querySelectorAll('.kl-range-tip > div')].map((line) => line.textContent)
    // Five loans have 2 borrowers, in two countries: choosing 2 borrowers returns 2.
    expect(shown({ borrower_count_min: 2, borrower_count_max: 2 })).toBe(2)
    expect(lines).toEqual(['2 borrowers: 2 of 5 loans', '≥ 2 borrowers: 2 of 5 loans', 'Limit to 1 per Country'])
  })

  it('the count under the results says how many matching loans the cap leaves out', () => {
    // The result list measures its box; jsdom has no layout to observe.
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    render(
      <I18nProvider>
        <MemoryRouter initialEntries={['/search']}>
          <SearchPage />
        </MemoryRouter>
      </I18nProvider>,
    )
    act(() => vi.advanceTimersByTime(250))
    expect(document.querySelector('.loan-count-bar')).toHaveTextContent('Showing 3 of 7')
    expect(document.querySelector('.kl-count-gaps')).toHaveTextContent('4 more matching loans not shown (Limit to 1 per Country)')
  })

  it('a count the cap does not reduce reads as it always has, with no note', () => {
    useCriteriaStore.getState().setCriteria({ ...onePerCountry, loan: { sort: 'newest' } } as Criteria)
    render(<Search />)
    act(() => vi.advanceTimersByTime(250))
    const counts = openCounts('sector')
    expect(counts).toMatchObject({ Agriculture: '1', Retail: '3', Food: '3' })
    expect(document.querySelector('.kl-opt-note')).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    const [low] = within(row('loan_amount')).getAllByRole('slider')
    act(() => {
      fireEvent.keyDown(low, { key: 'ArrowRight', keyCode: 39 })
    })
    expect(document.querySelector('.kl-range-tip-total')).toHaveTextContent(/: 7 loans$/)
    expect(document.querySelector('.kl-range-tip-note')).toBeNull()
  })
})
