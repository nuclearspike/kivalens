// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { SliceChart } from './YourLending'
import { useCriteriaStore, useUtilsStore } from '../stores'
import { createKivaLoans } from '../api/kiva'
import { recordedResponse } from '../test/upstream'
import en from '../i18n/locales/en'

// jsdom lays nothing out, so a ResponsiveContainer measures 0 and draws no chart. Here it
// hands the chart a fixed size, as a browser would, and the bars are drawn without their
// grow-in animation, so the bars themselves can be read.
// What each drawn chart's bars measure: the slice's loan count, never its share.
const barKeys: string[] = []
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    // Drawn at once rather than grown in over time, which jsdom never finishes.
    Bar: (props: Parameters<typeof actual.Bar>[0]) => {
      barKeys.push(String(props.dataKey))
      return <actual.Bar {...props} isAnimationActive={false} />
    },
    ResponsiveContainer: ({ height, children }: { height: number; children: ReactNode }) => (
      <div className="recharts-responsive-container" style={{ height }}>
        {isValidElement(children) ? cloneElement(children as ReactElement<{ width: number; height: number }>, { width: 400, height }) : children}
      </div>
    ),
  }
})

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
  const view = render(<SliceChart sliceBy={sliceBy} label={label} />)
  for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  return view
}

/** Each drawn bar's length, top to bottom. */
function barLengths(container: HTMLElement): number[] {
  return [...container.querySelectorAll('.recharts-bar-rectangle path')].map((path) => Number(path.getAttribute('width')))
}

describe('a Your Lending chart as drawn', () => {
  afterEach(cleanup)

  it('draws a bar for each slice, its length the slice’s count', async () => {
    barKeys.length = 0
    const { container } = await drawn('gender', en.by_gender)
    expect(new Set(barKeys)).toEqual(new Set(['value']))
    const lengths = barLengths(container)
    expect(lengths).toHaveLength(3)
    // 3,021, 850 and 26 loans: each bar in proportion to the largest.
    expect(lengths[1] / lengths[0]).toBeCloseTo(850 / 3021, 2)
    expect(lengths[2] / lengths[0]).toBeCloseTo(26 / 3021, 2)
  })

  it('draws twelve bars, largest first, for a breakdown with more slices', async () => {
    const { container } = await drawn('activity', en.by_activity)
    const lengths = barLengths(container)
    expect(lengths).toHaveLength(12)
    expect(lengths).toEqual([...lengths].sort((a, b) => b - a))
  })

  it('names the chart by its card’s title and describes it by its figures', async () => {
    const { container } = await drawn('gender', en.by_gender)
    const chart = container.querySelector('svg.recharts-surface')!
    const heading = container.querySelector('.card-header')!
    expect(chart.getAttribute('aria-labelledby')).toBe(heading.id)
    expect(container.querySelector(`#${CSS.escape(chart.getAttribute('aria-describedby') ?? 'none')}`)?.textContent).toContain('Female: 3,021 loans')
  })
})
