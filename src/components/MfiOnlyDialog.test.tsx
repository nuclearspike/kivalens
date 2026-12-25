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
import { showLoadedCatalog } from '../lib/useKivaLensInit'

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
const ctx = { loans: [...loans], activePartners: partners, atheistListProcessed: false, balancerSlices: () => null }
let ready = true
let filterPasses = 0
// The portfolio lists the fake holds: when each goes stale, and which Kiva would not
// return again (settled as they stand). `settledFor` caps how many settled answers it
// gives before every list reads as stale (a list going stale between two checks).
let expiry: Record<string, number> = {}
let failed = new Set<string>()
let settledFor = Infinity
// Slices Kiva refused when last asked.
let refused = new Set<string>()
// The catalog's own announcements (Loans.onNotify), which the open dialog listens to.
let listeners: Array<(msg: Record<string, unknown>) => void> = []
const announce = (msg: Record<string, unknown>) => listeners.forEach((l) => l(msg))
kiva.kl = {
  isReady: () => ready,
  // Passes the dialog makes (it filters without caching; the list caches).
  filter: (c: Partial<Criteria>, cacheResults?: boolean) => {
    if (cacheResults === false) filterPasses += 1
    return ready ? filterLoans(c, ctx) : []
  },
  filterContext: () => ctx,
  balancerPending: () => false,
  balancerSettled: (slice: string) => {
    if (settledFor <= 0) return false
    settledFor -= 1
    return failed.has(slice) || expiry[slice] == null || Date.now() < expiry[slice]
  },
  balancerExpiresAt: (slice: string) => expiry[slice] ?? null,
  balancerRefused: (slice: string) => refused.has(slice),
  catalogFailed: false,
  onNotify: (cb: (msg: Record<string, unknown>) => void) => {
    listeners.push(cb)
    return () => {
      listeners = listeners.filter((l) => l !== cb)
    }
  },
  activePartners: partners,
  atheistListProcessed: false,
  get loansFromKiva() {
    return ctx.loans
  },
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
  expiry = {}
  failed = new Set()
  settledFor = Infinity
  refused = new Set()
  ;(kiva.kl as { catalogFailed: boolean }).catalogFailed = false
  ctx.loans = [...loans]
  listeners = []
  useCriteriaStore.getState().setCriteria(both)
})
afterEach(() => {
  cleanup()
  // A dialog left open by a test would be the next test's open dialog.
  useDialogStore.setState({ current: null, queue: [] })
  useLoanStore.setState({ pendingFilterDependencies: [] })
  vi.useRealTimers()
})

describe('the MFI Only dialog in the search panel', () => {
  it('counts the search the lender set, and the list behind it shows that search', async () => {
    render(<Search />)
    expect(shownIds()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: /More criteria/ }))
    // The name field waits 300 ms, then the panel waits 300 ms more before the list follows.
    fireEvent.change(screen.getAllByRole('textbox')[1], { target: { value: 'Bob' } })
    act(() => vi.advanceTimersByTime(300))
    expect(shownIds()).toHaveLength(0)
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
    // Read out when it fills in.
    expect(screen.getByText(/Counting what switching/).closest('[aria-live]')).toHaveAttribute('aria-live', 'polite')

    // The catalog says it is ready the way Loans does: with a last progress report.
    ready = true
    act(() => announce({ loans_loaded: true, loan_load_progress: { complete: true } }))
    await settle()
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
    await settle()
    expect(screen.queryByText(/Switching to MFI Only/)).not.toBeInTheDocument()
  })
})

describe('while the MFI Only dialog is open', () => {
  it('follows a change to the search from elsewhere, and yes applies to that search', async () => {
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.getByText(/would remove 2 Direct loans from your results\. That would leave 3 MFI loans\./)).toBeInTheDocument()
    // An assistant's search arrives through the store, as Ask KivaLens applies one.
    act(() => useCriteriaStore.getState().setCriteria({ loan: { name: 'Bob' }, partner: { direct: 'both' }, portfolio: {} } as Criteria))
    await settle()
    expect(screen.getByText(/would remove 1 Direct loan from your results\. That would leave 0 MFI loans\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Only Search MFIs' }))
    await settle()
    act(() => vi.advanceTimersByTime(300))
    expect(useCriteriaStore.getState().lastKnown).toMatchObject({ loan: { name: 'Bob' }, partner: { direct: 'mfi' } })
  })

  it('fills in when the lender\'s own loans arrive for "exclude my loans"', async () => {
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'both' }, portfolio: { exclude_portfolio_loans: 'true' } } as Criteria)
    useLoanStore.setState({ pendingFilterDependencies: ['lender-loans'] })
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.getByText(/Counting what switching to MFI Only would change…/)).toBeInTheDocument()
    act(() => useLoanStore.setState({ pendingFilterDependencies: [] }))
    await settle()
    expect(screen.getByText(/would remove 2 Direct loans from your results/)).toBeInTheDocument()
  })

  it('follows a catalog update: a new MFI loan is counted before the lender answers', async () => {
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'direct' }, portfolio: {} } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(screen.getByRole('button', { name: /Direct loans have no field partner/ }))
    await settle()
    expect(screen.getByText(/MFI Only would show 3 MFI loans instead\./)).toBeInTheDocument()
    const fresh = mkLoan({ id: 6, partner_id: 10 })
    ctx.loans = [...ctx.loans, fresh]
    act(() => announce({ new_loans: [fresh] }))
    await settle()
    expect(screen.getByText(/MFI Only would show 4 MFI loans instead\./)).toBeInTheDocument()
  })
})

describe('the open MFI Only dialog when the question settles or changes', () => {
  const DEFAULTS = { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: 10, allactive: 'all' }

  it('closes as a yes when the search reaches MFI Only another way, and keeps the newer balancing', async () => {
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'direct' }, portfolio: {} } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Your Portfolio' }))
    fireEvent.click(screen.getByRole('button', { name: /Direct loans have no field partner/ }))
    await settle()
    expect(screen.getByText(/MFI Only would show 3 MFI loans instead\./)).toBeInTheDocument()
    // An assistant chooses MFI Only and balancing at 25% while the question is open.
    const assistants = { loan: {}, partner: { direct: 'mfi' }, portfolio: { pb_partner: { ...DEFAULTS, percent: 25 } } } as Criteria
    act(() => useCriteriaStore.getState().setCriteria(assistants))
    await settle()
    expect(screen.queryByText(/Switching to MFI Only/)).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(300))
    expect(useCriteriaStore.getState().lastKnown).toMatchObject({ partner: { direct: 'mfi' }, portfolio: { pb_partner: { percent: 25 } } })
  })

  it('applies nothing when it closes for a search that reached MFI Only another way', async () => {
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'direct' }, portfolio: {} } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Your Portfolio' }))
    fireEvent.click(screen.getByRole('button', { name: /Direct loans have no field partner/ }))
    await settle()
    // An assistant chooses MFI Only without balancing: the dialog's own balancing stays off.
    act(() => useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'mfi' }, portfolio: {} } as Criteria))
    await settle()
    expect(screen.queryByText(/Switching to MFI Only/)).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(300))
    expect((useCriteriaStore.getState().lastKnown.portfolio as Record<string, unknown>).pb_partner).toBeUndefined()
    expect(shownIds().sort()).toEqual([1, 2, 3])
  })

  it('rewrites its title, text and buttons for the search as it stands', async () => {
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'direct' }, portfolio: {} } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(screen.getByRole('button', { name: /Direct loans have no field partner/ }))
    await settle()
    expect(screen.getByRole('button', { name: 'Keep Direct Only' })).toBeInTheDocument()
    act(() => useCriteriaStore.getState().setCriteria(both))
    await settle()
    expect(screen.getByRole('button', { name: 'Keep MFI and Direct' })).toBeInTheDocument()
    expect(screen.getByText(/Your current search includes both MFI and Direct loans\./)).toBeInTheDocument()
    expect(screen.getByText(/would remove 2 Direct loans from your results\. That would leave 3 MFI loans\./)).toBeInTheDocument()
  })

  it('counts again when a portfolio list it counted with goes stale, though nothing announces it', async () => {
    expiry = { sector: Date.now() + 10_000 }
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'both' }, portfolio: { pb_sector: DEFAULTS } } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.getByText(/would remove 2 Direct loans/)).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(15_000))
    await settle()
    expect(screen.getByText(/Counting what switching to MFI Only would change…/)).toBeInTheDocument()
    expect(screen.queryByText(/would remove 2 Direct loans/)).not.toBeInTheDocument()
    // Stale and waiting for the new copy: it does not count over and over meanwhile.
    const passes = filterPasses
    act(() => vi.advanceTimersByTime(5_000))
    await settle()
    expect(filterPasses).toBe(passes)
  })

  it('counts again at the next list going stale, past one Kiva would not return again', async () => {
    // Partner balancing kept in Both: its copy is stale and Kiva refused it again (it stands);
    // the country copy goes stale in 10 s.
    expiry = { partner: Date.now() - 1000, country: Date.now() + 10_000 }
    failed = new Set(['partner'])
    const kept = { pb_partner: DEFAULTS, pb_country: DEFAULTS }
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'both' }, portfolio: kept } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.getByText(/would remove 2 Direct loans/)).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(15_000))
    await settle()
    expect(screen.getByText(/Counting what switching to MFI Only would change…/)).toBeInTheDocument()
  })

  it('counts again at once when a list goes stale between counting and setting the timer', async () => {
    expiry = { sector: Date.now() + 10_000 }
    // The opening count reads the one list in both searches as settled; every later check reads it stale.
    settledFor = 2
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'both' }, portfolio: { pb_sector: DEFAULTS } } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    act(() => vi.advanceTimersByTime(0))
    await settle()
    expect(screen.getByText(/Counting what switching to MFI Only would change…/)).toBeInTheDocument()
    // And it does not count over and over while it waits for the new copy.
    const passes = filterPasses
    act(() => vi.advanceTimersByTime(1_000))
    await settle()
    expect(filterPasses).toBe(passes)
  })

  it('counts once for a burst of announcements', async () => {
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    const before = filterPasses
    act(() => {
      for (let i = 0; i < 5; i += 1) announce({ background_updated: 1 })
    })
    await settle()
    // One count: the search as it runs, and the same search in MFI Only.
    expect(filterPasses - before).toBe(2)
  })
})

describe('the open MFI Only dialog when it cannot go on', () => {
  it('stops saying it is counting when the catalog fails to load, and still asks, opened again too', async () => {
    ready = false
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.getByText(/Counting what switching/)).toBeInTheDocument()
    // Another step failing (partners, say) is not the catalog failing: still counting.
    act(() => announce({ failed: new Error('HTTP 503') }))
    await settle()
    expect(screen.getByText(/Counting what switching/)).toBeInTheDocument()
    // The catalog failing, as Loans records it.
    ;(kiva.kl as { catalogFailed: boolean }).catalogFailed = true
    act(() => announce({ failed: new Error('HTTP 503') }))
    await settle()
    expect(screen.queryByText(/Counting what switching/)).not.toBeInTheDocument()
    expect(screen.getByText(/Your current search includes both MFI and Direct loans\.\s+Would you like to switch to MFI Only\?/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Keep MFI and Direct' }))
    await settle()
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.queryByText(/Counting what switching/)).not.toBeInTheDocument()
    expect(screen.getByText(/Would you like to switch to MFI Only\?/)).toBeInTheDocument()
  })

  it('states no number when yes would turn on a balancer whose list Kiva refused, and still asks', async () => {
    refused = new Set(['partner'])
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'direct' }, portfolio: {} } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Your Portfolio' }))
    fireEvent.click(screen.getByRole('button', { name: /Direct loans have no field partner/ }))
    await settle()
    expect(screen.queryByText(/Counting what switching|Switching to MFI Only would/)).not.toBeInTheDocument()
    expect(screen.getByText(/Your current search shows Direct loans only\.\s+Would you like to switch to MFI Only\?/)).toBeInTheDocument()
  })

  it('closes unanswered when the lender leaves the search, and changes nothing', async () => {
    const { unmount } = render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    fireEvent.click(greyedPartnerSection())
    await settle()
    expect(screen.getByText(/would remove 2 Direct loans/)).toBeInTheDocument()
    unmount()
    await settle()
    expect(useDialogStore.getState().current).toBeNull()
    expect((useCriteriaStore.getState().lastKnown.partner as Record<string, unknown>).direct).toBe('both')
  })
})

describe('balancing kept from an earlier MFI search', () => {
  const DEFAULTS = { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: 10, allactive: 'all' }
  it('states no number when its list was refused, since the switch reads it again', async () => {
    refused = new Set(['partner'])
    useCriteriaStore.getState().setCriteria({ loan: {}, partner: { direct: 'direct' }, portfolio: { pb_partner: DEFAULTS } } as Criteria)
    render(<Search />)
    fireEvent.click(screen.getByRole('tab', { name: 'Your Portfolio' }))
    fireEvent.click(screen.getAllByRole('button', { name: /Direct loans have no field partner/ })[0])
    await settle()
    expect(screen.queryByText(/Counting what switching|Switching to MFI Only would/)).not.toBeInTheDocument()
    expect(screen.getByText(/Would you like to switch to MFI Only\?/)).toBeInTheDocument()
  })
})

describe('the catalog arriving', () => {
  it('shows the search as it stands then, not the one read when the app started', () => {
    ready = false
    useCriteriaStore.getState().setCriteria(both)
    // The lender narrows the search while the catalog loads.
    useCriteriaStore.getState().setCriteria({ loan: { name: 'Bob' }, partner: { direct: 'both' }, portfolio: {} } as Criteria)
    ready = true
    act(() => showLoadedCatalog(kiva.kl as Parameters<typeof showLoadedCatalog>[0]))
    expect(shownIds()).toEqual([5])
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
