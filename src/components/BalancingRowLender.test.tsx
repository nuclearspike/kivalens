// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { PortfolioCriteriaPanel } from './CriteriaTabs'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import type { Criteria } from '../types'

// A Portfolio-tab balancer row shows the list the filter works out from the lender's
// portfolio. The row writes no list into the search (the filter reads the same figures
// for whoever is the lender when it runs); with no lender nothing is read, and a previous
// lender's answer landing late is never shown as this lender's.

const SHOW_COUNTRIES = {
  loan: {},
  partner: { direct: 'both' },
  portfolio: { pb_country: { enabled: true, hideshow: 'show', ltgt: 'gt', percent: 0, allactive: 'all' } },
} as unknown as Criteria

function held() {
  let resolve!: (value: unknown) => void
  const promise = new Promise((res) => (resolve = res))
  return { promise, resolve }
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}

function renderRow(onUpdate: (group: string, key: string, value: unknown) => void) {
  return render(
    <I18nProvider>
      <MemoryRouter>
        <PortfolioCriteriaPanel criteria={SHOW_COUNTRIES} onUpdate={onUpdate} onRequestMfiOnly={async () => false} />
      </MemoryRouter>
    </I18nProvider>,
  )
}

const listsWritten = (onUpdate: ReturnType<typeof vi.fn>) =>
  onUpdate.mock.calls.filter(([group, key, value]) => group === 'portfolio' && key === 'pb_country' && Array.isArray((value as { values?: unknown }).values)).map(([, , value]) => (value as { values: unknown[] }).values)

describe('a Portfolio-tab balancer row', () => {
  const saved = useCriteriaStore.getState().fetchBalancerData
  afterEach(() => {
    cleanup()
    useCriteriaStore.setState({ fetchBalancerData: saved } as never)
    useUtilsStore.setState({ lenderId: '' })
  })

  it('reads and writes nothing without a lender ID, so a "show only" balancer never hides every loan', async () => {
    const fetchBalancerData = vi.fn(async () => ({ slices: [], total_sum: 0 }))
    useCriteriaStore.setState({ fetchBalancerData } as never)
    useUtilsStore.setState({ lenderId: '' })
    const onUpdate = vi.fn()
    renderRow(onUpdate)
    await settle()
    expect(fetchBalancerData).not.toHaveBeenCalled()
    expect(document.querySelector('[data-aikl="crit-pb_country"]')).not.toHaveAttribute('data-active', 'true')
    expect(listsWritten(onUpdate)).toEqual([])
  })

  it('shows the current lender’s list, never one the previous lender’s read brings back late, and writes none', async () => {
    const answers: Record<string, ReturnType<typeof held>> = {}
    useCriteriaStore.setState({
      fetchBalancerData: vi.fn(() => {
        const lender = useUtilsStore.getState().lenderId
        answers[lender] = held()
        return answers[lender].promise
      }),
    } as never)
    useUtilsStore.setState({ lenderId: 'lender-a' })
    const onUpdate = vi.fn()
    const { container } = renderRow(onUpdate)
    const row = container.querySelector('[data-aikl="crit-pb_country"]')
    await settle()
    expect(row).not.toHaveAttribute('data-active', 'true')
    act(() => useUtilsStore.setState({ lenderId: 'lender-b' }))
    await settle()
    await act(async () => answers['lender-a'].resolve({ slices: [{ id: 'KE', name: 'Kenya', value: 2, percent: 100 }], total_sum: 2 }))
    await settle()
    expect(container.textContent).not.toMatch(/Kenya/)
    await act(async () => answers['lender-b'].resolve({ slices: [{ id: 'PE', name: 'Peru', value: 3, percent: 100 }], total_sum: 3 }))
    await settle()
    expect(container.textContent).toMatch(/Peru/)
    expect(row).toHaveAttribute('data-active', 'true')
    expect(container.textContent).not.toMatch(/Kenya/)
    // A list kept in the search would outlive this lender: History, saved searches, a late write.
    expect(onUpdate.mock.calls.filter(([group, key]) => group === 'portfolio' && key === 'pb_country')).toEqual([])
  })

  it('shows a balancer that is on as the filter applies it: a setting it lacks is not the 10% a new one starts at', async () => {
    // An imported search can carry pb_country with only some settings. The filter reads a
    // missing percent as 0 (resolveBalancerValues), so it hides nothing here; the row must not
    // say Kenya, 5% of the portfolio, is hidden by a 10% it never applies.
    useCriteriaStore.setState({
      fetchBalancerData: vi.fn(async () => ({ slices: [{ id: 'KE', name: 'Kenya', value: 1, percent: 5 }, { id: 'PE', name: 'Peru', value: 19, percent: 95 }], total_sum: 20 })),
    } as never)
    useUtilsStore.setState({ lenderId: 'lender-a' })
    const partial = { loan: {}, partner: { direct: 'both' }, portfolio: { pb_country: { enabled: true } } } as unknown as Criteria
    const { container } = render(
      <I18nProvider>
        <MemoryRouter>
          <PortfolioCriteriaPanel criteria={partial} onUpdate={vi.fn()} onRequestMfiOnly={async () => false} />
        </MemoryRouter>
      </I18nProvider>,
    )
    await settle()
    expect((container.querySelector('input[type="number"]') as HTMLInputElement).value).toBe('0')
    expect(container.textContent).not.toMatch(/Kenya/)
  })

  it('shows a scope it does not know as the whole portfolio, which is what the filter weighs', async () => {
    // Codex round 3, 2026-12-06: an imported allactive "everything" showed Active while the
    // filter applied the whole portfolio.
    const fetchBalancerData = vi.fn(async () => ({ slices: [{ id: 'KE', name: 'Kenya', value: 1, percent: 100 }], total_sum: 1 }))
    useCriteriaStore.setState({ fetchBalancerData } as never)
    useUtilsStore.setState({ lenderId: 'lender-a' })
    const odd = { loan: {}, partner: { direct: 'both' }, portfolio: { pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'everything' } } } as unknown as Criteria
    const { container } = render(
      <I18nProvider>
        <MemoryRouter>
          <PortfolioCriteriaPanel criteria={odd} onUpdate={vi.fn()} onRequestMfiOnly={async () => false} />
        </MemoryRouter>
      </I18nProvider>,
    )
    await settle()
    expect(container.querySelector('#bal-aa-pb_country')?.textContent).toBe('Total')
    expect(fetchBalancerData).toHaveBeenCalledWith('country', expect.objectContaining({ allactive: 'all' }))
  })

  it('shows none of the previous lender’s figures when the new lender’s read fails', async () => {
    const answers: Record<string, ReturnType<typeof held>> = {}
    useCriteriaStore.setState({
      fetchBalancerData: vi.fn(() => {
        const lender = useUtilsStore.getState().lenderId
        if (lender === 'lender-b') return Promise.reject(new Error('HTTP 502'))
        answers[lender] = held()
        return answers[lender].promise
      }),
    } as never)
    useUtilsStore.setState({ lenderId: 'lender-a' })
    const { container } = renderRow(vi.fn())
    await settle()
    await act(async () => answers['lender-a'].resolve({ slices: [{ id: 'KE', name: 'Kenya', value: 2, percent: 100 }], total_sum: 2, last_updated: '1796370869' }))
    await settle()
    expect(container.textContent).toMatch(/Kenya/)
    expect(container.textContent).toMatch(/Last updated/)
    act(() => useUtilsStore.setState({ lenderId: 'lender-b' }))
    await settle()
    expect(container.textContent).not.toMatch(/Kenya/)
    expect(container.textContent).not.toMatch(/Last updated/)
  })

  it('says when Kiva would not return the portfolio, and reads it again on Try again, here or under the count', async () => {
    let refuse = true
    const fetchBalancerData = vi.fn(async () => {
      if (refuse) throw new Error('HTTP 502')
      return { slices: [{ id: 'KE', name: 'Kenya', value: 2, percent: 100 }], total_sum: 2 }
    })
    useCriteriaStore.setState({ fetchBalancerData } as never)
    useUtilsStore.setState({ lenderId: 'lender-a' })
    const { container, getByRole } = renderRow(vi.fn())
    await settle()
    expect(container.textContent).toMatch(/Kiva didn’t return your portfolio/)
    expect(container.textContent).not.toMatch(/Matching/)
    refuse = false
    await act(async () => getByRole('button', { name: 'Try again' }).click())
    await settle()
    expect(fetchBalancerData).toHaveBeenCalledTimes(2)
    expect(container.textContent).toMatch(/Kenya/)
    expect(container.textContent).not.toMatch(/didn’t return/)
    // The Try again under the result count (the same store action) reads the row again too.
    await act(async () => useLoanStore.getState().retryPortfolioReads())
    await settle()
    expect(fetchBalancerData).toHaveBeenCalledTimes(3)
  })

  it('says nothing about matching loans without a lender ID, since no portfolio was read', async () => {
    useUtilsStore.setState({ lenderId: '' })
    const { container } = renderRow(vi.fn())
    await settle()
    expect(container.textContent).not.toMatch(/Matching/)
  })

  it('shows no previous read’s time once the lender ID is cleared', async () => {
    useCriteriaStore.setState({
      fetchBalancerData: vi.fn(async () => ({ slices: [{ id: 'KE', name: 'Kenya', value: 2, percent: 100 }], total_sum: 2, last_updated: '1796370869' })),
    } as never)
    useUtilsStore.setState({ lenderId: 'lender-a' })
    const { container } = renderRow(vi.fn())
    await settle()
    expect(container.textContent).toMatch(/Last updated/)
    act(() => useUtilsStore.setState({ lenderId: '' }))
    await settle()
    expect(container.textContent).not.toMatch(/Last updated/)
  })
})
