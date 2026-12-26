// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { drawerKey } from '../lib/drawerLayout'
import { getKivaLoans } from '../api/kiva'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import type { Criteria, KivaLoan } from '../types'
import Loan from './Loan'

/**
 * A loan's "Matches Saved Searches" names a search that balances by the lender's portfolio
 * only once the lender's own figures for it are on hand: without them the balancer applies
 * nothing, and "Countries I Don't Have" would claim a loan from a country the lender has.
 * The page names it when the figures arrive (loanStore.balancerDataVersion), with no other
 * change to bring it round.
 */

const kl = getKivaLoans()
const original = { indexedLoans: kl.indexedLoans, fetchDescrAndRepayments: kl.fetchDescrAndRepayments }
const initialCriteria = useCriteriaStore.getState()

afterEach(() => {
  cleanup()
  localStorage.removeItem(drawerKey('details'))
  vi.restoreAllMocks()
  Object.assign(kl, original)
  useLoanStore.setState({ loans: [], filteredLoans: [], basket: [] })
  useCriteriaStore.setState(initialCriteria, true)
  useUtilsStore.setState({ lenderId: '' })
})

const search = (portfolio: Record<string, unknown> = {}) => ({ loan: {}, partner: {}, portfolio }) as unknown as Criteria

describe('the saved searches a loan matches', () => {
  it('name a balanced search once the lender’s figures arrive, and only if the loan is one it shows', async () => {
    const loan = {
      id: 77, name: 'Matching fixture', status: 'fundraising', partner_id: null,
      sector: 'Retail', activity: 'Retail', use: 'Business supplies',
      location: { country: 'Kenya', country_code: 'KE' }, image: { id: 1 }, borrowers: [],
      terms: { repayment_interval: 'Monthly' }, loan_amount: 500, funded_amount: 0, basket_amount: 0, kl_still_needed: 500,
      kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_percent_funded: 0,
      kl_name_arr: [], kls_use_or_descr_arr: [], posted_date: '2026-06-01',
    } as unknown as KivaLoan
    kl.indexedLoans = { 77: loan }
    kl.fetchDescrAndRepayments = vi.fn(async () => {}) as typeof kl.fetchDescrAndRepayments
    vi.spyOn(kl, 'isReady').mockReturnValue(true)
    let countries: { id: string; name: string; value: number; percent: number }[] | null = null
    vi.spyOn(kl, 'balancerSlices').mockImplementation((slice) => (slice === 'country' ? countries : null))
    useLoanStore.setState({ loans: [loan], filteredLoans: [loan], downloading: false })
    useUtilsStore.setState({ lenderId: 'somelender' })
    useCriteriaStore.setState({
      savedSearches: {
        everything: search(),
        new_countries: search({ pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } }),
      },
    } as never)

    render(
      <I18nProvider>
        <MemoryRouter initialEntries={['/loans/77']}>
          <Routes><Route path="/loans/:id" element={<Loan />} /></Routes>
        </MemoryRouter>
      </I18nProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Detailed' }))
    const matches = () => screen.getByText('Matches Saved Searches').nextElementSibling?.textContent ?? ''
    expect(matches()).toMatch(/everything/)
    expect(matches()).not.toMatch(/new_countries/)

    // The lender's figures arrive without Kenya: the search shows this loan.
    countries = [{ id: 'PE', name: 'Peru', value: 2, percent: 100 }]
    act(() => useLoanStore.setState((s) => ({ balancerDataVersion: s.balancerDataVersion + 1 })))
    expect(matches()).toMatch(/new_countries/)

    // Read again with Kenya in them: it no longer does.
    countries = [{ id: 'KE', name: 'Kenya', value: 2, percent: 100 }]
    act(() => useLoanStore.setState((s) => ({ balancerDataVersion: s.balancerDataVersion + 1 })))
    expect(matches()).not.toMatch(/new_countries/)
  })
})
