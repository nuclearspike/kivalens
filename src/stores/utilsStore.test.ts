/**
 * utilsStore holds cross-cutting UI state: the lender id (which unlocks
 * portfolio features), the AI widget's open/seed handshake, and misc toggles.
 * @vitest-environment jsdom
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { useUtilsStore } from './utilsStore'
import { useCriteriaStore } from './criteriaStore'
import { useLoanStore } from './loanStore'
import { getKivaLoans } from '../api/kiva'
import { held } from '../test/lateWork'

const store = () => useUtilsStore.getState()

beforeEach(() => {
  store().closeAskKl()
  store().closeLenderIdModal()
  store().clearCallout()
})

describe("a lender ID changed while the last one's profile is read", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    store().setLenderObj(null)
  })

  /** The two profile reads, answered when the test says; the catalog's own read is left out. */
  function twoReads() {
    const kl = getKivaLoans()
    vi.spyOn(kl, 'setLender').mockImplementation(() => {})
    const first = held<never>()
    const second = held<never>()
    vi.spyOn(kl, 'fetchLender').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    store().setLenderId('firstlender')
    store().setLenderId('secondlender')
    return { first, second }
  }

  it("keeps the new lender's profile when the earlier one answers last", async () => {
    const { first, second } = twoReads()
    second.resolve({ lender_id: 'secondlender', name: 'Second' } as never)
    await Promise.resolve()
    first.resolve({ lender_id: 'firstlender', name: 'First' } as never)
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(store().lenderId).toBe('secondlender')
    expect(store().lenderObj).toMatchObject({ name: 'Second' })
  })

  it.each([
    ['answers', (first: ReturnType<typeof held<never>>) => first.resolve({ lender_id: 'firstlender', name: 'Old first' } as never)],
    ['turns out not to exist', (first: ReturnType<typeof held<never>>) => first.reject({ status: 404, message: 'Not Found' })],
  ])('keeps the profile of a lender set again with a checked profile, when the first read of the same ID %s last', async (_outcome, land) => {
    const kl = getKivaLoans()
    vi.spyOn(kl, 'setLender').mockImplementation(() => {})
    const first = held<never>()
    vi.spyOn(kl, 'fetchLender').mockReturnValueOnce(first.promise).mockResolvedValue({ lender_id: 'secondlender', name: 'Second' } as never)
    store().setLenderId('firstlender')
    store().setLenderId('secondlender')
    // The lender-ID dialog checked the first ID again and sets it with its profile.
    store().setLenderId('firstlender', { lender_id: 'firstlender', name: 'New first' } as never)
    land(first)
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(store().lenderId).toBe('firstlender')
    expect(store().lenderObj).toMatchObject({ name: 'New first' })
  })

  it('keeps the profile a lender ID was just set with, when a read of that ID begun before answers last', async () => {
    const kl = getKivaLoans()
    vi.spyOn(kl, 'setLender').mockImplementation(() => {})
    const first = held<never>()
    vi.spyOn(kl, 'fetchLender').mockReturnValueOnce(first.promise)
    store().setLenderId('firstlender')
    store().setLenderId('firstlender', { lender_id: 'firstlender', name: 'New first' } as never)
    first.resolve({ lender_id: 'firstlender', name: 'Old first' } as never)
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(store().lenderObj).toMatchObject({ name: 'New first' })
  })

  it('a profile read of the same ID made on its own (as Options does) does not cancel the check that clears a missing one', async () => {
    const kl = getKivaLoans()
    vi.spyOn(kl, 'setLender').mockImplementation(() => {})
    const missing = Promise.reject({ status: 404, message: 'Not Found' })
    missing.catch(() => {})
    vi.spyOn(kl, 'fetchLender').mockReturnValue(missing)
    store().setLenderId('missinglender')
    void store().fetchLenderObj('missinglender', false)
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(store().lenderId).toBe('')
  })

  it('never clears the new lender ID because the earlier one turned out not to exist', async () => {
    const { first, second } = twoReads()
    first.reject({ status: 404, message: 'Not Found' })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(store().lenderId).toBe('secondlender')
    second.resolve({ lender_id: 'secondlender', name: 'Second' } as never)
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(store().lenderObj).toMatchObject({ name: 'Second' })
  })
})

describe('lender id', () => {
  it('stores the id', () => {
    store().setLenderId('jmcgimpsey')
    expect(store().lenderId).toBe('jmcgimpsey')
  })

  it('stores an accompanying lender object when given one', () => {
    store().setLenderId('someone', { name: 'Someone', loan_count: 12 } as never)
    expect(store().lenderObj).toMatchObject({ name: 'Someone' })
  })

  it('can be cleared back to empty', () => {
    store().setLenderId('temp')
    store().setLenderId('')
    expect(store().lenderId).toBe('')
  })

  it('setLenderObj replaces the object independently', () => {
    store().setLenderObj({ name: 'A' } as never)
    expect(store().lenderObj).toMatchObject({ name: 'A' })
    store().setLenderObj(null)
    expect(store().lenderObj).toBeNull()
  })
})

describe('lender id modal', () => {
  it('opens and closes', () => {
    store().openLenderIdModal()
    expect(store().lenderModalOpen).toBe(true)
    store().closeLenderIdModal()
    expect(store().lenderModalOpen).toBe(false)
  })
})

describe('Ask KivaLens open/seed handshake', () => {
  it('opens the panel', () => {
    store().openAskKl()
    expect(store().askKlOpen).toBe(true)
  })

  it('carries a seed prompt that is consumed exactly once', () => {
    store().openAskKl('find me vegan loans')
    expect(store().consumeAskKlSeed()).toBe('find me vegan loans')
    // A second read must not replay the prompt, or the AI would answer twice.
    expect(store().consumeAskKlSeed()).toBeNull()
  })

  it('opening without a seed yields nothing to consume', () => {
    store().openAskKl()
    expect(store().consumeAskKlSeed()).toBeNull()
  })

  it('closes', () => {
    store().openAskKl()
    store().closeAskKl()
    expect(store().askKlOpen).toBe(false)
  })
})

describe('callout (the point-at-a-control affordance)', () => {
  it('shows a target + message, then clears', () => {
    store().showCallout('nav-options', 'Set it here!')
    expect(store().aiCallout).toMatchObject({ target: 'nav-options', message: 'Set it here!' })
    store().clearCallout()
    expect(store().aiCallout).toBeNull()
  })

  it('bumps a nonce so pointing at the SAME control again re-triggers it', () => {
    store().showCallout('nav-options', 'Here!')
    const first = store().aiCallout!.nonce
    store().showCallout('nav-options', 'Here!')
    expect(store().aiCallout!.nonce).toBe(first + 1)
  })
})

describe('toggles', () => {
  it('AI widget disabled flag round-trips', () => {
    store().setAiWidgetDisabled(true)
    expect(store().aiWidgetDisabled).toBe(true)
    store().setAiWidgetDisabled(false)
    expect(store().aiWidgetDisabled).toBe(false)
  })

  it('ignores a saved open panel and pending suggestions while the assistant is hidden', () => {
    store().openAskKl('pending')
    store().setAiWidgetDisabled(true)
    store().openAskKl()
    store().openAskKl('later')
    expect(store().askKlOpen).toBe(false)
    store().setAiWidgetDisabled(false)
    expect(store().consumeAskKlSeed()).toBeNull()
    expect(store().askKlOpen).toBe(false)
  })

  it('AI server-enabled flag round-trips', () => {
    store().setAiServerEnabled(true)
    expect(store().aiServerEnabled).toBe(true)
  })

  it('defaults criteria menus to the most matches first', () => {
    expect(useUtilsStore.getInitialState().criteriaSortMode).toBe('count')
  })

  it('replaces the old automatic ABC value once, keeps other options and remembers a later ABC choice', async () => {
    const before = store()
    try {
      localStorage.setItem('kivalens-utils', JSON.stringify({
        version: 0, state: { criteriaSortMode: 'abc', showAllLoans: true, teamGraphsRaw: true },
      }))
      await useUtilsStore.persist.rehydrate()
      expect(store()).toMatchObject({ criteriaSortMode: 'count', showAllLoans: true, showAllLoansChosen: true, teamGraphsRaw: true })
      store().setCriteriaSortMode('abc')
      await useUtilsStore.persist.rehydrate()
      expect(store().criteriaSortMode).toBe('abc')
    } finally {
      useUtilsStore.setState(before, true)
    }
  })

  it.each(['abc', 'count'] as const)('criteria sort mode accepts %s', (mode) => {
    store().setCriteriaSortMode(mode)
    expect(store().criteriaSortMode).toBe(mode)
  })
})

describe('generic var bag', () => {
  it('round-trips a value', () => {
    store().setVar('answer', 42)
    expect(store().getVar('answer')).toBe(42)
  })

  it('returns undefined for a name never set', () => {
    expect(store().getVar('never-set-xyz')).toBeUndefined()
  })

  it('overwrites an existing value', () => {
    store().setVar('k', 'first')
    store().setVar('k', 'second')
    expect(store().getVar('k')).toBe('second')
  })
})

describe('changing or clearing the lender id keeps every balancer as it was set', () => {
  // No search keeps a balancer list: each balancer works its list out from the catalog's
  // lender when the search runs (portfolioBalancer in server/loanFilter.mjs), so a change
  // of lender has nothing stored to let go of.
  const balancer = () => ({ enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 10, allactive: 'all' })
  afterEach(() => {
    vi.restoreAllMocks()
    store().setLenderId('')
  })

  it('keeps the balancers on, live and in saved searches', () => {
    // Paul, 2026-09-29: switching them off here broke "Countries I Don't Have" for good.
    useCriteriaStore.setState((state) => ({
      lastKnown: { ...state.lastKnown, portfolio: { ...state.lastKnown.portfolio, pb_partner: balancer() } },
      savedSearches: { ...state.savedSearches, mine: { loan: {}, partner: {}, portfolio: { pb_country: balancer() } } },
    }) as never)
    store().setLenderId('somelender')
    store().setLenderId('otherlender')
    store().setLenderId('')

    expect(store().lenderId).toBe('')
    expect(useCriteriaStore.getState().lastKnown.portfolio.pb_partner).toEqual(balancer())
    expect((useCriteriaStore.getState().savedSearches.mine.portfolio as Record<string, unknown>).pb_country).toEqual(balancer())
  })

  it('filters the list again when the id is cleared, so a balancer stops hiding loans at once', () => {
    // Clearing an id with no read of its loans under way announces nothing from the catalog.
    vi.spyOn(getKivaLoans(), 'setLender').mockImplementation(() => {})
    const filterLoans = vi.fn()
    const saved = useLoanStore.getState().filterLoans
    useLoanStore.setState({ filterLoans })
    try {
      store().setLenderId('somelender')
      filterLoans.mockClear()
      store().setLenderId('')
      expect(filterLoans).toHaveBeenCalledTimes(1)
    } finally {
      useLoanStore.setState({ filterLoans: saved })
    }
  })
})

describe('another lender set while a stored search holds no portfolio', () => {
  it('still tells the catalog the new lender, and reports nothing', () => {
    // A loan-only import has no portfolio group at all.
    const reported: string[] = []
    vi.stubGlobal('reportError', (e: unknown) => reported.push((e as Error).message))
    try {
      useCriteriaStore.setState((state) => ({
        savedSearches: { ...state.savedSearches, loanOnly: { loan: { sector: ['Agriculture'] } } },
      }) as never)
      store().setLenderId('somelender')
      store().setLenderId('otherlender')
      expect(store().lenderId).toBe('otherlender')
      expect(getKivaLoans().lenderId).toBe('otherlender')
      expect(reported).toEqual([])
    } finally {
      store().setLenderId('')
      useCriteriaStore.setState((state) => {
        const { loanOnly: _gone, ...rest } = state.savedSearches as Record<string, unknown>
        void _gone
        return { savedSearches: rest } as never
      })
      vi.unstubAllGlobals()
    }
  })
})
