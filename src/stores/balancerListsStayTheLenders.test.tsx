// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { expectProblemReports } from '../test/expectProblemReports'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { CriteriaTabs } from '../components/CriteriaTabs'
import { createKivaLoans, type Loans } from '../api/kiva'
import { useCriteriaStore } from './criteriaStore'
import { useUtilsStore } from './utilsStore'
import { resetCriteriaHistoryForTests, useCriteriaHistory } from './criteriaHistoryStore'
import { balancingState } from '../lib/balancingStatus'
import { recordedResponse } from '../test/upstream'
import type { Criteria, KivaLoan } from '../types'

/**
 * The search applies a portfolio balancer only from the current lender's own figures,
 * read from Kiva for that lender (portfolio_balancers_apply_from_the_lender_portfolio).
 * A list stored in the search was worked out from somebody's portfolio, and it reached
 * the search under another lender four ways, each reproduced by Codex (rounds 6 to 8,
 * analysis/councils/2026-12-05_mfi-direct-removal-count). While the current lender's
 * read was missing or refused that list hid loans, and the line under the count said
 * balancing was not applied. These run the real store, the real catalog and the real
 * filter, with Kiva's recorded SuperGraph answer for the first lender.
 */

// The recorded lender has loans in 79 countries, Kenya among them; Puerto Rico is not one.
const KENYA = 1
const PUERTO_RICO = 2
const mkLoan = (id: number, country: string, code: string) =>
  ({
    id, status: 'fundraising', funded_amount: 0, loan_amount: 1000, partner_id: 10,
    location: { country_code: code, country }, terms: { repayment_interval: 'Monthly' },
    kls_tags: [], themes: [], borrower_count: 1, kl_percent_women: 100, kl_still_needed: 500,
    kl_percent_funded: 50, kl_name_arr: [], kls_use_or_descr_arr: [], kl_newest_sort: 0,
    posted_date: '2026-06-01', sector: 'Retail', activity: 'Retail',
  }) as unknown as KivaLoan
const LOANS = [mkLoan(KENYA, 'Kenya', 'KE'), mkLoan(PUERTO_RICO, 'Puerto Rico', 'PR')]

const countriesIDontHave = (show = false, values?: unknown[]): Criteria =>
  ({
    loan: {},
    partner: { direct: 'both' },
    portfolio: {
      pb_country: { enabled: true, hideshow: show ? 'show' : 'hide', ltgt: 'gt', percent: 0, allactive: 'all', ...(values ? { values } : {}) },
    },
  }) as unknown as Criteria

let kl: Loans
const initialCriteria = useCriteriaStore.getState()
const originalFetch = globalThis.fetch

/** What the search shows now: the filter the result list runs, on the search in force. */
const shown = () => kl.filter(useCriteriaStore.getState().lastKnown, false).map((l) => l.id).sort((a, b) => a - b)
/** What the line under the count says (BalancingNote reads the same state). */
const line = () =>
  balancingState(useCriteriaStore.getState().lastKnown, useUtilsStore.getState().lenderId, kl.balancerFailures(), (s, i) => !!kl.balancerSlices(s, i))
const storedList = () => (useCriteriaStore.getState().lastKnown.portfolio?.pb_country as { values?: unknown } | undefined)?.values

/** Until Kiva's answer for the current lender's slice has landed, as the search asks for it. */
const answered = () =>
  waitFor(() => {
    shown()
    expect(kl.balancerPending('country', 'all')).toBe(false)
  })
const setLender = (id: string) => act(() => useUtilsStore.getState().setLenderId(id, id ? ({ lender_id: id } as never) : null))

beforeEach(() => {
  kl = createKivaLoans()
  kl.isReadyFlag = true
  kl.loansFromKiva = [...LOANS]
  // The catalog follows the lender without reading their own loans (none of these searches excludes them).
  vi.spyOn(kl, 'setLender').mockImplementation((id) => {
    kl.lenderId = id ?? ''
  })
  // Kiva answers the first lender's portfolio as recorded and refuses the second's.
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('getSuperGraphData') && url.includes('subject_id=lendera')) return recordedResponse('kiva-supergraph-country-all.json')
    return new Response('Bad Gateway', { status: 502 })
  }) as unknown as typeof fetch
  useUtilsStore.setState({ lenderId: '' })
  resetCriteriaHistoryForTests()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  globalThis.fetch = originalFetch
  kl.kill()
  useUtilsStore.setState({ lenderId: '', aiCriteriaTab: null })
  useCriteriaStore.setState(initialCriteria, true)
  window.localStorage.clear()
})

describe("another lender's list never hides loans from this lender", () => {
  it('a Portfolio-tab row write that lands after the 300 ms debounce, across a lender change', async () => {
    expectProblemReports('Reading portfolio figures from Kiva failed: HTTP 502')
    setLender('lendera')
    useCriteriaStore.setState({ lastKnown: countriesIDontHave() })
    // The Portfolio tab open, as the assistant opens it (the panel shows one tab at a time).
    useUtilsStore.setState({ aiCriteriaTab: { tab: 'portfolio', nonce: 1 } })
    const { container } = render(
      <I18nProvider>
        <MemoryRouter>
          <CriteriaTabs />
        </MemoryRouter>
      </I18nProvider>,
    )
    // The row reads the first lender's portfolio; its answer lands, and the panel's write
    // of the search waits out the debounce.
    await waitFor(() => expect(container.textContent).toMatch(/Matching: 79\./))
    // The lender changes inside that window, and Kiva refuses the new lender's portfolio.
    setLender('lenderb')
    await waitFor(() => expect(container.textContent).toMatch(/Kiva didn’t return your portfolio/))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)))
    await answered()
    expect(line()).toBe('not-read')
    expect(shown()).toEqual([KENYA, PUERTO_RICO])
    expect(storedList()).toBeUndefined()
  })

  it('a History entry recorded under another lender, restored', async () => {
    expectProblemReports('Reading portfolio figures from Kiva failed: HTTP 502')
    setLender('lenderb')
    useCriteriaHistory.setState({
      history: { entries: [{ id: 'from-a', at: Date.now(), criteria: countriesIDontHave(false, ['Kenya']) }], live: null },
    })
    act(() => useCriteriaHistory.getState().restore('from-a'))
    await answered()
    expect(line()).toBe('not-read')
    expect(shown()).toEqual([KENYA, PUERTO_RICO])
    expect(storedList()).toBeUndefined()
  })

  /**
   * Another tab writes `newer` to `key` just after this page's first read of it, before
   * the cleanup reads it again, as a second tab saving a search while this page loads
   * would. The cleanup writes what it read in the same step, so it keeps that write. It
   * does not cover a write landing between the cleanup's own read and write, which no
   * storage API makes atomic, nor the page's later saves, which rewrite the whole copy
   * from memory (last writer wins across tabs, a separate matter).
   */
  const anotherTabWritesAfterThePageReads = (key: string, newer: unknown) => {
    const read = Storage.prototype.getItem
    let done = false
    return vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      const value = read.call(this, k)
      if (k === key && !done) {
        done = true
        Storage.prototype.setItem.call(this, key, JSON.stringify(newer))
      }
      return value
    })
  }
  const entry = (id: string, values?: unknown[]) => ({ id, at: Date.now(), criteria: countriesIDontHave(false, values) })

  it('History entries stored with a list lose it on disk as the page loads, every entry, and the cleanup keeps an entry another tab wrote after the page read them', async () => {
    // 51 entries: the page keeps 50, and the 51st's list goes too.
    const stored = [...Array.from({ length: 50 }, (_, i) => entry(`e${i}`)), entry('e50', ['Kenya'])]
    window.localStorage.setItem('kl_criteria_history', JSON.stringify({ version: 1, entries: stored }))
    anotherTabWritesAfterThePageReads('kl_criteria_history', { version: 1, entries: [entry('from-b', ['Kenya']), ...stored] })
    vi.resetModules()
    const fresh = await import('./criteriaHistoryStore')
    vi.restoreAllMocks()
    expect(fresh.useCriteriaHistory.getState().history.entries.every((e) => !('values' in (e.criteria.portfolio?.pb_country ?? {})))).toBe(true)
    const disk = JSON.parse(window.localStorage.getItem('kl_criteria_history') ?? 'null')
    expect(disk.entries.map((e: { id: string }) => e.id)).toEqual(['from-b', ...stored.map((e) => e.id)])
    expect(disk.entries.filter((e: { criteria: Criteria }) => 'values' in (e.criteria.portfolio?.pb_country ?? {}))).toEqual([])
  })

  for (const version of [4, undefined]) {
    it(`a stored search copy of ${version ? `version ${version}` : 'no version'} loses its lists in memory and on disk, and the cleanup keeps a search another tab saved after the page read it`, async () => {
      const copy = (searches: Record<string, Criteria>) => ({
        state: { lastKnown: countriesIDontHave(false, ['Kenya']), savedSearches: searches, lastSwitch: null },
        ...(version ? { version } : {}),
      })
      window.localStorage.setItem('kivalens-criteria', JSON.stringify(copy({ imported: countriesIDontHave(false, ['Kenya']) })))
      anotherTabWritesAfterThePageReads('kivalens-criteria', copy({ imported: countriesIDontHave(false, ['Kenya']), fromB: countriesIDontHave(true, ['Peru']) }))
      await act(async () => useCriteriaStore.persist.rehydrate())
      vi.restoreAllMocks()
      expect(storedList()).toBeUndefined()
      expect(useCriteriaStore.getState().savedSearches.imported.portfolio?.pb_country).not.toHaveProperty('values')
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      const disk = JSON.parse(window.localStorage.getItem('kivalens-criteria') ?? 'null')
      expect(Object.keys(disk.state.savedSearches).sort()).toEqual(['fromB', 'imported'])
      expect(disk.state.lastKnown.portfolio.pb_country).not.toHaveProperty('values')
      for (const search of Object.values(disk.state.savedSearches) as Criteria[]) expect(search.portfolio?.pb_country).not.toHaveProperty('values')
    })
  }

  it('the searches earlier versions kept under their own keys lose their lists on disk as the page loads', async () => {
    window.localStorage.setItem('last_criteria', JSON.stringify(countriesIDontHave(false, ['Kenya'])))
    window.localStorage.setItem('all_criteria', JSON.stringify({ mine: countriesIDontHave(false, ['Kenya']) }))
    vi.resetModules()
    const fresh = await import('./criteriaStore')
    expect(fresh.useCriteriaStore.getState().lastKnown.portfolio?.pb_country).not.toHaveProperty('values')
    expect(JSON.parse(window.localStorage.getItem('last_criteria') ?? 'null').portfolio.pb_country).not.toHaveProperty('values')
    expect(JSON.parse(window.localStorage.getItem('all_criteria') ?? 'null').mine.portfolio.pb_country).not.toHaveProperty('values')
  })

  it('a saved search stored with a list before imports dropped them, opened', async () => {
    expectProblemReports('Reading portfolio figures from Kiva failed: HTTP 502')
    // As the browser kept it (persist version 3): imported with the sender's list.
    window.localStorage.setItem(
      'kivalens-criteria',
      JSON.stringify({ state: { lastKnown: { loan: {}, partner: {}, portfolio: {} }, savedSearches: { imported: countriesIDontHave(false, ['Kenya']) }, lastSwitch: null }, version: 3 }),
    )
    await act(async () => useCriteriaStore.persist.rehydrate())
    setLender('lenderb')
    act(() => useCriteriaStore.getState().loadSearch('imported'))
    await answered()
    expect(line()).toBe('not-read')
    expect(shown()).toEqual([KENYA, PUERTO_RICO])
    expect(storedList()).toBeUndefined()
    expect((useCriteriaStore.getState().savedSearches.imported.portfolio?.pb_country as { values?: unknown }).values).toBeUndefined()
  })

  it('an Ask KivaLens turn that lands after the lender ID is cleared, bringing a "show only" list back', async () => {
    setLender('lendera')
    // The turn began with the search as it was (a "show only" list of none), then the
    // lender cleared the ID; the assistant's set_criteria arrives last (AskKivaLens'
    // apply_criteria hands it to setCriteria as it came).
    setLender('')
    act(() => useCriteriaStore.getState().setCriteria(countriesIDontHave(true, [])))
    expect(line()).toBe('needs-lender')
    expect(shown()).toEqual([KENYA, PUERTO_RICO])
    expect(storedList()).toBeUndefined()
  })

  it('applies the lender’s own figures once they are read: the same search hides what the lender has', async () => {
    setLender('lendera')
    act(() => useCriteriaStore.getState().setCriteria(countriesIDontHave()))
    await answered()
    expect(line()).toBe('applied')
    expect(shown()).toEqual([PUERTO_RICO])
  })
})
