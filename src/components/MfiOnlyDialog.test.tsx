// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { filterLoans } from '../../server/loanFilter.mjs'
import type { Criteria } from '../types'

/**
 * The dialog that offers MFI Only, mounted with the criteria panel and the dialog host,
 * on a stand-in catalog run by the real search engine: what it counts is the list the
 * lender sees, counts that wait for data fill in when it arrives, and yes switches.
 */

const kiva = vi.hoisted(() => ({ kl: null as unknown }))
vi.mock('../api/kiva', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/kiva')>()),
  getKivaLoans: () => kiva.kl,
}))

import { CriteriaTabs, PortfolioCriteriaPanel } from './CriteriaTabs'
import DialogHost from './DialogHost'
import { useCriteriaStore, useLoanStore } from '../stores'
import { useDialogStore } from '../lib/dialog'

const mkLoan = (o: Record<string, unknown>) => ({
  status: 'fundraising', funded_amount: 0, loan_amount: 1000,
  location: { country_code: 'KE', country: 'Kenya' }, terms: { repayment_interval: 'Monthly' },
  kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_still_needed: 500,
  kl_percent_funded: 50, kl_name_arr: ['ANA'], kls_use_or_descr_arr: [], kl_newest_sort: 0,
  posted_date: '2026-06-01', ...o,
})
const partners = [
  { id: 10, name: 'Ten', status: 'active', rating: 5, default_rate: 1, kl_regions: ['af'], kl_sp: [1], countries: [{ iso_code: 'KE' }] },
  { id: 20, name: 'Twenty', status: 'active', rating: 2, default_rate: 9, kl_regions: ['as'], kl_sp: [], countries: [{ iso_code: 'PH' }] },
]
const loans = [
  mkLoan({ id: 1, partner_id: 10 }),
  mkLoan({ id: 2, partner_id: 10 }),
  mkLoan({ id: 3, partner_id: 20 }),
  mkLoan({ id: 4, partner_id: null }),
  mkLoan({ id: 5, partner_id: null, kl_name_arr: ['BOB'] }),
]
const ctx = { loans, activePartners: partners, atheistListProcessed: false, balancerSlices: () => null }
let ready = true
kiva.kl = {
  isReady: () => ready,
  filter: (c: Partial<Criteria>) => (ready ? filterLoans(c, ctx) : []),
  filterContext: () => ctx,
  balancerPending: () => false,
  activePartners: partners,
  atheistListProcessed: false,
  loansFromKiva: loans,
}

const both = { loan: {}, partner: { direct: 'both' }, portfolio: {} } as Criteria
const shownIds = () => (useLoanStore.getState().filteredLoans ?? []).map((l) => l.id)
const greyedPartnerSection = () => screen.getByRole('button', { name: /Partner filters describe a loan’s field partner/ })
const settle = () => act(async () => {})

function Search() {
  return (
    <I18nProvider>
      <MemoryRouter>
        <CriteriaTabs />
        <DialogHost />
      </MemoryRouter>
    </I18nProvider>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  ready = true
  useCriteriaStore.getState().setCriteria(both)
})
afterEach(() => {
  cleanup()
  // A dialog left open by a test would be the next test's open dialog.
  useDialogStore.setState({ current: null, queue: [] })
  vi.useRealTimers()
})

describe('the MFI Only dialog in the search panel', () => {
  it('counts the search the lender set, and the list behind it shows that search', async () => {
    render(<Search />)
    expect(shownIds()).toHaveLength(5)
    // The name field waits 300 ms, then the panel waits 300 ms more before the list follows.
    fireEvent.change(screen.getAllByRole('textbox')[1], { target: { value: 'Bob' } })
    act(() => vi.advanceTimersByTime(300))
    expect(shownIds()).toHaveLength(5)
    // Within the panel's wait, the lender reaches for a partner filter.
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.getByText(/Switching to MFI Only would remove 1 Direct loan from your results\./)).toBeInTheDocument()
    expect(shownIds()).toEqual([5])
  })

  it('fills in the counts when the loans arrive while it is open, and yes switches to MFI Only', async () => {
    ready = false
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.getByText(/Counting what switching to MFI Only would change…/)).toBeInTheDocument()

    ready = true
    act(() => useLoanStore.setState((s) => ({ balancerDataVersion: s.balancerDataVersion + 1 })))
    expect(
      screen.getByText(/Switching to MFI Only would remove 2 Direct loans from your results\. That would leave 3 MFI loans\./),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Counting what switching/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Only Search MFIs' }))
    await settle()
    act(() => vi.advanceTimersByTime(300))
    expect((useCriteriaStore.getState().lastKnown.partner as Record<string, unknown>).direct).toBe('mfi')
    expect(shownIds().sort()).toEqual([1, 2, 3])
    // Closed: later data changes reach no dialog.
    act(() => useLoanStore.setState((s) => ({ balancerDataVersion: s.balancerDataVersion + 1 })))
    expect(screen.queryByText(/Switching to MFI Only/)).not.toBeInTheDocument()
  })
})

describe('Balance by Partner from Direct Only', () => {
  const DEFAULTS = { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: 10, allactive: 'all' }
  const direct = (pbPartner?: object) =>
    ({ loan: {}, partner: { direct: 'direct' }, portfolio: pbPartner ? { pb_partner: pbPartner } : {} }) as Criteria
  const panel = (criteria: Criteria, ask: (also?: Criteria['portfolio']) => Promise<boolean>) =>
    render(
      <I18nProvider>
        <MemoryRouter>
          <PortfolioCriteriaPanel criteria={criteria} onUpdate={() => {}} onRequestMfiOnly={ask} />
        </MemoryRouter>
      </I18nProvider>,
    )

  it('asks with the balancing that yes turns on, so the dialog counts the balanced search', async () => {
    const ask = vi.fn(async () => false)
    panel(direct(), ask)
    fireEvent.click(screen.getByRole('button', { name: /Direct loans have no field partner/ }))
    await settle()
    expect(ask).toHaveBeenCalledWith({ pb_partner: DEFAULTS })
  })

  it('asks with nothing more when balancing is already on', async () => {
    const ask = vi.fn(async () => false)
    panel(direct({ ...DEFAULTS, percent: 25 }), ask)
    fireEvent.click(screen.getByRole('button', { name: /Direct loans have no field partner/ }))
    await settle()
    expect(ask).toHaveBeenCalledWith(undefined)
  })
})
