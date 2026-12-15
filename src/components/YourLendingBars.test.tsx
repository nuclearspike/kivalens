// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, render, screen } from '@testing-library/react'
import { SliceChart } from './YourLending'
import { useCriteriaStore, useUtilsStore } from '../stores'
import { createKivaLoans } from '../api/kiva'
import { recordedResponse } from '../test/upstream'
import en from '../i18n/locales/en'

async function drawn(sliceBy: 'gender' | 'activity', label: string) {
  const kl = createKivaLoans()
  kl.lenderId = 'examplelender'
  const originalFetch = globalThis.fetch
  globalThis.fetch = vi.fn(async () => recordedResponse(`kiva-supergraph-${sliceBy}-all.json`)) as unknown as typeof fetch
  const result = await kl.loadBalancerData(sliceBy, 'all')
  globalThis.fetch = originalFetch
  kl.kill()
  useCriteriaStore.setState({ fetchBalancerData: vi.fn(async () => result) } as never)
  useUtilsStore.setState({ lenderId: 'examplelender' })
  const view = render(<SliceChart sliceBy={sliceBy} label={label} />, { wrapper: MemoryRouter })
  for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  return view
}

/** Each drawn bar's length against the largest, top to bottom: the share in its width. */
function barShares(container: HTMLElement): number[] {
  return [...container.querySelectorAll<HTMLElement>('.kl-bar-fill')].map((fill) => Number(fill.style.getPropertyValue('--kl-share')))
}

/** The count written at the end of each bar, top to bottom. */
function barCounts(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.kl-bar-count')].map((count) => count.textContent ?? '')
}

describe('a Your Lending chart as drawn', () => {
  afterEach(cleanup)

  it('draws a bar for each slice, its length the slice’s count, with the count at its end', async () => {
    const { container } = await drawn('gender', en.by_gender)
    const shares = barShares(container)
    expect(shares).toHaveLength(3)
    // 3,021, 850 and 26 loans: each bar in proportion to the largest.
    expect(shares[0]).toBe(1)
    expect(shares[1]).toBeCloseTo(850 / 3021, 4)
    expect(shares[2]).toBeCloseTo(26 / 3021, 4)
    expect(barCounts(container)).toEqual(['3,021', '850', '26'])
  })

  it('draws twelve bars, largest first, for a breakdown with more slices', async () => {
    const { container } = await drawn('activity', en.by_activity)
    const shares = barShares(container)
    expect(shares).toHaveLength(12)
    expect(shares.every((share) => share > 0 && share <= 1)).toBe(true)
    expect(shares).toEqual([...shares].sort((a, b) => b - a))
  })

  it('names the chart by its card’s title and each bar by its figures', async () => {
    const { container } = await drawn('gender', en.by_gender)
    const heading = container.querySelector('.card-header')!
    expect(container.querySelector('ul.kl-bars')?.getAttribute('aria-labelledby')).toBe(heading.id)
    expect(screen.getByRole('button', { name: 'Female: 3,021 loans (77.5%)' })).toBeInTheDocument()
  })
})
