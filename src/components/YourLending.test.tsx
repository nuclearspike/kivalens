// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, render as renderOnly, screen } from '@testing-library/react'
import YourLending, { SliceChart } from './YourLending'
import { BAR_ROW_PX } from '../lib/lendingBreakdown'
import BreakdownBars from './BreakdownBars'
import { useCriteriaStore, useUtilsStore } from '../stores'
import { createKivaLoans, getKivaLoans } from '../api/kiva'
import { recordedResponse } from '../test/upstream'
import en from '../i18n/locales/en'

// A chart's bars open Search, so every chart is drawn inside the app's router.
const render = (ui: ReactElement) => renderOnly(ui, { wrapper: MemoryRouter })

// The store's own read of the lender's figures, kept before any test swaps it for a stand-in.
const storeFetchBalancerData = useCriteriaStore.getState().fetchBalancerData

/** Lets every pending promise and the renders they cause finish. */
async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}

/** Each card's title and what it shows: its chart, "loading", or its message. */
function cardStates(container: HTMLElement) {
  return [...container.querySelectorAll('.card')].map((card) => [
    card.querySelector('.card-header')?.textContent,
    card.querySelector('.kl-bars') ? 'chart' : card.textContent?.includes(en.loading_ellipsis) ? 'loading' : card.querySelector('.card-body')?.textContent,
  ])
}

// Sibling of the race fixed in BalancingRow (CriteriaTabs.tsx, commit
// 73e4728d): a fetch resolving in the gap between a render-time reset and
// this effect's own deferred (passive) cleanup could reapply data the reset
// already cleared.
//
// That specific race is NOT bite-proofable here: React Testing Library's
// act() flushes passive effects SYNCHRONOUSLY as part of the same call that
// triggers the state change, which is exactly the async gap (real browsers
// defer passive-effect flushing past paint) the bug depends on. A test built
// to "switch lenderId, then resolve the stale promise" cannot reproduce it,
// because act() has already run the old effect's cleanup by the time control
// returns to resolve anything — confirmed by writing exactly that test and
// watching it pass on the UNFIXED code too (a green result that verified
// nothing, caught before it shipped). BalancingRow's identical mechanism
// wasn't unit-tested for the same reason; it was verified by code review
// (six rounds of adversarial review before it was sound) and live-browser
// exercise instead. What follows verifies the REFACTOR didn't break
// SliceChart's actual observable contract — loading, success, failure, and
// resetting when the data-driving triggers change — which the race fix
// depends on being correct in the first place.

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('YourLending > SliceChart', () => {
  afterEach(cleanup)

  // Asserts the loading→success transition itself; the bars as drawn are
  // YourLendingBars.test.tsx's.
  it('shows loading, then clears it once the fetch succeeds', async () => {
    const d = deferred<{ slices: unknown[] }>()
    const fetchBalancerData = vi.fn(() => d.promise)
    useCriteriaStore.setState({ fetchBalancerData })
    useUtilsStore.setState({ lenderId: 'lender-one' })

    render(<SliceChart sliceBy="sector" label="By Sector" />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(fetchBalancerData).toHaveBeenCalledWith('sector', { enabled: true, allactive: 'all' })

    await act(async () => {
      d.resolve({
        slices: [
          { id: '1', name: 'Agriculture', value: 3, percent: 30 },
          { id: '2', name: 'Retail', value: 7, percent: 70 },
        ],
      })
      await d.promise
    })

    expect(screen.queryByText('Loading…')).toBeNull()
    expect(screen.queryByText('No data.')).toBeNull()
    expect(screen.queryByText("Couldn't load this breakdown.")).toBeNull()
  })

  it('shows "No data." for an empty result, not a loading or failed state', async () => {
    const d = deferred<{ slices: unknown[] }>()
    useCriteriaStore.setState({ fetchBalancerData: vi.fn(() => d.promise) })
    useUtilsStore.setState({ lenderId: 'lender-one' })

    render(<SliceChart sliceBy="country" label="By Country" />)
    await act(async () => {
      d.resolve({ slices: [] })
      await d.promise
    })

    expect(screen.getByText('No data.')).toBeInTheDocument()
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('shows a failure message on rejection, not an infinite loading state', async () => {
    const d = deferred<{ slices: unknown[] }>()
    useCriteriaStore.setState({ fetchBalancerData: vi.fn(() => d.promise) })
    useUtilsStore.setState({ lenderId: 'lender-one' })

    render(<SliceChart sliceBy="activity" label="By Activity" />)
    await act(async () => {
      d.reject(new Error('network error'))
      await d.promise.catch(() => {})
    })

    expect(screen.getByText("Couldn't load this breakdown.")).toBeInTheDocument()
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('reports a breakdown it was given but cannot show, as well as saying it could not load', async () => {
    const reported: string[] = []
    ;(globalThis as { reportError?: (e: unknown) => void }).reportError = (e) => reported.push((e as Error).message)
    try {
      useCriteriaStore.setState({ fetchBalancerData: vi.fn(async () => ({ slices: null })) } as never)
      useUtilsStore.setState({ lenderId: 'lender-one' })
      render(<SliceChart sliceBy="region" label="By Region" />)
      await act(async () => {})
      expect(screen.getByText("Couldn't load this breakdown.")).toBeInTheDocument()
      expect(reported).toHaveLength(1)
      expect(reported[0]).toMatch(/^Showing a Your Lending chart failed: /)
      expect(reported[0]).not.toContain('lender-one')
    } finally {
      delete (globalThis as { reportError?: unknown }).reportError
    }
  })

  it('does not report a failed read again: the read reports it where it fails', async () => {
    const reported: string[] = []
    ;(globalThis as { reportError?: (e: unknown) => void }).reportError = (e) => reported.push((e as Error).message)
    try {
      useCriteriaStore.setState({ fetchBalancerData: vi.fn(async () => Promise.reject(new Error('HTTP 502'))) } as never)
      useUtilsStore.setState({ lenderId: 'lender-one' })
      render(<SliceChart sliceBy="gender" label="By Gender" />)
      await act(async () => {})
      expect(screen.getByText("Couldn't load this breakdown.")).toBeInTheDocument()
      expect(reported).toEqual([])
    } finally {
      delete (globalThis as { reportError?: unknown }).reportError
    }
  })

  it('resets to loading and starts a new fetch when lenderId changes', async () => {
    const calls: unknown[][] = []
    const first = deferred<{ slices: unknown[] }>()
    const second = deferred<{ slices: unknown[] }>()
    const fetchBalancerData = vi.fn((...args: unknown[]) => {
      calls.push(args)
      return calls.length === 1 ? first.promise : second.promise
    })
    useCriteriaStore.setState({ fetchBalancerData })
    useUtilsStore.setState({ lenderId: 'lender-one' })

    render(<SliceChart sliceBy="sector" label="By Sector" />)
    await act(async () => {
      first.resolve({ slices: [{ id: '1', name: 'Agriculture', value: 1, percent: 100 }] })
      await first.promise
    })
    expect(screen.queryByText('Loading…')).toBeNull()

    act(() => {
      useUtilsStore.setState({ lenderId: 'lender-two' })
    })
    expect(calls).toHaveLength(2)
    expect(screen.getByText('Loading…')).toBeInTheDocument()

    await act(async () => {
      second.resolve({ slices: [] })
      await second.promise
    })
    expect(screen.getByText('No data.')).toBeInTheDocument()
  })
})

describe('YourLending on the Stats page', () => {
  beforeEach(() => {
    // No network here: with an ID the charts wait instead of fetching.
    useCriteriaStore.setState({ fetchBalancerData: () => new Promise(() => {}) } as never)
    useUtilsStore.setState({ lenderId: '' })
  })
  afterEach(cleanup)

  it('without a lender ID: a pitch naming the six charts, not a gap', () => {
    render(<YourLending />)
    expect(screen.getByRole('heading', { name: en.pitch_your_lending_title })).toBeInTheDocument()
    expect(screen.getByText(/six charts .* by sector, country, activity, region, gender and field partner/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: en.set_lender_id_2 })).toBeInTheDocument()
  })

  it('the pitch gives way to the charts when an ID is set, and comes back when it is cleared', () => {
    render(<YourLending />)
    act(() => useUtilsStore.setState({ lenderId: 'examplelender' }))
    expect(screen.queryByRole('heading', { name: en.pitch_your_lending_title })).toBeNull()
    expect(screen.getByRole('heading', { name: en.lending })).toBeInTheDocument()
    act(() => useUtilsStore.setState({ lenderId: '' }))
    expect(screen.getByRole('heading', { name: en.pitch_your_lending_title })).toBeInTheDocument()
  })
})

describe('Your Lending’s six charts', () => {
  afterEach(cleanup)

  it('are sector, country and activity, then region, gender and partner: three to a row on a wide screen, two on a tablet', () => {
    const fetchBalancerData = vi.fn(() => new Promise(() => {}))
    useCriteriaStore.setState({ fetchBalancerData } as never)
    useUtilsStore.setState({ lenderId: 'examplelender' })
    const { container } = render(<YourLending />)
    const titles = [...container.querySelectorAll('.card-header')].map((h) => h.textContent)
    expect(titles).toEqual([en.by_sector, en.by_country, en.by_activity, en.by_region, en.by_gender, en.by_field_partner])
    expect(fetchBalancerData.mock.calls.map(([sliceBy]) => sliceBy)).toEqual(['sector', 'country', 'activity', 'region', 'gender', 'partner'])
    const grid = container.querySelector('.kl-lending-grid')!
    expect(grid.children).toHaveLength(6)
    for (const column of grid.children) expect(column).toHaveClass('col-md-6', 'col-lg-4')
  })
})

describe('a chart’s notes', () => {
  afterEach(cleanup)

  /** Shows one chart with what Kiva really answered for the recorded lender, read the way the page reads it. */
  async function showRecorded(sliceBy: string, fixture: string) {
    const originalFetch = globalThis.fetch
    const kl = createKivaLoans()
    kl.lenderId = 'examplelender'
    globalThis.fetch = vi.fn(async () => recordedResponse(fixture)) as unknown as typeof fetch
    try {
      const result = await kl.loadBalancerData(sliceBy, 'all')
      useCriteriaStore.setState({ fetchBalancerData: vi.fn(async () => result) } as never)
      useUtilsStore.setState({ lenderId: 'examplelender' })
      render(<SliceChart sliceBy={sliceBy} label={sliceBy} />)
      await act(async () => {})
    } finally {
      kl.kill()
      globalThis.fetch = originalFetch
    }
  }

  it('the gender chart says how a group of women and men counts', async () => {
    await showRecorded('gender', 'kiva-supergraph-gender-all.json')
    expect(screen.getByText(en.gender_breakdown_rule.replace('{unspecified}', en.unspecified))).toBeInTheDocument()
    expect(screen.queryByText(/^Showing the top/)).toBeNull()
  })

  it('a chart with more slices than bars says it shows only the largest', async () => {
    await showRecorded('activity', 'kiva-supergraph-activity-all.json')
    expect(screen.getByText('Showing the top 12 of 131.')).toBeInTheDocument()
    expect(screen.queryByText(/under the gender of most of its borrowers/)).toBeNull()
  })

  it('a chart that shows every slice has no such note', async () => {
    await showRecorded('region', 'kiva-supergraph-region-all.json')
    expect(screen.queryByText(/^Showing the top/)).toBeNull()
    expect(screen.queryByText(en.couldnt_load_breakdown)).toBeNull()
    expect(screen.queryByText(en.no_data)).toBeNull()
  })
})

describe('a bar’s label', () => {
  afterEach(cleanup)

  it('carries its whole name for hover, however short the label column cuts it', () => {
    const name = 'Asociación de Mujeres Microempresarias de la Región Andina (AMMRA)'
    const { container } = render(<BreakdownBars rows={[{ key: '1', name, count: 3, label: `${name}: 3 loans` }]} labelledBy="none" onChoose={() => {}} />)
    expect(container.querySelector('.kl-bar-name')?.getAttribute('title')).toBe(name)
  })
})

describe('Your Lending opened directly, before the app has told its loan engine who the lender is', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => {
    originalFetch = globalThis.fetch
  })
  afterEach(() => {
    cleanup()
    globalThis.fetch = originalFetch
    getKivaLoans().kill()
  })

  it('draws each chart as its own figures arrive, without waiting for the slowest', async () => {
    // A page's effects run before the app's startup effect, so the first reads find an
    // engine with no lender yet: the lender is the one the app has stored.
    createKivaLoans()
    const partner = deferred<Response>()
    const asked: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      const sliceBy = url.searchParams.get('sliceBy')!
      asked.push(`${sliceBy} for ${url.searchParams.get('subject_id')}`)
      return sliceBy === 'partner' ? partner.promise : recordedResponse(`kiva-supergraph-${sliceBy}-all.json`)
    }) as unknown as typeof fetch
    useCriteriaStore.setState({ fetchBalancerData: storeFetchBalancerData })
    useUtilsStore.setState({ lenderId: 'examplelender' })

    const { container } = render(<YourLending />)
    await settle()
    expect(cardStates(container)).toEqual([
      [en.by_sector, 'chart'],
      [en.by_country, 'chart'],
      [en.by_activity, 'chart'],
      [en.by_region, 'chart'],
      [en.by_gender, 'chart'],
      [en.by_field_partner, 'loading'],
    ])
    expect(asked.sort()).toEqual(['activity', 'country', 'gender', 'partner', 'region', 'sector'].map((s) => `${s} for examplelender`))

    await act(async () => {
      partner.resolve(recordedResponse('kiva-supergraph-partner-all.json'))
    })
    await settle()
    expect(cardStates(container).map(([, state]) => state)).toEqual(['chart', 'chart', 'chart', 'chart', 'chart', 'chart'])
  })
})

describe('a chart on its way', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => {
    originalFetch = globalThis.fetch
    try {
      localStorage.clear()
    } catch {
      // No storage: nothing remembered.
    }
    useUtilsStore.setState({ lenderId: 'examplelender' })
  })
  afterEach(() => {
    cleanup()
    globalThis.fetch = originalFetch
  })

  /** What the page reads for one breakdown, from Kiva's recorded answer. */
  async function recordedResult(sliceBy: string) {
    const kl = createKivaLoans()
    kl.lenderId = 'examplelender'
    globalThis.fetch = vi.fn(async () => recordedResponse(`kiva-supergraph-${sliceBy}-all.json`)) as unknown as typeof fetch
    try {
      return await kl.loadBalancerData(sliceBy, 'all')
    } finally {
      kl.kill()
    }
  }

  /** The chart's height while it loads, and once its figures are in, and how many notes each shows. */
  async function sizes(sliceBy: 'activity' | 'region' | 'gender') {
    const result = await recordedResult(sliceBy)
    const held = deferred<typeof result>()
    useCriteriaStore.setState({ fetchBalancerData: vi.fn(() => held.promise) } as never)
    const { container, unmount } = render(<SliceChart sliceBy={sliceBy} label={sliceBy} />)
    const pending = container.querySelector<HTMLElement>('.kl-breakdown-pending')
    const before = { height: pending?.style.height, notes: container.querySelectorAll('.kl-breakdown-note').length }
    await act(async () => {
      held.resolve(result)
    })
    await settle()
    // Every bar is a row BAR_ROW_PX high (main.scss holds .kl-bar to it: chartFocus.test.ts).
    const after = { height: `${container.querySelectorAll('.kl-bars > li').length * BAR_ROW_PX}px`, notes: container.querySelectorAll('.kl-breakdown-note').length }
    const room = container.querySelector<HTMLElement>('.kl-breakdown-chart')?.style.minHeight
    unmount()
    return { before, after, held: room }
  }

  it('holds the place of a full chart and its note at the size they will have', async () => {
    const { before, after } = await sizes('activity')
    expect(after).toEqual({ height: '360px', notes: 1 })
    expect(before).toEqual(after)
  })

  it('shows the gender chart’s rule from the start, at the gender chart’s size', async () => {
    const { before, after } = await sizes('gender')
    expect(after).toEqual({ height: '90px', notes: 1 })
    expect(before).toEqual(after)
  })

  it('keeps the room it held when a chart comes in smaller, and remembers the chart’s size for the next visit', async () => {
    const first = await sizes('region')
    expect(first.after).toEqual({ height: '240px', notes: 0 })
    // Before it has ever been seen: every region Kiva lists, which this visit keeps.
    expect(first.before).toEqual({ height: '300px', notes: 0 })
    expect(first.held).toBe('300px')
    const second = await sizes('region')
    expect(second.before).toEqual(second.after)
    expect(second.held).toBe('240px')
  })

  it('never gives up room it held while the same chart reloads for another lender or language', async () => {
    const result = await recordedResult('region')
    let answer: (r: unknown) => void = () => {}
    useCriteriaStore.setState({ fetchBalancerData: vi.fn(() => new Promise((resolve) => (answer = resolve))) } as never)
    const { container } = render(<SliceChart sliceBy="region" label="region" />)
    await act(async () => answer(result))
    await settle()
    expect(container.querySelector<HTMLElement>('.kl-breakdown-chart')?.style.minHeight).toBe('300px')
    // 8 regions are now remembered; reloading must not shrink to them while it reads.
    act(() => useUtilsStore.setState({ lenderId: 'otherlender' }))
    expect(container.querySelector<HTMLElement>('.kl-breakdown-pending')?.style.height).toBe('300px')
  })

  it('holds at least the room it drew, whatever another tab remembers meanwhile', async () => {
    localStorage.setItem('kl_your_lending_shapes', JSON.stringify({ region: { rows: 3, cut: false } }))
    const result = await recordedResult('region')
    let answer: (r: unknown) => void = () => {}
    useCriteriaStore.setState({ fetchBalancerData: vi.fn(() => new Promise((resolve) => (answer = resolve))) } as never)
    const { container } = render(<SliceChart sliceBy="region" label="region" />)
    await act(async () => answer(result))
    await settle()
    expect(container.querySelector<HTMLElement>('.kl-breakdown-chart')?.style.minHeight).toBe('240px')
    // Another tab saves a smaller shape; this chart reloads and keeps the 8 rows it drew.
    localStorage.setItem('kl_your_lending_shapes', JSON.stringify({ region: { rows: 3, cut: false } }))
    act(() => useUtilsStore.setState({ lenderId: 'otherlender' }))
    expect(container.querySelector<HTMLElement>('.kl-breakdown-pending')?.style.height).toBe('240px')
  })

  it('keeps the room it held when the figures fail or are empty', async () => {
    for (const answer of [Promise.reject(new Error('HTTP 502')), Promise.resolve({ slices: [], total_sum: 0 })]) {
      answer.catch(() => {})
      useCriteriaStore.setState({ fetchBalancerData: vi.fn(() => answer) } as never)
      const { container, unmount } = render(<SliceChart sliceBy="activity" label="activity" />)
      await settle()
      const box = container.querySelector<HTMLElement>('.kl-breakdown-status')
      expect(box?.style.minHeight).toBe('360px')
      expect(container.querySelectorAll('.kl-breakdown-note')).toHaveLength(1)
      unmount()
    }
  })
})

describe('each chart draws on its own answer', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => {
    originalFetch = globalThis.fetch
  })
  afterEach(() => {
    cleanup()
    globalThis.fetch = originalFetch
    getKivaLoans().kill()
  })

  it('in whatever order the answers come, none waiting for another', async () => {
    createKivaLoans()
    const answers = new Map<string, ReturnType<typeof deferred<Response>>>()
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const sliceBy = new URL(String(input)).searchParams.get('sliceBy')!
      const answer = deferred<Response>()
      answers.set(sliceBy, answer)
      return answer.promise
    }) as unknown as typeof fetch
    useCriteriaStore.setState({ fetchBalancerData: storeFetchBalancerData })
    useUtilsStore.setState({ lenderId: 'examplelender' })
    const { container } = render(<YourLending />)
    await settle()
    const order = ['gender', 'partner', 'sector', 'region', 'activity', 'country']
    const drawn = () => cardStates(container).filter(([, state]) => state === 'chart').map(([title]) => title)
    const titles: Record<string, string> = { sector: en.by_sector, country: en.by_country, activity: en.by_activity, region: en.by_region, gender: en.by_gender, partner: en.by_field_partner }
    expect(drawn()).toEqual([])
    for (const [i, sliceBy] of order.entries()) {
      await act(async () => {
        answers.get(sliceBy)!.resolve(recordedResponse(`kiva-supergraph-${sliceBy}-all.json`))
      })
      await settle()
      expect(new Set(drawn())).toEqual(new Set(order.slice(0, i + 1).map((s) => titles[s])))
    }
  })
})

describe('a chart’s figures in words', () => {
  afterEach(cleanup)

  it('lists each bar’s name, count and share, for a screen reader, and labels the chart with its title', async () => {
    const kl = createKivaLoans()
    kl.lenderId = 'examplelender'
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => recordedResponse('kiva-supergraph-gender-all.json')) as unknown as typeof fetch
    const result = await kl.loadBalancerData('gender', 'all')
    globalThis.fetch = originalFetch
    kl.kill()
    useCriteriaStore.setState({ fetchBalancerData: vi.fn(async () => result) } as never)
    useUtilsStore.setState({ lenderId: 'examplelender' })
    const { container } = render(<SliceChart sliceBy="gender" label={en.by_gender} />)
    await settle()
    // Each bar is named by its figures: a button where it opens Search, a picture where it cannot.
    expect([...container.querySelectorAll('.kl-bar')].map((bar) => bar.getAttribute('aria-label'))).toEqual([
      'Female: 3,021 loans (77.5%)',
      'Male: 850 loans (21.8%)',
      'Unspecified: 26 loans (0.7%)',
    ])
    expect(screen.getByRole('list', { name: en.by_gender })).toBe(container.querySelector('ul.kl-bars'))
  })
})

describe('Kiva’s answer for a slice with no loans', () => {
  afterEach(cleanup)

  it('reads as no data, which it is, and is not reported as a failure', async () => {
    const reported: string[] = []
    vi.stubGlobal('reportError', (e: unknown) => reported.push((e as Error).message))
    const originalFetch = globalThis.fetch
    try {
      const kl = createKivaLoans()
      kl.lenderId = 'examplelender'
      globalThis.fetch = vi.fn(async () => recordedResponse('kiva-supergraph-country-active-empty.json')) as unknown as typeof fetch
      const result = await kl.loadBalancerData('country', 'active')
      kl.kill()
      useCriteriaStore.setState({ fetchBalancerData: vi.fn(async () => result) } as never)
      useUtilsStore.setState({ lenderId: 'examplelender' })
      render(<SliceChart sliceBy="country" label={en.by_country} />)
      await settle()
      expect(screen.getByText(en.no_data)).toBeInTheDocument()
      expect(reported).toEqual([])
    } finally {
      globalThis.fetch = originalFetch
      vi.unstubAllGlobals()
    }
  })
})
