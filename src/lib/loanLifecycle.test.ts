import { afterEach, describe, expect, it, vi } from 'vitest'
import { createState, handleApi, handleRss, prepareData, processLoan, rehydrateWarmCache, snapshotOf, startRefresh } from '../../server/klCore.mjs'
import { observeFundedLoans, recentlyFunded, RECENTLY_FUNDED_TTL_MS } from '../../server/loanLifecycle.mjs'
import { buildSystemPrompt, execTool } from '../../server/aiChat.mjs'
import { pageMeta, shellLookup } from '../../server/pageMeta.mjs'
import { configureRuntime, resetRuntime } from '../../server/runtime.mjs'
import { recorded, recordedResponse } from '../test/upstream'

async function graph(state: ReturnType<typeof createState>, ids: number[], refresh = false): Promise<any> {
  const response = await handleApi(state, new Request('http://www.kivalens.org/graphql', {
    method: 'POST',
    body: JSON.stringify({ query: `{loans(ids:[${ids.join(',')}],refresh:${refresh}){id status description{texts{en}}}}` }),
  }))
  return response!.json()
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('selected loan lifecycle', () => {
  it('resolves a borrower who funded out of the catalog against Kiva instead of returning an empty success', async () => {
    const upstream = vi.fn(async (_url: string | URL | Request) => Response.json({ loans: [{
      id: 3237744, name: 'Francisco', status: 'funded', loan_amount: 175, funded_amount: 175,
      funded_date: new Date(Date.now() - 60_000).toISOString(),
      description: { texts: { en: 'Francisco wants to light his home with a solar kit.' } },
      terms: { scheduled_payments: [] },
    }] }))
    vi.stubGlobal('fetch', upstream)
    const result = await graph(createState(), [3237744])
    expect(result.data.loans).toHaveLength(1)
    expect(result.data.loans[0]).toMatchObject({ id: 3237744, status: 'funded', funded_amount: 175,
      description: { texts: { en: 'Francisco wants to light his home with a solar kit.' } } })
    expect(String(upstream.mock.calls[0]?.[0])).toContain('api.kivaws.org/v1/loans/3237744.json')
  })

  it.each(['funded', 'expired', 'fundraising'])('resolves %s without inferring status from the expiration date or amount', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ loans: [{ id: 1, status,
      loan_amount: 100, funded_amount: 100, planned_expiration_date: '2020-01-01' }] })))
    expect((await graph(createState(), [1])).data.loans[0].status).toBe(status)
  })

  it.each([404, 410])('returns unavailable for an explicit Kiva HTTP %s, not funded', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
    const state = createState()
    expect((await graph(state, [1])).data.loans[0]).toMatchObject({ id: 1, status: 'unavailable', kl_status_source: 'kiva' })
    expect(state.recentlyFunded).toEqual([])
  })

  it.each([429, 403, 503])('keeps HTTP %s uncertain and retryable', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
    const state = createState()
    expect((await graph(state, [1])).data.loans[0]).toMatchObject({ id: 1, status: 'unknown', kl_lookup_error: 'upstream_unavailable' })
    expect(state.loanDetailRequests.size).toBe(0)
    expect(state.recentlyFunded).toEqual([])
  })

  it.each([{}, { loans: [] }, { loans: [{ id: 99, status: 'funded' }] }, { loans: [{ id: 1, status: 'future-status' }] }])('does not mistake malformed/mismatched/unknown data for verified funding', async body => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)))
    const detail = (await graph(createState(), [1])).data.loans[0]
    expect(detail.status).toBe('unknown')
    expect(detail.kl_lookup_error).toBeTruthy()
  })

  it('refreshes a cached fundraising selection and can correct a later funding reversal', async () => {
    const state = createState()
    state.allLoans = [{ id: 1, status: 'fundraising', funded_amount: 25, loan_amount: 100,
      description: { texts: { en: 'Old story' } }, kl_repayments: [], kl_processed: new Date() }]
    const upstream = vi.fn()
      .mockResolvedValueOnce(Response.json({ loans: [{ id: 1, status: 'funded', funded_amount: 100,
        funded_date: new Date().toISOString(), description: { texts: { en: 'Public story' } } }] }))
      .mockResolvedValueOnce(Response.json({ loans: [{ id: 1, status: 'fundraising', funded_amount: 50 }] }))
    vi.stubGlobal('fetch', upstream)
    expect((await graph(state, [1])).data.loans[0].description.texts.en).toBe('Old story')
    expect(upstream).not.toHaveBeenCalled()
    expect((await graph(state, [1], true)).data.loans[0].status).toBe('funded')
    expect(state.recentlyFunded).toHaveLength(1)
    expect((await graph(state, [1], true)).data.loans[0].status).toBe('fundraising')
    expect(state.recentlyFunded).toEqual([])
  })

  it('preserves available cached story but flags it unverified after a failed check', async () => {
    const state = createState()
    state.allLoans = [{ id: 1, status: 'fundraising', description: { texts: { en: 'Cached story' } } }]
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network') }))
    expect((await graph(state, [1], true)).data.loans[0]).toMatchObject({
      status: 'unknown', kl_lookup_error: 'upstream_unavailable', description: { texts: { en: 'Cached story' } },
    })
  })

  it('shares in-flight lookups, then releases every public detail on completion', async () => {
    let finish!: (response: Response) => void
    const upstream = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', upstream)
    const state = createState()
    const a = graph(state, [1])
    const b = graph(state, [1])
    // Both requests read their bodies, then reach the lookup, before Kiva answers.
    await vi.waitFor(() => expect(upstream).toHaveBeenCalled())
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(state.loanDetailRequests.size).toBe(1)
    expect(upstream).toHaveBeenCalledTimes(1)
    finish(Response.json({ loans: [{ id: 1, status: 'funded' }] }))
    await Promise.all([a, b])
    expect(state.loanDetailRequests.size).toBe(0)
    expect(state.allLoans).toEqual([])
  })

  it('splits a batch-wide 404 so one removed loan does not conceal a valid borrower', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/1,2.json') || url.includes('/2.json')
      ? new Response('', { status: 404 }) : Response.json({ loans: [{ id: 1, status: 'funded' }] })))
    const result = (await graph(createState(), [1, 2])).data.loans
    expect(result.map((loan: { status: string }) => loan.status)).toEqual(['funded', 'unavailable'])
  })
})

const listing = recorded('kiva-search-page.json').loans!
const details = recorded('kiva-loan-details.json').loans!
// Kiva labels its JSON text/html.
const kivaJson = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'text/html; charset=utf-8' } })
const detailIds = (url: string) => /\/v1\/loans\/([\d,]+)\.json/.exec(url)?.[1].split(',').map(Number)

function serveListing(loans = listing) {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans })
    const wanted = detailIds(url)
    if (wanted) return kivaJson({ loans: details.filter((loan) => wanted.includes(loan.id)) })
    if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
    if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
    if (url.includes('docs.google.com')) return new Response('', { status: 404 })
    throw new Error(`unexpected request: ${url}`)
  }))
}

/** A server that published Kiva's recorded loans, and the snapshot it saved for the next start. */
async function publishedSnapshot() {
  serveListing()
  const live = createState()
  await prepareData(live, () => {})
  clearTimeout(live.snapshotTimer)
  expect(live.allLoans.map((loan: { id: number }) => loan.id).sort()).toEqual(details.map((loan) => loan.id).sort())
  return { live, snapshot: snapshotOf(live)! }
}

// After a restart the server answers from its warm-start snapshot until its first refresh publishes
// (about four minutes in production). Until the snapshot's pages are expanded or the refresh stages
// its own loans, state.allLoans holds each loan's story and schedule alone; the expanded pages carry
// the snapshot's status and figures, which this process never checked. Neither may be passed off as
// a checked status.
describe('a loan asked about right after a restart', () => {
  /** The restarted server: warm from the snapshot, its own refresh still downloading. */
  /** Kiva's answer for these ids, as recorded unless a test says what changed since. */
  type Answer = (wanted: number[]) => Response | Promise<Response>
  const asRecorded: Answer = (wanted) => kivaJson({ loans: details.filter((loan) => wanted.includes(loan.id)) })

  async function restarted(snapshot: unknown, answer: Answer = asRecorded) {
    configureRuntime({ snapshots: { save: async () => {}, load: async () => snapshot } })
    const lookups: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      const wanted = detailIds(url)
      if (!wanted) return new Promise<Response>(() => {}) // the refresh's own downloads never finish here
      lookups.push(url)
      return answer(wanted)
    }))
    const state = createState()
    const refresh = startRefresh(state, () => {})
    await vi.waitFor(() => expect(state.ready).toBe(true))
    return { state, lookups, stop: () => refresh.stop() }
  }

  afterEach(() => resetRuntime())

  it('serves RSS from the saved pages on restart and omits loans since found closed', async () => {
    const { live, snapshot } = await publishedSnapshot()
    const { state, stop } = await restarted(snapshot, () => new Response('', { status: 404 }))
    try {
      vi.useFakeTimers()
      const request = new Request('https://www.kivalens.org/rss?direct=both&sector=Agriculture&link_to=kivalens')
      const expected = (await (await handleRss(live, request))!.text()).match(/<item>[\s\S]*?<\/item>/g)
      expect(expected).toHaveLength(1)
      const feed = async () => {
        const response = handleRss(state, request)
        await vi.advanceTimersByTimeAsync(500)
        const result = await Promise.race([response, Promise.resolve(null)])
        expect(result?.status).toBe(200)
        return result!
      }
      const cached = await feed()
      expect(cached.headers.get('cache-control')).toBe('no-store')
      expect((await cached.text()).match(/<item>[\s\S]*?<\/item>/g)).toEqual(expected)
      expect(state.rssReady).toBe(false)
      const id = listing.find(loan => loan.sector === 'Agriculture')!.id
      await graph(state, [id], true)
      expect(await (await feed()).text()).not.toContain('<item>')
    } finally { stop() }
  })

  it('answers a legacy RSS request that arrived before the snapshot, without waiting for the first refresh', async () => {
    const { snapshot } = await publishedSnapshot()
    let deliver!: (s: unknown) => void
    configureRuntime({ snapshots: { save: async () => {}, load: () => new Promise(resolve => { deliver = resolve }) } })
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    vi.useFakeTimers()
    const state = createState()
    const refresh = startRefresh(state, () => {})
    try {
      const criteria = { partner: { direct: 'both' }, loan: { sector: 'Retail' }, feed: { name: 'My retail loans' } }
      const request = new Request('https://www.kivalens.org/rss/' + encodeURIComponent(JSON.stringify(criteria)))
      const pending = handleRss(state, request)
      deliver(snapshot)
      await vi.advanceTimersByTimeAsync(500)
      const response = await Promise.race([pending, Promise.resolve(null)])
      expect(response?.status).toBe(200)
      const body = await response!.text()
      expect(body).toContain('<title>My retail loans</title>')
      expect(body).toContain('/rss_click/kiva/' + listing.find(loan => loan.sector === 'Retail')!.id)
      expect(body.match(/<item>/g)).toHaveLength(1)
    } finally { refresh.stop() }
  })

  it('keeps the last published RSS batch through a failed refresh and switches only at publication', async () => {
    const { snapshot } = await publishedSnapshot()
    configureRuntime({ snapshots: { save: async () => {}, load: async () => snapshot } })
    serveListing(listing.slice(0, 1))
    const state = createState()
    const feed = () => handleRss(state, new Request('https://www.kivalens.org/rss?direct=both'))
    const items = async (response: Response | null) => (await response!.text()).match(/<item>/g)?.length
    let staged!: ReturnType<typeof feed>
    const refresh = startRefresh(state, line => {
      if (line.includes('after compress')) {
        staged = feed()
        throw new Error('stop before publication')
      }
    })
    try {
      await vi.waitFor(() => expect(state.building).toBe(false))
      expect(state.rssReady).toBe(false)
      expect(state.allLoans).toHaveLength(1)
      expect(await items(await staged)).toBe(listing.length)
      expect(await items(await feed())).toBe(listing.length)
      await prepareData(state, () => {})
      expect(state.batch).toBe(snapshot.batch + 1)
      const published = await feed()
      expect(published!.headers.get('cache-control')).toBe('public, max-age=300')
      expect(await items(published)).toBe(1)
    } finally { refresh.stop() }
  })

  it('checks the status with Kiva instead of answering "unknown" from the warm start', async () => {
    const { snapshot } = await publishedSnapshot()
    const { state, lookups, stop } = await restarted(snapshot)
    try {
      const kiva = details[0]
      // What the warm start holds for it: the story and the schedule, and nothing to vouch for a status.
      const held = state.allLoans.find((loan: { id: number }) => loan.id === kiva.id)
      expect(held.description.texts.en).toBeTruthy()
      expect(held.kl_repayments.length).toBeGreaterThan(0)
      expect(held).not.toHaveProperty('status')
      expect(held).not.toHaveProperty('loan_amount')
      expect(held).not.toHaveProperty('kl_processed')
      const [answer] = (await graph(state, [kiva.id])).data.loans
      expect(answer).toMatchObject({ id: kiva.id, status: 'fundraising', kl_status_source: 'kiva',
        loan_amount: kiva.loan_amount, funded_amount: kiva.funded_amount })
      expect(answer.kl_status_checked_at).toEqual(expect.any(String))
      expect(answer.kl_lookup_error).toBeUndefined()
      expect(answer.description.texts.en).toBe((kiva.description as { texts: { en: string } }).texts.en)
      expect(lookups.map(detailIds)).toEqual([[kiva.id]])
      // The page head for its address names it as a loan not yet loaded, not " · KivaLens".
      expect(pageMeta({ pathname: `/loans/${kiva.id}`, lookup: shellLookup(state, `/loans/${kiva.id}`) }).title)
        .toBe(`Loan ${kiva.id} · KivaLens`)
    } finally { stop() }
  })

  it('still checks with Kiva once the warm pages are expanded: the snapshot cannot vouch for a status', async () => {
    const { snapshot } = await publishedSnapshot()
    const { state, lookups, stop } = await restarted(snapshot)
    try {
      expect(rehydrateWarmCache(state)).toBe(true) // what an Ask KivaLens question during the window does
      const held = state.allLoans.find((loan: { id: number }) => loan.id === details[1].id)
      expect(held).toMatchObject({ status: 'fundraising', loan_amount: details[1].loan_amount })
      expect(held).not.toHaveProperty('kl_processed') // the snapshot's figures, never checked by this process
      const [answer] = (await graph(state, [details[1].id])).data.loans
      expect(answer).toMatchObject({ status: 'fundraising', kl_status_source: 'kiva' })
      expect(lookups.map(detailIds)).toEqual([[details[1].id]])
    } finally { stop() }
  })

  it('answers from the catalog, without asking Kiva, for loans its own refresh checked', async () => {
    const { live } = await publishedSnapshot()
    const asked = vi.fn()
    vi.stubGlobal('fetch', asked)
    const [answer] = (await graph(live, [details[2].id])).data.loans
    expect(answer).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    expect(answer.kl_status_checked_at).toEqual(expect.any(String))
    expect(asked).not.toHaveBeenCalled()
  })

  // The snapshot says fundraising for every loan in it; Kiva's answer is the one that counts,
  // before the warm pages are expanded and after.
  const funded = (l: Record<string, unknown>) => ({ ...l, status: 'funded', funded_amount: l.loan_amount, funded_date: new Date(Date.now() - 60_000).toISOString() })
  const expired = (l: Record<string, unknown>) => ({ ...l, status: 'expired' })
  it.each([
    ['funded', funded, 'story-only'], ['expired', expired, 'story-only'],
    ['funded', funded, 'expanded'], ['expired', expired, 'expanded'],
  ] as const)('reports a loan that was %s since the snapshot as Kiva says (%s warm record)', async (status, change, held) => {
    const { snapshot } = await publishedSnapshot()
    const { state, stop } = await restarted(snapshot, (wanted) =>
      kivaJson({ loans: details.filter((loan) => wanted.includes(loan.id)).map(change) }))
    try {
      if (held === 'expanded') expect(rehydrateWarmCache(state)).toBe(true)
      const [answer] = (await graph(state, [details[0].id])).data.loans
      expect(answer).toMatchObject({ status, kl_status_source: 'kiva' })
      expect(state.recentlyFunded.map((entry: { id: number }) => entry.id)).toEqual(status === 'funded' ? [details[0].id] : [])
    } finally { stop() }
  })

  it('reports a loan Kiva no longer has as unavailable', async () => {
    const { snapshot } = await publishedSnapshot()
    const { state, stop } = await restarted(snapshot, () => new Response('', { status: 404 }))
    try {
      expect((await graph(state, [details[0].id])).data.loans[0]).toMatchObject({ status: 'unavailable', kl_status_source: 'kiva' })
    } finally { stop() }
  })

  it('says it could not check, and keeps the story, when Kiva does not answer', async () => {
    const { snapshot } = await publishedSnapshot()
    const { state, stop } = await restarted(snapshot, () => { throw new TypeError('fetch failed') })
    try {
      const [answer] = (await graph(state, [details[0].id])).data.loans
      expect(answer).toMatchObject({ status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'upstream_unavailable' })
      expect(answer.description.texts.en).toBe((details[0].description as { texts: { en: string } }).texts.en)
    } finally { stop() }
  })

  // Ask KivaLens expands the warm pages when a chat starts. A snapshot that lands after that, or an
  // expand that fails, leaves story-only records in allLoans; the loan tools must not read them as loans.
  it('gives Ask KivaLens the whole loan when the snapshot lands after the chat began', async () => {
    const { snapshot } = await publishedSnapshot()
    const early = createState()
    expect(rehydrateWarmCache(early)).toBe(false) // the chat's own expand, before the snapshot is in
    const { state, stop } = await restarted(snapshot)
    try {
      const id = details[0].id
      const sctx = { state, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
      const selected = await execTool('get_selected_loan', {}, sctx, () => {})
      expect(selected).toMatchObject({ id, name: details[0].name, status: 'fundraising', loan_amount: details[0].loan_amount })
      const events: unknown[] = []
      await execTool('add_to_basket', { loanId: id }, sctx, (e: unknown) => events.push(e))
      expect(events).toEqual([{ type: 'add_to_basket', loanId: id }])
    } finally { stop() }
  })

  it('tells Ask KivaLens the loan data is loading, rather than passing it a loan with no name or status', async () => {
    const { snapshot } = await publishedSnapshot()
    const { state, stop } = await restarted(snapshot)
    try {
      state.warmRehydrated = true // an expand that failed is not tried again
      const id = details[0].id
      const sctx = { state, lenderId: null, selectedLoanId: id, criteria: null, basket: [], readyDeadline: Date.now() }
      for (const name of ['get_selected_loan', 'get_loan_details']) {
        const result = await execTool(name, { loanId: id }, sctx, () => {})
        expect(result).toMatchObject({ ready: false })
        expect(result).not.toHaveProperty('name')
      }
      const events: unknown[] = []
      expect(await execTool('add_to_basket', { loanId: id }, sctx, (e: unknown) => events.push(e))).toMatchObject({ ready: false })
      expect(await execTool('add_to_basket', { name: String(details[0].name) }, sctx, (e: unknown) => events.push(e))).toMatchObject({ ready: false })
      expect(events).toEqual([])
      expect(buildSystemPrompt(state, null, null, { selectedLoanId: id })).not.toContain('SELECTED LOAN — the user is viewing THIS loan')
    } finally { stop() }
  })

  // The first refresh after a warm start holds its whole live loans while it settles ages and
  // compresses its pages, and keeps them if it then fails; filterableLoans waits for publication.
  it.each([
    ['staged but not yet published', { liveStaged: true }],
    ['left by a refresh that failed after staging, with no expand possible', { liveStaged: false, warmRehydrated: true }],
  ])('lets Ask KivaLens use whole loans %s', async (_, flags) => {
    const { live } = await publishedSnapshot()
    Object.assign(live, { filterableLoans: false }, flags)
    const id = details[0].id
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [], readyDeadline: Date.now() }
    expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, name: details[0].name, status: 'fundraising' })
    expect(await execTool('get_loan_details', { loanId: id }, sctx, () => {})).toMatchObject({ id, name: details[0].name })
    const events: unknown[] = []
    expect(await execTool('add_to_basket', { loanId: id }, sctx, (e: unknown) => events.push(e))).toMatchObject({ ok: true })
    expect(events).toEqual([{ type: 'add_to_basket', loanId: id }])
    expect(buildSystemPrompt(live, null, null, { selectedLoanId: id })).toContain('SELECTED LOAN — the user is viewing THIS loan')
  })

  // allLoans can be replaced while a tool awaits: by a late snapshot's story-only records, or by the
  // next batch's version of the same loan. The answer comes from the one record the tool checked.
  it.each([
    ['a late snapshot\u2019s story-only records', (l: Record<string, unknown>) => ({ id: l.id, description: { texts: { en: 'From the snapshot.' } }, kl_repayments: [] })],
    ['the next batch\u2019s version of each loan', (l: Record<string, unknown>) => ({ ...l, name: 'Renamed', description: { texts: { en: 'A newer story.' } } })],
  ])('answers from the record it checked when allLoans is replaced by %s before it resumes', async (_, replace) => {
    const { live } = await publishedSnapshot()
    const id = details[0].id
    const story = (details[0].description as { texts: { en: string } }).texts.en
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    for (const name of ['get_selected_loan', 'get_loan_details']) {
      const kept = live.allLoans
      const pending = execTool(name, { loanId: id }, sctx, () => {})
      live.allLoans = kept.map(replace)
      const result = await pending
      live.allLoans = kept
      expect(result).toMatchObject({ id, name: details[0].name, description: story })
    }
  })

  it('looks again after waiting: a snapshot that lands while a loan tool waits is expanded and used', async () => {
    const { snapshot } = await publishedSnapshot()
    let deliver!: (s: unknown) => void
    configureRuntime({ snapshots: { save: async () => {}, load: () => new Promise((resolve) => (deliver = resolve)) } })
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const state = createState()
    const refresh = startRefresh(state, () => {})
    try {
      const id = details[0].id
      const sctx = { state, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
      const selected = execTool('get_selected_loan', {}, sctx, () => {})
      const detail = execTool('get_loan_details', { loanId: id }, sctx, () => {})
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(state.allLoans).toEqual([]) // both tools are waiting: nothing has landed yet
      deliver(snapshot)
      expect(await selected).toMatchObject({ id, name: details[0].name, status: 'fundraising' })
      expect(await detail).toMatchObject({ id, name: details[0].name, status: 'fundraising' })
    } finally { refresh.stop() }
  })
})

describe('three-hour ID/timestamp-only funding record', () => {
  it('expires at the exact three-hour boundary and never extends retention on another observation', () => {
    const state = createState()
    const now = Date.parse('2026-09-05T08:00:00Z')
    const funded = { id: 1, status: 'funded', funded_date: new Date(now - 60_000).toISOString() }
    observeFundedLoans(state, [funded], now)
    observeFundedLoans(state, [funded], now + 60_000)
    expect(recentlyFunded(state, now + RECENTLY_FUNDED_TTL_MS - 60_001)).toEqual([{ id: 1, fundedAt: funded.funded_date }])
    expect(recentlyFunded(state, now + RECENTLY_FUNDED_TTL_MS - 60_000)).toEqual([])
  })

  it('stores no borrower content and rejects missing, future, stale, or non-funded timestamps', () => {
    const state = createState()
    const now = Date.now()
    const records = [
      { id: 1, status: 'funded', funded_date: new Date(now).toISOString(), name: 'Not retained', description: { texts: { en: 'Not retained' } } },
      { id: 2, status: 'funded' },
      { id: 3, status: 'funded', funded_date: new Date(now + 1).toISOString() },
      { id: 4, status: 'funded', funded_date: new Date(now - RECENTLY_FUNDED_TTL_MS).toISOString() },
      { id: 5, status: 'expired', funded_date: new Date(now).toISOString() },
      { id: 6, status: 'fundraising', funded_date: new Date(now).toISOString(), basket_amount: 1000 },
    ]
    observeFundedLoans(state, records, now)
    expect(state.recentlyFunded).toEqual([{ id: 1, fundedAt: records[0].funded_date }])
  })

  it('forgets the ask behind an entry when the entry expires', () => {
    const state = createState()
    const now = Date.parse('2026-09-05T08:00:00Z')
    observeFundedLoans(state, [{ id: 1, status: 'funded', funded_date: new Date(now - 60_000).toISOString() }], now, 5)
    expect([...state.recentlyFundedAsks]).toEqual([[1, 5]])
    expect(state.recentlyFunded).toEqual([{ id: 1, fundedAt: new Date(now - 60_000).toISOString() }])
    recentlyFunded(state, now + RECENTLY_FUNDED_TTL_MS)
    expect(state.recentlyFunded).toEqual([])
    expect(state.recentlyFundedAsks.size).toBe(0)
  })

  it('serves a detached pruned array over the shared endpoint with no HTTP cache', async () => {
    const state = createState()
    state.recentlyFunded = [{ id: 1, fundedAt: new Date().toISOString() }, { id: 2, fundedAt: '2000-01-01' }]
    const response = await handleApi(state, new Request('http://www.kivalens.org/api/recently-funded'))
    expect(response).toBeInstanceOf(Response)
    expect(await response!.json()).toEqual([state.recentlyFunded[0]])
    expect(response!.headers.get('Cache-Control')).toBe('no-store')
    const detached = recentlyFunded(state)
    detached[0].id = 99
    expect(state.recentlyFunded[0].id).toBe(1)
  })
})

// The catalog holds a loan as fundraising until the next refresh publishes. A lookup that finds it
// closed in the meantime is the newer word, and every later answer keeps to it: /graphql asks Kiva
// again (as it will once the refresh drops the loan) and Ask KivaLens and RSS neither offer nor add it.
describe('a catalog loan a lookup found closed', () => {
  // Kiva's answers, as recorded: a loan funded on 2026-11-01 (outside the three-hour funding record)
  // with its earlier answer from while it raised money, and a loan Kiva reports expired.
  const closedRecording = recorded('kiva-loan-details-closed.json')
  const [fundedLater, expiredLater] = closedRecording.loans!
  const [fundedBefore] = closedRecording.earlier!
  type Live = ReturnType<typeof createState>
  const otherLoan = (live: Live) => live.allLoans.find((l: { id: number }) => ![fundedLater.id, expiredLater.id].includes(l.id))
  const closedAnswers = {
    funded: { id: () => fundedLater.id, answer: () => kivaJson({ loans: [fundedLater] }) },
    expired: { id: () => expiredLater.id, answer: () => kivaJson({ loans: [expiredLater] }) },
    // Kiva's answer for a loan id it does not have: a 404, which a one-loan lookup reads as unavailable.
    unavailable: { id: (live: Live) => otherLoan(live).id, answer: () => recordedResponse('kiva-loan-unknown-id.json') },
  }
  type Closed = keyof typeof closedAnswers
  const kinds = Object.keys(closedAnswers) as Closed[]

  /**
   * The published catalog with the two closed loans as a refresh held them while they raised money:
   * the funded one as Kiva recorded it then, the expired one rebuilt from its later answer.
   */
  async function catalog() {
    const { live } = await publishedSnapshot()
    expect(fundedBefore).toMatchObject({ id: fundedLater.id, status: 'fundraising' })
    expect(fundedLater.status).toBe('funded')
    expect(expiredLater.status).toBe('expired')
    live.allLoans = live.allLoans.filter((l: { id: number }) => ![fundedLater.id, expiredLater.id].includes(l.id))
      .concat(processLoan(fundedBefore).loan, processLoan({ ...expiredLater, status: 'fundraising' }).loan)
    return live
  }

  /** What every reader is told about the loan (knownClosed): its closed status, or null. */
  const known = async (live: Live, id: number) => (await import('../../server/loanLifecycle.mjs')).knownClosed(live, id)
  /** A refresh:false request while Kiva is down: unverified, never the catalog's fundraising. */
  const askedWhileDown = async (live: Live, id: number) => {
    kivaDown()
    expect((await graph(live, [id])).data.loans[0]).toMatchObject({ id, status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'upstream_unavailable' })
  }

  /** Kiva answers every lookup with `answer`; the urls asked are returned. */
  function kivaAnswers(answer: () => Response | Promise<Response>) {
    const asked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => { asked.push(String(input)); return answer() }))
    return asked
  }
  const kivaDown = () => kivaAnswers(() => { throw new TypeError('fetch failed') })
  /** A Kiva answer held back until `release` is called. */
  function heldBack(answer: () => Response) {
    let release!: () => void
    const ready = new Promise<void>((resolve) => (release = resolve))
    return { answer: async () => { await ready; return answer() }, release }
  }

  /** A refresh:true lookup of a loan that Kiva reports closed, as a lender opening its page makes. */
  async function lookUpClosed(live: Live, kind: Closed) {
    const id = closedAnswers[kind].id(live)
    kivaAnswers(closedAnswers[kind].answer)
    const [first] = (await graph(live, [id], true)).data.loans
    expect(first).toMatchObject({ id, status: kind, kl_status_source: 'kiva' })
    return first
  }

  it.each(kinds)('answers %s, not the catalog’s fundraising, when asked again without refresh', async (kind) => {
    const live = await catalog()
    const id = closedAnswers[kind].id(live)
    const [before] = (await graph(live, [id])).data.loans
    expect(before).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    await lookUpClosed(live, kind)
    const asked = kivaAnswers(closedAnswers[kind].answer)
    const [next] = (await graph(live, [id])).data.loans
    expect(next).toMatchObject({ id, status: kind, kl_status_source: 'kiva' })
    expect(asked.map(detailIds)).toEqual([[id]])
    expect(recentlyFunded(live)).toEqual([]) // beyond the three-hour funding record
  })

  it.each(kinds)('answers a loan found %s unverified, never from the catalog, when Kiva cannot be asked again', async (kind) => {
    const live = await catalog()
    const first = await lookUpClosed(live, kind)
    kivaDown()
    const [next] = (await graph(live, [first.id])).data.loans
    expect(next).toMatchObject({ id: first.id, status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'upstream_unavailable' })
    const held = live.allLoans.find((loan: { id: number }) => loan.id === first.id)
    expect(next.description.texts.en).toBe(held.description.texts.en)
    expect(await known(live, first.id)).toMatchObject({ status: kind, checkedAt: first.kl_status_checked_at })
  })

  it('keeps only the id, the status, its order and when it was checked; for a loan it does not hold, only until the lookup deadline', async () => {
    const live = await catalog()
    const first = await lookUpClosed(live, 'funded')
    kivaAnswers(() => recordedResponse('kiva-loan-unknown-id.json'))
    const [gone] = (await graph(live, [999999999], true)).data.loans // not in the catalog
    expect([...live.lookupStatuses]).toEqual([
      [first.id, { status: 'funded', ask: expect.any(Number), checkedAt: first.kl_status_checked_at }],
      [999999999, { status: 'unavailable', ask: expect.any(Number), checkedAt: gone.kl_status_checked_at }],
    ])
    vi.useFakeTimers({ now: Date.now() + 21_000, toFake: ['Date'] })
    kivaDown()
    await refreshed(live, (line) => { if (line.startsWith('Fetching partners')) throw new Error('no refresh, only its prune') })
    expect([...live.lookupStatuses.keys()]).toEqual([first.id])
  })

  it('forgets a closed status once a later lookup finds the loan fundraising again', async () => {
    const live = await catalog()
    const first = await lookUpClosed(live, 'funded')
    kivaAnswers(() => kivaJson({ loans: [fundedBefore] })) // Kiva's earlier answer, standing in for a reversal
    expect((await graph(live, [first.id], true)).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'kiva' })
    const asked = kivaAnswers(() => { throw new Error('the catalog answers this') })
    expect((await graph(live, [first.id])).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    expect(asked).toEqual([])
  })

  it('ranks Kiva’s answers by when they were asked: an older lookup arriving later does not undo a newer one', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const other = otherLoan(live).id
    // An older request for two loans, its answer (both fundraising, as recorded earlier) held back.
    const older = heldBack(() => kivaJson({ loans: [fundedBefore, ...details.filter((l) => l.id === other)] }))
    kivaAnswers(older.answer)
    const pending = graph(live, [id, other], true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    // A newer lookup of the one loan, answered at once: funded.
    await lookUpClosed(live, 'funded')
    older.release()
    // The older request's own answer meets the newer word before it is sent.
    const answers = (await pending).data.loans
    expect(answers[0]).toMatchObject({ id, status: 'funded', kl_status_source: 'earlier_lookup' })
    expect(answers[1]).toMatchObject({ id: other, status: 'fundraising', kl_status_source: 'kiva' })
    await askedWhileDown(live, id)
    expect(await known(live, id)).toMatchObject({ status: 'funded' })
  })

  it('does not let a lookup asked for before a refresh\u2019s listing hide the loan once it publishes', async () => {
    const live = await catalog()
    const id = otherLoan(live).id // a loan the refresh lists again
    const old = heldBack(() => recordedResponse('kiva-loan-unknown-id.json'))
    kivaAnswers(old.answer)
    const pending = graph(live, [id], true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    refreshKiva()
    await refreshed(live) // lists the loan, fundraising, after the lookup was asked for
    old.release()
    expect((await pending).data.loans[0]).toMatchObject({ id, status: 'fundraising', kl_status_source: 'catalog' })
    expect(live.lookupStatuses.has(id)).toBe(false) // nothing newer than the catalog to keep
    const none = kivaAnswers(() => { throw new Error('the catalog answers this') })
    expect((await graph(live, [id])).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    expect(none).toEqual([])
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'fundraising' })
  })

  it('does not let an older funded answer bring back the funding record after a newer fundraising one', async () => {
    const live = await catalog()
    const id = fundedLater.id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    const other = otherLoan(live).id
    const old = heldBack(closedAnswers.funded.answer)
    kivaAnswers(old.answer)
    const pending = graph(live, [id], true)
    await new Promise((resolve) => setImmediate(resolve))
    // A newer lookup (of two loans, so it is not joined to the one in flight): fundraising, as recorded earlier.
    kivaAnswers(() => kivaJson({ loans: [fundedBefore, ...details.filter((l) => l.id === other)] }))
    expect((await graph(live, [id, other], true)).data.loans[0]).toMatchObject({ status: 'fundraising' })
    old.release()
    expect((await pending).data.loans[0]).toMatchObject({ status: 'fundraising' })
    expect(recentlyFunded(live)).toEqual([])
    expect(await (await handleApi(live, new Request('http://www.kivalens.org/api/recently-funded')))!.json()).toEqual([])
  })

  it('leaves a loan known closed out of /api/since, which can send a loan only as fundraising', async () => {
    const live = await catalog()
    refreshKiva()
    // The delta uses a strict timestamp comparison. Fast runs can process both
    // batches in one millisecond, so give batch 2 its own instant.
    vi.useFakeTimers({ now: Date.now() + 1000, toFake: ['Date'] })
    await refreshed(live)
    const since = async () => ((await (await handleApi(live, new Request('http://www.kivalens.org/api/since/1')))!.json()) as Array<{ id: number }>).map((l) => l.id)
    const id = otherLoan(live).id
    expect(await since()).toContain(id)
    await lookUpClosed(live, 'unavailable')
    expect(await since()).not.toContain(id)
  })

  it('forgets, when a refresh fails before staging, what it found about loans only that refresh listed', async () => {
    const live = await catalog()
    const id = otherLoan(live).id
    live.allLoans = live.allLoans.filter((l: { id: number }) => l.id !== id) // listed by the refresh, not in the catalog
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const asked = refreshKiva({ details: gate })
    // It fails once its details are in, before it stages its loans.
    const refresh = refreshed(live, (line) => { if (line.startsWith('Fetched details for')) throw new Error('failed before staging') })
    await asked.detailing
    kivaAnswers(closedAnswers.unavailable.answer)
    await graph(live, [id], true)
    expect(live.lookupStatuses.get(id)).toMatchObject({ status: 'unavailable' })
    refreshKiva()
    release()
    await refresh
    expect(live.batch).toBe(1)
    expect(live.listingIds).toBeNull()
    // Kept while a request asked before it could still be waiting on Kiva, then forgotten.
    expect(live.lookupStatuses.get(id)).toMatchObject({ status: 'unavailable' })
    vi.useFakeTimers({ now: Date.now() + 21_000, toFake: ['Date'] })
    refreshKiva()
    // This refresh lists the loan again and its details say fundraising, the newer word; it fails too.
    await refreshed(live, (line) => { if (line.startsWith('Fetched details for')) throw new Error('failed before staging') })
    expect(live.lookupStatuses.get(id)?.status).not.toBe('unavailable')
    vi.useFakeTimers({ now: Date.now() + 42_000, toFake: ['Date'] })
    await refreshed(live, (line) => { if (line.startsWith('Found ')) throw new Error('failed while listing') })
    expect(live.lookupStatuses.has(id)).toBe(false)
  })

  it('does not answer from the catalog for a loan another request found closed while this one waited', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const waitedOn = otherLoan(live).id
    const slow = heldBack(() => kivaJson({ loans: details.filter((l) => l.id === waitedOn) }))
    kivaAnswers(slow.answer)
    // The catalog answers for `id` at once; the request then waits on Kiva for a loan the catalog cannot vouch for.
    live.allLoans = live.allLoans.map((l: { id: number; kl_processed?: unknown }) => (l.id === waitedOn ? { ...l, kl_processed: undefined } : l))
    const mixed = graph(live, [id, waitedOn])
    await new Promise((resolve) => setTimeout(resolve, 5))
    await lookUpClosed(live, 'funded')
    kivaAnswers(slow.answer)
    slow.release()
    const [answer] = (await mixed).data.loans
    expect(answer).toMatchObject({ id, status: 'funded', funded_amount: fundedBefore.loan_amount, kl_status_source: 'earlier_lookup' })
    expect(answer.kl_lookup_error).toBeUndefined()
  })

  it('records a loan that enters the catalog while its lookup is answered', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const held = live.allLoans
    live.allLoans = held.filter((l: { id: number }) => l.id !== id) // a catalog without it, as when the request starts
    const late = heldBack(closedAnswers.funded.answer)
    kivaAnswers(late.answer)
    const pending = graph(live, [id], true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    live.allLoans = held // a refresh stages a catalog that holds it
    late.release()
    expect((await pending).data.loans[0]).toMatchObject({ status: 'funded', kl_status_source: 'kiva' })
    await askedWhileDown(live, id)
    expect(await known(live, id)).toMatchObject({ status: 'funded' })
  })

  /** Kiva's recorded listing and details for a refresh; `listed`/`detailing` resolve as it asks for each, which wait for `release`. */
  function refreshKiva(gates: { listing?: Promise<void>; details?: Promise<void> } = {}) {
    let listed!: () => void
    let detailing!: () => void
    const asked = { listed: new Promise<void>((resolve) => (listed = resolve)), detailing: new Promise<void>((resolve) => (detailing = resolve)) }
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) { listed(); await gates.listing; return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing }) }
      const wanted = detailIds(url)
      if (wanted) { detailing(); await gates.details; return kivaJson({ loans: details.filter((loan) => wanted.includes(loan.id)) }) }
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    return asked
  }
  async function refreshed(live: Live, log: (line: string) => void = () => {}) {
    await prepareData(live, log)
    clearTimeout(live.snapshotTimer)
  }

  it('yields to a refresh that listed Kiva’s loans after the check', async () => {
    const live = await catalog()
    const first = await lookUpClosed(live, 'unavailable') // a loan the refresh lists again
    refreshKiva()
    await refreshed(live)
    expect(live.lookupStatuses.has(first.id)).toBe(false) // the catalog's own word is newer
    const asked = kivaAnswers(() => { throw new Error('the catalog answers this') })
    expect((await graph(live, [first.id])).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    expect(asked).toEqual([])
  })

  it('yields to a refresh’s details asked for after the check, though its listing came before', async () => {
    const live = await catalog()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const asked = refreshKiva({ listing: gate })
    const refresh = refreshed(live)
    await asked.listed
    const first = await lookUpClosed(live, 'unavailable') // a loan the refresh lists again
    refreshKiva() // its details, asked for after the check, say fundraising
    release()
    await refresh
    const none = kivaAnswers(() => { throw new Error('the catalog answers this') })
    expect((await graph(live, [first.id])).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    expect(none).toEqual([])
  })

  it('outlasts a refresh that asked for the loan’s details before the check', async () => {
    const live = await catalog()
    const id = otherLoan(live).id // a loan the refresh lists again
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const asked = refreshKiva({ details: gate })
    const refresh = refreshed(live)
    await asked.detailing
    await lookUpClosed(live, 'unavailable')
    refreshKiva()
    release() // the details asked for earlier say fundraising
    await refresh
    expect(live.batch).toBe(2)
    expect(live.lookupStatuses.get(id)).toMatchObject({ status: 'unavailable' })
    const again = kivaAnswers(closedAnswers.unavailable.answer)
    expect((await graph(live, [id])).data.loans[0]).toMatchObject({ status: 'unavailable', kl_status_source: 'kiva' })
    expect(again.map(detailIds)).toEqual([[id]])
  })

  it('keeps a check made while a first refresh lists the loan, against details it asked for earlier', async () => {
    const live = createState() // a cold start: no catalog until the refresh publishes
    const id = listing[0].id
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const asked = refreshKiva({ details: gate })
    const refresh = refreshed(live)
    await asked.detailing // the refresh has listed the loan and asked Kiva for its details
    kivaAnswers(closedAnswers.unavailable.answer)
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ status: 'unavailable', kl_status_source: 'kiva' })
    // A prune while the refresh runs (the minute's upkeep, past the lookup deadline) keeps it: the listing holds the loan.
    vi.useFakeTimers({ now: Date.now() + 21_000, toFake: ['Date'] })
    ;(await import('../../server/loanLifecycle.mjs')).pruneLookups(live)
    expect(live.lookupStatuses.get(id)).toMatchObject({ status: 'unavailable' })
    refreshKiva()
    release() // the details asked for earlier say fundraising
    await refresh
    expect(live.allLoans.map((l: { id: number }) => l.id)).toContain(id)
    await askedWhileDown(live, id)
    expect(await known(live, id)).toMatchObject({ status: 'unavailable' })
  })

  it('forgets, at publication, what it found about loans the new catalog no longer holds', async () => {
    const live = await catalog()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const asked = refreshKiva({ listing: gate })
    const refresh = refreshed(live)
    await asked.listed
    const first = await lookUpClosed(live, 'expired') // checked after the listing began; not listed
    expect(live.lookupStatuses.get(first.id)).toMatchObject({ status: 'expired' })
    refreshKiva()
    release()
    await refresh
    expect(live.allLoans.map((l: { id: number }) => l.id)).not.toContain(first.id)
    // Kept while a request asked before it could still be waiting on Kiva, then forgotten.
    expect(live.lookupStatuses.get(first.id)).toMatchObject({ status: 'expired' })
    vi.useFakeTimers({ now: Date.now() + 21_000, toFake: ['Date'] })
    refreshKiva()
    await refreshed(live)
    expect(live.lookupStatuses.has(first.id)).toBe(false)
  })

  it('keeps what lookups found for the warm pages when a first refresh fails after staging its loans', async () => {
    const { snapshot } = await publishedSnapshot()
    const id = details[1].id
    configureRuntime({ snapshots: { save: async () => {}, load: async () => snapshot } })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let listed!: () => void
    const listing$ = new Promise<void>((resolve) => (listed = resolve))
    // Kiva no longer lists the loan, and leaves it out of its details as it leaves out an id it does not have.
    const refreshAnswers = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) { listed(); await gate; return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing.filter((l) => l.id !== id) }) }
      const wanted = detailIds(url)
      if (wanted) return kivaJson({ loans: details.filter((l) => wanted.includes(l.id) && l.id !== id) })
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', refreshAnswers)
    const state = createState()
    // The refresh fails once its loans are staged and compressed, before it publishes.
    const run = startRefresh(state, (line) => { if (line.includes('after compress')) throw new Error('failed after staging') })
    try {
      await vi.waitFor(() => expect(state.ready).toBe(true))
      await listing$
      kivaAnswers(() => recordedResponse('kiva-loan-unknown-id.json'))
      expect((await graph(state, [id], true)).data.loans[0]).toMatchObject({ status: 'unavailable', kl_status_source: 'kiva' })
      vi.stubGlobal('fetch', refreshAnswers)
      // Past the lookup deadline: the record stays because the warm snapshot holds the loan.
      vi.useFakeTimers({ now: Date.now() + 21_000, toFake: ['Date'] })
      release()
      await vi.waitFor(() => expect(state.building).toBe(false))
      expect(state.batch).toBe(snapshot.batch) // never published
      expect(state.allLoans.map((l: { id: number }) => l.id)).not.toContain(id)
      expect(state.lookupStatuses.get(id)).toMatchObject({ status: 'unavailable' })
      // An Ask KivaLens question expands the warm pages again, which still hold the loan as fundraising.
      expect(rehydrateWarmCache(state)).toBe(true)
      expect(state.allLoans.find((l: { id: number }) => l.id === id)).toMatchObject({ status: 'fundraising' })
      const sctx = { state, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
      expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'unavailable' })
    } finally { run.stop(); resetRuntime() }
  })

  it('takes a funding reversal from a refresh’s details: the three-hour record no longer says funded', async () => {
    const live = await catalog()
    const id = fundedLater.id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    await lookUpClosed(live, 'funded')
    expect(recentlyFunded(live).map((m) => m.id)).toEqual([id])
    // The refresh's details for the loan, whether it lists the loan or looks it up as gone from the
    // listing, are Kiva's earlier answer for it: fundraising.
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing })
      const wanted = detailIds(url)
      if (wanted) return kivaJson({ loans: [...details.filter((l) => l.id !== id), fundedBefore].filter((l) => wanted.includes(l.id)) })
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    await refreshed(live)
    expect(live.batch).toBe(2)
    expect(recentlyFunded(live)).toEqual([])
    expect(await (await handleApi(live, new Request('http://www.kivalens.org/api/recently-funded')))!.json()).toEqual([])
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    expect((await execTool('get_selected_loan', {}, sctx, () => {})).status).not.toBe('funded')
  })

  it('tells a failed check by the funding record, and every other reader by a newer lookup, both closed', async () => {
    const live = await catalog()
    const id = fundedLater.id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    await lookUpClosed(live, 'funded')
    expect(recentlyFunded(live).map((m) => m.id)).toEqual([id])
    kivaAnswers(() => recordedResponse('kiva-loan-unknown-id.json'))
    await graph(live, [id], true)
    // As this site always told a failed check, which the page acts on: the funding record.
    kivaDown()
    expect((await graph(live, [id])).data.loans[0]).toMatchObject({ status: 'funded', kl_status_source: 'recently_funded', kl_lookup_error: 'upstream_unavailable' })
    expect(await known(live, id)).toMatchObject({ status: 'unavailable' })
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'unavailable' })
  })

  it('yields to a catalog staged from a later listing even before the refresh ends', async () => {
    const live = await catalog()
    const first = await lookUpClosed(live, 'unavailable')
    // What a refresh stages, before it finishes and prunes: the same loans, from a listing asked for later.
    const listedAsk = live.kivaAsks + 1
    live.allLoans = live.allLoans.map((l: Record<string, unknown>) => ({ ...l, kl_ask: listedAsk }))
    const none = kivaAnswers(() => { throw new Error('the catalog answers this') })
    expect((await graph(live, [first.id])).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    expect(none).toEqual([])
  })

  it('keeps a funding a lookup found against a refresh\u2019s details asked for before it', async () => {
    const live = await catalog()
    const id = fundedLater.id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    // The refresh's details for the loan, asked for first, are Kiva's earlier answer: fundraising.
    let detailing!: () => void
    const asking = new Promise<void>((resolve) => (detailing = resolve))
    const refreshAnswers = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing })
      const wanted = detailIds(url)
      if (wanted) { detailing(); await gate; return kivaJson({ loans: [...details.filter((l) => l.id !== id), fundedBefore].filter((l) => wanted.includes(l.id)) }) }
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', refreshAnswers)
    const refresh = refreshed(live)
    await asking
    await lookUpClosed(live, 'funded') // asked for after those details
    expect(recentlyFunded(live).map((m) => m.id)).toEqual([id])
    vi.stubGlobal('fetch', refreshAnswers)
    release()
    await refresh
    expect(await (await handleApi(live, new Request('http://www.kivalens.org/api/recently-funded')))!.json()).toEqual([{ id, fundedAt: new Date(String(fundedLater.funded_date)).toISOString() }])
  })

  it('checks a catalog answer against a funding the server learned while the request waited', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const waitedOn = otherLoan(live).id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    live.allLoans = live.allLoans.map((l: { id: number; kl_processed?: unknown }) => (l.id === waitedOn ? { ...l, kl_processed: undefined } : l))
    const slow = heldBack(() => kivaJson({ loans: details.filter((l) => l.id === waitedOn) }))
    kivaAnswers(slow.answer)
    const mixed = graph(live, [id, waitedOn])
    await new Promise((resolve) => setImmediate(resolve))
    // A refresh's detail for a loan it no longer lists, as it records a funding: no lookup record.
    observeFundedLoans(live, [fundedLater])
    slow.release()
    const [answer] = (await mixed).data.loans
    expect(answer).toMatchObject({ id, status: 'funded', kl_status_source: 'recently_funded', funded_amount: fundedBefore.loan_amount })
  })

  it('takes a refresh\u2019s newer details at once, before the refresh stages its loans', async () => {
    const live = await catalog()
    const first = await lookUpClosed(live, 'unavailable') // a loan the refresh lists again
    // The refresh's details for the listed loans arrive (fundraising); its other batch, for the
    // loans gone from the listing, is held back, so nothing is staged yet.
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let listedDetails!: () => void
    const arrived = new Promise<void>((resolve) => (listedDetails = resolve))
    const listed = new Set(listing.map((l) => l.id))
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing })
      const wanted = detailIds(url)
      if (wanted?.every((id) => listed.has(id))) { setTimeout(listedDetails, 0); return kivaJson({ loans: details.filter((l) => wanted.includes(l.id)) }) }
      if (wanted) { await gate; return kivaJson({ loans: [] }) }
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    const refresh = refreshed(live)
    await arrived
    const before = live.batch
    const none = kivaAnswers(() => { throw new Error('the catalog answers this') })
    expect((await graph(live, [first.id])).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    expect(none).toEqual([])
    expect(live.batch).toBe(before) // still the old catalog
    release()
    await refresh
  })

  it('keeps a check made while the listing was read for a loan the refresh carries over without details', async () => {
    const live = await catalog()
    const id = otherLoan(live).id
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let listed!: () => void
    const listing$ = new Promise<void>((resolve) => (listed = resolve))
    // Kiva's details leave the loan out, so the refresh carries it over with the listing's figures.
    const refreshAnswers = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) { listed(); await gate; return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing }) }
      const wanted = detailIds(url)
      if (wanted) return kivaJson({ loans: details.filter((l) => wanted.includes(l.id) && l.id !== id) })
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', refreshAnswers)
    const refresh = refreshed(live)
    await listing$
    await lookUpClosed(live, 'unavailable') // asked for after the listing began
    vi.stubGlobal('fetch', refreshAnswers)
    release()
    await refresh
    expect(live.batch).toBe(2)
    expect(live.allLoans.map((l: { id: number }) => l.id)).toContain(id) // carried over
    await askedWhileDown(live, id)
    expect(await known(live, id)).toMatchObject({ status: 'unavailable' })
  })

  it('never passes a failed check off as fundraising, even after a lookup found the loan fundraising', async () => {
    const live = await catalog()
    const id = otherLoan(live).id
    kivaAnswers(() => kivaJson({ loans: details.filter((l) => l.id === id) }))
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'kiva' })
    kivaDown()
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'upstream_unavailable' })
  })

  it('does not let a lookup asked for while the listing was read beat the refresh\u2019s details asked for after it', async () => {
    const live = await catalog()
    const id = otherLoan(live).id // a loan the refresh lists again
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const asked = refreshKiva({ listing: gate })
    const refresh = refreshed(live)
    await asked.listed
    const old = heldBack(() => recordedResponse('kiva-loan-unknown-id.json'))
    kivaAnswers(old.answer)
    const pending = graph(live, [id], true) // asked for after the listing began
    await new Promise((resolve) => setTimeout(resolve, 5))
    refreshKiva() // the details, asked for after the lookup, say fundraising
    release()
    await refresh
    old.release()
    expect((await pending).data.loans[0]).toMatchObject({ id, status: 'fundraising', kl_status_source: 'catalog' })
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'fundraising' })
  })

  it('still knows a loan closed when a refresh drops it while an older request is out', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const other = otherLoan(live).id
    const old = heldBack(() => kivaJson({ loans: [fundedBefore, ...details.filter((l) => l.id === other)] }))
    kivaAnswers(old.answer)
    const pending = graph(live, [id, other], true) // older: will say fundraising
    await new Promise((resolve) => setTimeout(resolve, 5))
    await lookUpClosed(live, 'funded') // newer: funded, outside the three-hour record
    // A refresh that no longer lists the loan, and whose details leave it out.
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing.filter((l) => l.id !== id) })
      const wanted = detailIds(url)
      if (wanted) return kivaJson({ loans: details.filter((l) => wanted.includes(l.id) && l.id !== id) })
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    await refreshed(live)
    expect(live.allLoans.map((l: { id: number }) => l.id)).not.toContain(id)
    old.release()
    expect((await pending).data.loans[0]).toMatchObject({ id, status: 'funded', kl_status_source: 'earlier_lookup' })
  })

  it('records a lookup made after a first refresh failed, for the warm pages expanded again', async () => {
    const { snapshot } = await publishedSnapshot()
    const id = details[1].id
    configureRuntime({ snapshots: { save: async () => {}, load: async () => snapshot } })
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing.filter((l) => l.id !== id) })
      const wanted = detailIds(url)
      if (wanted) return kivaJson({ loans: details.filter((l) => wanted.includes(l.id) && l.id !== id) })
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    const state = createState()
    const run = startRefresh(state, (line) => { if (line.includes('after compress')) throw new Error('failed after staging') })
    try {
      await vi.waitFor(() => expect(state.ready).toBe(true))
      await vi.waitFor(() => expect(state.building).toBe(false))
      expect(state.allLoans.map((l: { id: number }) => l.id)).not.toContain(id)
      kivaAnswers(() => recordedResponse('kiva-loan-unknown-id.json'))
      expect((await graph(state, [id], true)).data.loans[0]).toMatchObject({ status: 'unavailable', kl_status_source: 'kiva' })
      expect(rehydrateWarmCache(state)).toBe(true)
      const sctx = { state, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
      expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'unavailable' })
    } finally { run.stop(); resetRuntime() }
  })

  it('sends an older closed answer as unverified when a newer lookup found the loan fundraising and nothing checked holds it', async () => {
    const { snapshot } = await publishedSnapshot()
    const id = details[0].id
    const other = details[1].id
    const old = heldBack(() => recordedResponse('kiva-loan-unknown-id.json'))
    // A warm start whose own refresh never finishes downloading: no loan here was checked by this process.
    configureRuntime({ snapshots: { save: async () => {}, load: async () => snapshot } })
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const wanted = detailIds(String(input))
      if (!wanted) return new Promise<Response>(() => {})
      return wanted.length === 1 ? old.answer() : kivaJson({ loans: details.filter((l) => wanted.includes(l.id)) })
    }))
    const state = createState()
    const run = startRefresh(state, () => {})
    const stop = () => { run.stop(); resetRuntime() }
    await vi.waitFor(() => expect(state.ready).toBe(true))
    try {
      const pending = graph(state, [id], true) // older: Kiva's 404
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect((await graph(state, [id, other], true)).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'kiva' }) // newer
      old.release()
      expect((await pending).data.loans[0]).toMatchObject({ id, status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'newer_lookup_disagrees' })
    } finally { stop() }
  })

  it('keeps an answer Kiva left the loan out of unverified, even after a newer lookup found it fundraising', async () => {
    const live = await catalog()
    const id = otherLoan(live).id
    const other = fundedLater.id
    const old = heldBack(() => kivaJson({ loans: [] })) // Kiva's batch answer without the loan
    kivaAnswers(old.answer)
    const pending = graph(live, [id], true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    kivaAnswers(() => kivaJson({ loans: [...details.filter((l) => l.id === id), fundedBefore] }))
    expect((await graph(live, [id, other], true)).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'kiva' })
    old.release()
    expect((await pending).data.loans[0]).toMatchObject({ id, status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'missing_kiva_loan' })
  })

  it('stops waiting on a joined request at its own deadline', async () => {
    const live = await catalog()
    const id = otherLoan(live).id
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    kivaAnswers(() => new Promise<Response>(() => {})) // Kiva never answers this batch
    let first: any
    graph(live, [id], true).then((r) => (first = r))
    await vi.advanceTimersByTimeAsync(5_000)
    let answered: any
    graph(live, [id], true).then((r) => (answered = r)) // joins the first request's batch, 5 s later
    await vi.advanceTimersByTimeAsync(15_000 + 100) // the first request's deadline
    expect(first?.data.loans[0]).toMatchObject({ id, status: 'unknown', kl_lookup_error: 'upstream_unavailable' })
    expect(answered).toBeUndefined()
    await vi.advanceTimersByTimeAsync(5_000) // the joining request's own deadline
    expect(answered?.data.loans[0]).toMatchObject({ id, status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'upstream_unavailable' })
  })

  it('sweeps records about loans it does not hold as they grow, once the lookup deadline has passed', async () => {
    const live = await catalog()
    kivaAnswers(() => recordedResponse('kiva-loan-unknown-id.json'))
    const start = Date.now()
    vi.useFakeTimers({ now: start, toFake: ['Date'] })
    for (let i = 0; i < 1024; i++) await graph(live, [10_000_000 + i], true)
    expect(live.lookupStatuses.size).toBe(1024)
    vi.setSystemTime(start + 21_000)
    await graph(live, [20_000_000], true) // past the floor: the sweep runs
    expect([...live.lookupStatuses.keys()]).toEqual([20_000_000])
  })

  /** A catalog without the funded loan, as after a refresh it was dropped from. */
  async function catalogWithoutFunded() {
    const live = await catalog()
    live.allLoans = live.allLoans.filter((l: { id: number }) => l.id !== fundedLater.id)
    return live
  }

  it('orders racing answers for a loan the catalog does not hold: an older fundraising one does not undo a newer funding', async () => {
    const live = await catalogWithoutFunded()
    const id = fundedLater.id
    const other = otherLoan(live).id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    const old = heldBack(() => kivaJson({ loans: [fundedBefore, ...details.filter((l) => l.id === other)] }))
    kivaAnswers(old.answer)
    const pending = graph(live, [id, other], true)
    await new Promise((resolve) => setImmediate(resolve))
    kivaAnswers(closedAnswers.funded.answer)
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ status: 'funded' })
    old.release()
    expect((await pending).data.loans[0]).toMatchObject({ id, status: 'funded' })
    expect(recentlyFunded(live).map((m) => m.id)).toEqual([id])
    kivaDown()
    expect((await graph(live, [id])).data.loans[0]).toMatchObject({ status: 'funded', kl_lookup_error: 'upstream_unavailable' })
  })

  it('orders racing answers for a loan the catalog does not hold: an older funding does not undo a newer fundraising one', async () => {
    const live = await catalogWithoutFunded()
    const id = fundedLater.id
    const other = otherLoan(live).id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    const old = heldBack(closedAnswers.funded.answer)
    kivaAnswers(old.answer)
    const pending = graph(live, [id], true)
    await new Promise((resolve) => setImmediate(resolve))
    kivaAnswers(() => kivaJson({ loans: [fundedBefore, ...details.filter((l) => l.id === other)] }))
    expect((await graph(live, [id, other], true)).data.loans[0]).toMatchObject({ status: 'fundraising' })
    old.release()
    await pending
    expect(recentlyFunded(live)).toEqual([])
    const sctx = { state: live, lenderId: null, selectedLoanId: null, criteria: null, basket: [{ loanId: id, amount: 25 }] }
    expect((await execTool('get_basket', {}, sctx, () => {})).items[0]).not.toHaveProperty('status')
    kivaDown()
    expect((await graph(live, [id])).data.loans[0]).toMatchObject({ status: 'unknown', kl_status_source: 'unverified' })
  })

  it('takes a newer answer for a loan after the catalog dropped it', async () => {
    const live = await catalog()
    const id = fundedLater.id
    await lookUpClosed(live, 'funded')
    live.allLoans = live.allLoans.filter((l: { id: number }) => l.id !== id) // a refresh dropped it
    kivaAnswers(() => kivaJson({ loans: [fundedBefore] })) // a newer lookup: fundraising
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'kiva' })
    kivaDown()
    expect((await graph(live, [id])).data.loans[0]).toMatchObject({ status: 'unknown', kl_status_source: 'unverified' })
  })

  it('checks each batch\u2019s answers as they arrive, so a request holding one keeps the newer word after its record goes', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const other = otherLoan(live).id
    const fillers = Array.from({ length: 50 }, (_, i) => 50_000_000 + i)
    const oldBatch = heldBack(() => kivaJson({ loans: [fundedBefore] })) // asked for first: fundraising
    const fillerBatch = heldBack(() => kivaJson({ loans: [] }))
    kivaAnswers(() => { throw new Error('every batch here is answered by the router below') })
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const wanted = detailIds(String(input))!
      if (wanted.length === 1 && wanted[0] === id) return oldBatch.answer()
      if (wanted.includes(fillers[0])) return fillerBatch.answer()
      return kivaJson({ loans: [fundedLater, ...details.filter((l) => l.id === other)] }) // the newer lookup: funded
    }))
    const older = graph(live, [id], true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect((await graph(live, [id, other], true)).data.loans[0]).toMatchObject({ status: 'funded' })
    const holding = graph(live, [...fillers, id], true) // joins the older batch for the loan, and waits on its fillers
    await new Promise((resolve) => setTimeout(resolve, 5))
    oldBatch.release()
    await older
    await new Promise((resolve) => setTimeout(resolve, 5))
    // A refresh drops the loan, and past the lookup deadline its record goes.
    live.allLoans = live.allLoans.filter((l: { id: number }) => l.id !== id)
    vi.useFakeTimers({ now: Date.now() + 21_000, toFake: ['Date'] })
    ;(await import('../../server/loanLifecycle.mjs')).pruneLookups(live)
    expect(live.lookupStatuses.has(id)).toBe(false)
    fillerBatch.release()
    const answer = (await holding).data.loans.find((l: { id: number }) => l.id === id)
    expect(answer).toMatchObject({ id, status: 'funded', kl_status_source: 'earlier_lookup' })
  })

  it('keeps a failed refresh\u2019s place in the order when the warm pages are expanded again', async () => {
    const { snapshot } = await publishedSnapshot()
    const id = details[1].id
    configureRuntime({ snapshots: { save: async () => {}, load: async () => snapshot } })
    let releaseListing!: () => void
    const listingGate = new Promise<void>((resolve) => (releaseListing = resolve))
    let listed!: () => void
    const listing$ = new Promise<void>((resolve) => (listed = resolve))
    const old = heldBack(() => recordedResponse('kiva-loan-unknown-id.json'))
    let lookupOut = false
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) { listed(); await listingGate; return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing }) }
      const wanted = detailIds(url)
      if (wanted && wanted.length === 1 && wanted[0] === id && !lookupOut) { lookupOut = true; return old.answer() }
      if (wanted) return kivaJson({ loans: details.filter((l) => wanted.includes(l.id)) }) // the refresh's details: fundraising
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    const state = createState()
    const run = startRefresh(state, (line) => { if (line.includes('after compress')) throw new Error('failed after staging') })
    try {
      await vi.waitFor(() => expect(state.ready).toBe(true))
      await listing$
      const pending = graph(state, [id], true) // asked for before the refresh's details
      await vi.waitFor(() => expect(lookupOut).toBe(true))
      releaseListing()
      await vi.waitFor(() => expect(state.building).toBe(false))
      expect(state.batch).toBe(snapshot.batch) // never published
      expect(rehydrateWarmCache(state)).toBe(true)
      old.release() // the older 404 arrives last
      expect((await pending).data.loans[0]).toMatchObject({ id, status: 'unknown', kl_lookup_error: 'newer_lookup_disagrees' })
      expect(state.lookupStatuses.has(id)).toBe(false)
      const sctx = { state, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
      expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'fundraising' })
    } finally { run.stop(); resetRuntime() }
  })

  it('does not take a status Kiva\u2019s answer flags as unrecognised for a verified closure', async () => {
    const live = await catalog()
    const id = otherLoan(live).id
    // A malformed answer: a recorded loan whose status field says "unavailable", which Kiva's API never sends.
    kivaAnswers(() => kivaJson({ loans: details.filter((l) => l.id === id).map((l) => ({ ...l, status: 'unavailable' })) }))
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ kl_lookup_error: 'unknown_status' })
    expect(live.lookupStatuses.has(id)).toBe(false)
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'fundraising' })
  })

  it('leaves no deadline timer behind once a lookup has answered', async () => {
    const live = await catalog()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    kivaAnswers(closedAnswers.unavailable.answer)
    await graph(live, [otherLoan(live).id], true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('prunes, every minute, records about loans it does not hold once the lookup deadline has passed', async () => {
    configureRuntime({ snapshots: { save: async () => {}, load: async () => null } })
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) =>
      detailIds(String(input)) ? recordedResponse('kiva-loan-unknown-id.json') : new Promise<Response>(() => {})))
    const state = createState()
    const run = startRefresh(state, () => {}) // its own refresh never finishes
    try {
      await graph(state, [999999999], true)
      expect(state.lookupStatuses.has(999999999)).toBe(true)
      vi.setSystemTime(Date.now() + 21_000)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state.lookupStatuses.has(999999999)).toBe(false)
    } finally { run.stop(); resetRuntime() }
  })

  it('keeps a closure a refresh\u2019s details found, for an older lookup still out', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const old = heldBack(() => kivaJson({ loans: [fundedBefore] })) // asked for first: fundraising
    let lookupOut = false
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing })
      const wanted = detailIds(url)
      if (wanted && wanted.length === 1 && wanted[0] === id && !lookupOut) { lookupOut = true; return old.answer() }
      // The refresh's details, asked for after the lookup: Kiva's funded answer for the loan.
      if (wanted) return kivaJson({ loans: [...details.filter((l) => l.id !== id), fundedLater].filter((l) => wanted.includes(l.id)) })
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    const pending = graph(live, [id], true)
    await vi.waitFor(() => expect(lookupOut).toBe(true))
    await refreshed(live)
    expect(live.allLoans.map((l: { id: number }) => l.id)).not.toContain(id) // left out: funded
    old.release()
    expect((await pending).data.loans[0]).toMatchObject({ id, status: 'funded', kl_status_source: 'earlier_lookup' })
  })

  it('does not let an older closed answer beat a refresh\u2019s fundraising details before the refresh stages', async () => {
    const live = await catalog()
    const id = otherLoan(live).id // a loan the refresh lists again
    const old = heldBack(() => recordedResponse('kiva-loan-unknown-id.json'))
    let lookupOut = false
    let releaseMissing!: () => void
    const missingGate = new Promise<void>((resolve) => (releaseMissing = resolve))
    let detailsIn!: () => void
    const listedDetails = new Promise<void>((resolve) => (detailsIn = resolve))
    const listed = new Set(listing.map((l) => l.id))
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing })
      const wanted = detailIds(url)
      if (wanted && wanted.length === 1 && wanted[0] === id && !lookupOut) { lookupOut = true; return old.answer() }
      if (wanted?.every((w) => listed.has(w))) { setTimeout(detailsIn, 0); return kivaJson({ loans: details.filter((l) => wanted.includes(l.id)) }) }
      if (wanted) { await missingGate; return kivaJson({ loans: [] }) } // the loans gone from the listing: held, so nothing is staged
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    const pending = graph(live, [id], true) // asked for before the refresh's details
    await vi.waitFor(() => expect(lookupOut).toBe(true))
    const refresh = refreshed(live)
    await listedDetails // its details for the loan say fundraising; it has not staged
    const before = live.batch
    old.release() // the older 404 arrives
    expect((await pending).data.loans[0].status).not.toBe('unavailable')
    expect(live.lookupStatuses.get(id)?.status).toBe('fundraising')
    const none = kivaAnswers(() => { throw new Error('the catalog answers this') })
    expect((await graph(live, [id])).data.loans[0]).toMatchObject({ status: 'fundraising', kl_status_source: 'catalog' })
    expect(none).toEqual([])
    expect(live.batch).toBe(before)
    releaseMissing()
    await refresh
  })

  it('takes back a closure it gave a failed check when a newer lookup finds the loan fundraising', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const other = otherLoan(live).id
    await lookUpClosed(live, 'funded') // a closure the server knows
    const fillers = Array.from({ length: 50 }, (_, i) => 60_000_000 + i)
    const fillerBatch = heldBack(() => kivaJson({ loans: [] }))
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const wanted = detailIds(String(input))!
      if (wanted.length === 1 && wanted[0] === id) throw new TypeError('fetch failed') // this request's check fails
      if (wanted.includes(fillers[0])) return fillerBatch.answer()
      return kivaJson({ loans: [fundedBefore, ...details.filter((l) => l.id === other)] }) // a newer lookup: fundraising
    }))
    const holding = graph(live, [...fillers, id], true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect((await graph(live, [id, other], true)).data.loans[0]).toMatchObject({ status: 'fundraising' })
    fillerBatch.release()
    const answer = (await holding).data.loans.find((l: { id: number }) => l.id === id)
    expect(answer).toMatchObject({ id, status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'upstream_unavailable' })
  })

  it('records a lookup before it leaves the requests in flight, so a refresh\u2019s details arriving then meet it', async () => {
    const live = await catalog()
    const id = otherLoan(live).id
    const { nextAsk, noteRefreshDetails } = await import('../../server/loanLifecycle.mjs')
    const requests = live.loanDetailRequests
    const remove = requests.delete.bind(requests)
    // The refresh's details for the loan (fundraising, asked for later) arrive just as the lookup leaves.
    requests.delete = (key: string) => { const done = remove(key); noteRefreshDetails(live, details.filter((l) => l.id === id), nextAsk(live)); return done }
    try {
      kivaAnswers(closedAnswers.unavailable.answer)
      const [answer] = (await graph(live, [id], true)).data.loans
      expect(answer).toMatchObject({ id, status: 'fundraising', kl_status_source: 'catalog' })
      expect(live.lookupStatuses.get(id)?.status).toBe('fundraising')
    } finally { requests.delete = remove }
  })

  it('does not answer from the catalog for a loan a refresh found funded while the request waited', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const waitedOn = otherLoan(live).id
    live.allLoans = live.allLoans.map((l: { id: number; kl_processed?: unknown }) => (l.id === waitedOn ? { ...l, kl_processed: undefined } : l))
    const slow = heldBack(() => kivaJson({ loans: details.filter((l) => l.id === waitedOn) }))
    kivaAnswers(slow.answer)
    const mixed = graph(live, [id, waitedOn]) // `id` from the catalog; waits on Kiva for the other
    await new Promise((resolve) => setTimeout(resolve, 5))
    // A refresh whose details for the loan are Kiva's funded answer (outside the three-hour record).
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) return kivaJson({ paging: { pages: 1, page: 1 }, loans: listing })
      const wanted = detailIds(url)
      if (wanted) return kivaJson({ loans: [...details.filter((l) => l.id !== id), fundedLater].filter((l) => wanted.includes(l.id)) })
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    }))
    await refreshed(live)
    expect(live.allLoans.map((l: { id: number }) => l.id)).not.toContain(id)
    slow.release()
    expect((await mixed).data.loans[0]).toMatchObject({ id, status: 'funded', kl_status_source: 'earlier_lookup' })
  })

  it('ranks a loan carried over without details by its own listing page', async () => {
    const live = await catalog()
    const id = listing[listing.length - 1].id // on the listing's last page below
    let releasePage1!: () => void
    const page1Gate = new Promise<void>((resolve) => (releasePage1 = resolve))
    let page1Asked!: () => void
    const page1$ = new Promise<void>((resolve) => (page1Asked = resolve))
    const refreshAnswers = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/loans/search.json')) {
        // The recorded listing, served as two pages; the loan is on the second.
        if (/[?&]page=1(&|$)/.test(url)) { page1Asked(); await page1Gate; return kivaJson({ paging: { pages: 2, page: 1 }, loans: listing.slice(0, -1) }) }
        return kivaJson({ paging: { pages: 2, page: 2 }, loans: listing.slice(-1) })
      }
      const wanted = detailIds(url)
      if (wanted) return kivaJson({ loans: details.filter((l) => wanted.includes(l.id) && l.id !== id) }) // its details do not arrive
      if (url.includes('/partners.json')) return kivaJson({ paging: { pages: 1, page: 1 }, partners: [] })
      if (url.includes('api.kivaws.org/graphql')) return kivaJson({ data: { lend: { sector: [], activity: [], tag: [], loanThemeFilter: [] } } })
      if (url.includes('docs.google.com')) return new Response('', { status: 404 })
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', refreshAnswers)
    const refresh = refreshed(live)
    await page1$
    kivaAnswers(closedAnswers.unavailable.answer) // asked for after page 1, before page 2
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ id, status: 'unavailable', kl_status_source: 'kiva' })
    vi.stubGlobal('fetch', refreshAnswers)
    releasePage1()
    await refresh
    expect(live.batch).toBe(2)
    expect(live.allLoans.map((l: { id: number }) => l.id)).toContain(id) // carried over, listed fundraising on page 2
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'fundraising' })
  })

  it('takes back a closure it gave a failed check once a newer catalog says fundraising', async () => {
    const live = await catalog()
    const id = otherLoan(live).id
    await lookUpClosed(live, 'unavailable')
    const fillers = Array.from({ length: 50 }, (_, i) => 70_000_000 + i)
    const fillerBatch = heldBack(() => kivaJson({ loans: [] }))
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const wanted = detailIds(String(input))!
      if (wanted.includes(fillers[0])) return fillerBatch.answer()
      throw new TypeError('fetch failed') // this request's check for the loan fails
    }))
    const holding = graph(live, [...fillers, id], true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    // A catalog built from a later answer, staged meanwhile: it says fundraising.
    const later = live.kivaAsks + 1
    live.allLoans = live.allLoans.map((l: Record<string, unknown>) => ({ ...l, kl_ask: later }))
    fillerBatch.release()
    const answer = (await holding).data.loans.find((l: { id: number }) => l.id === id)
    expect(answer).toMatchObject({ id, status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'upstream_unavailable' })
  })

  it('records a Kiva answer before it leaves the requests in flight, on the ordinary path too', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const { nextAsk, noteRefreshDetails } = await import('../../server/loanLifecycle.mjs')
    const requests = live.loanDetailRequests
    const remove = requests.delete.bind(requests)
    // The refresh's details for the loan (Kiva's earlier answer: fundraising, asked for later) arrive just as the lookup leaves.
    requests.delete = (key: string) => { const done = remove(key); noteRefreshDetails(live, [fundedBefore], nextAsk(live)); return done }
    try {
      kivaAnswers(closedAnswers.funded.answer)
      const [answer] = (await graph(live, [id], true)).data.loans
      expect(answer).toMatchObject({ id, status: 'fundraising', kl_status_source: 'catalog' })
    } finally { requests.delete = remove }
  })

  it('lets a catalog built from a newer answer outrank the three-hour funding record for every reader but a failed check', async () => {
    const live = await catalog()
    const id = fundedLater.id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    await lookUpClosed(live, 'funded')
    expect(recentlyFunded(live).map((m) => m.id)).toEqual([id])
    // A refresh lists the loan fundraising on a page asked for later and carries it over without details.
    const later = live.kivaAsks + 1
    live.allLoans = live.allLoans.map((l: Record<string, unknown>) => (l.id === id ? { ...l, kl_ask: later } : l))
    ;(await import('../../server/loanLifecycle.mjs')).pruneLookups(live)
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'fundraising' })
    // A failed check is still told by the record, as this site always told it; every other reader yields to the catalog.
    kivaDown()
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ status: 'funded', kl_status_source: 'recently_funded' })
  })

  it('tells a failed check of a recent funding as the three-hour record, which the page takes', async () => {
    const live = await catalog()
    const id = fundedLater.id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    await lookUpClosed(live, 'funded') // the lookup's record and the funding record both hold it
    expect(live.lookupStatuses.get(id)).toMatchObject({ status: 'funded' })
    kivaDown()
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ id, status: 'funded', kl_status_source: 'recently_funded',
      funded_date: new Date(String(fundedLater.funded_date)).toISOString(), kl_lookup_error: 'upstream_unavailable' })
  })

  it('never upgrades an answer Kiva left the loan out of, even by the funding record', async () => {
    const live = await catalog()
    const id = fundedLater.id
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    await lookUpClosed(live, 'funded')
    expect(recentlyFunded(live).map((m) => m.id)).toEqual([id])
    kivaAnswers(() => kivaJson({ loans: details.filter((l) => l.id === otherLoan(live).id) })) // a batch answer without the loan
    const answers = (await graph(live, [id, otherLoan(live).id], true)).data.loans
    expect(answers[0]).toMatchObject({ id, status: 'unknown', kl_status_source: 'unverified', kl_lookup_error: 'missing_kiva_loan' })
  })

  it('reads the funding record for a failed check as the request began, as this site always has', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const fundedAt = Date.parse(String(fundedLater.funded_date))
    vi.useFakeTimers({ now: fundedAt + RECENTLY_FUNDED_TTL_MS - 10_000, toFake: ['Date'] })
    await lookUpClosed(live, 'funded')
    vi.setSystemTime(fundedAt + RECENTLY_FUNDED_TTL_MS - 10)
    const failing = heldBack(() => { throw new TypeError('fetch failed') })
    kivaAnswers(failing.answer)
    const pending = graph(live, [id], true) // starts just before the record expires
    await new Promise((resolve) => setImmediate(resolve))
    vi.setSystemTime(fundedAt + RECENTLY_FUNDED_TTL_MS + 10) // fails just after
    failing.release()
    expect((await pending).data.loans[0]).toMatchObject({ id, status: 'funded', kl_status_source: 'recently_funded', kl_lookup_error: 'upstream_unavailable' })
  })

  it.each(kinds)('Ask KivaLens presents a loan found %s as closed and does not add it', async (kind) => {
    const live = await catalog()
    const id = closedAnswers[kind].id(live)
    const held = live.allLoans.find((loan: { id: number }) => loan.id === id)
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [{ loanId: id, amount: 25 }] }
    const ids = async () => (await execTool('list_results', { limit: 20 }, sctx, () => {})).loans.map((l: { id: number }) => l.id).sort()
    const total = async () => (await execTool('analyze_loans', {}, sctx, () => {})).total_fundraising
    const before = await ids()
    const totalBefore = await total()
    const mfi = (prompt: string) => Number(/and (\d+) MFI loans loaded/.exec(prompt)?.[1])
    const mfiBefore = mfi(buildSystemPrompt(live, null, null, {}))
    expect(Number.isInteger(mfiBefore)).toBe(true)
    expect(before).toContain(id)
    await lookUpClosed(live, kind)
    kivaDown() // nothing below may need Kiva
    for (const name of ['get_selected_loan', 'get_loan_details']) {
      const brief = await execTool(name, { loanId: id }, sctx, () => {})
      expect(brief).toMatchObject({ id, name: held.name, status: kind, still_needed: 0 })
      expect(brief.status_note).toContain('can no longer be lent to')
    }
    const events: unknown[] = []
    expect(await execTool('add_to_basket', { loanId: id }, sctx, (e: unknown) => events.push(e))).toMatchObject({ error: 'not_fundraising', status: kind })
    expect(await execTool('add_to_basket', { name: String(held.name) }, sctx, (e: unknown) => events.push(e))).toMatchObject({ error: 'not_found' })
    expect(events).toEqual([])
    expect(await ids()).toEqual(before.filter((other: number) => other !== id))
    expect(await total()).toBe(totalBefore - 1)
    const basket = await execTool('get_basket', {}, sctx, () => {})
    expect(basket.items[0]).toMatchObject({ loanId: id, status: kind })
    expect(basket.note).toContain('can no longer be lent to')
    const prompt = buildSystemPrompt(live, null, null, { selectedLoanId: id, basket: sctx.basket })
    expect(mfi(prompt)).toBe(mfiBefore - (held.partner_id == null ? 0 : 1))
    expect(prompt).toContain(`"status":"${kind}"`)
    expect(prompt).toContain(`${kind} at Kiva: cannot be lent to`)
  })

  it('leaves a loan found closed out of RSS feeds while the catalog holds it', async () => {
    const live = await catalog()
    const feed = async () => (await (await handleRss(live, new Request(`http://www.kivalens.org/rss/${encodeURIComponent(JSON.stringify({ feed: { name: 'F', link_to: 'kiva' } }))}`)))!.text())
    expect(await feed()).toContain(`/rss_click/kiva/${fundedLater.id}`)
    await lookUpClosed(live, 'funded')
    expect(await feed()).not.toContain(`/rss_click/kiva/${fundedLater.id}`)
  })

  it('Ask KivaLens keeps to the three-hour funding record that /graphql keeps to', async () => {
    const live = await catalog()
    const id = fundedLater.id
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    const listed = async () => (await execTool('list_results', { limit: 20 }, sctx, () => {})).loans.map((l: { id: number }) => l.id)
    expect(await listed()).toContain(id)
    vi.useFakeTimers({ now: Date.parse(String(fundedLater.funded_date)) + 60_000, toFake: ['Date'] })
    await lookUpClosed(live, 'funded')
    expect(recentlyFunded(live).map((entry) => entry.id)).toEqual([id])
    live.lookupStatuses.clear() // the funding record alone
    expect(await listed()).not.toContain(id)
    kivaDown()
    expect((await graph(live, [id], true)).data.loans[0]).toMatchObject({ id, status: 'funded', kl_status_source: 'recently_funded', kl_lookup_error: 'upstream_unavailable' })
    expect(await execTool('get_selected_loan', {}, sctx, () => {})).toMatchObject({ id, status: 'funded', still_needed: 0, percent_funded: 100 })
    const events: unknown[] = []
    expect(await execTool('add_to_basket', { loanId: id }, sctx, (e: unknown) => events.push(e))).toMatchObject({ error: 'not_fundraising', status: 'funded' })
    expect(events).toEqual([])
  })

  it('leaves Ask KivaLens’s other loans as they were', async () => {
    const live = await catalog()
    await lookUpClosed(live, 'expired')
    kivaDown()
    const id = otherLoan(live).id
    const sctx = { state: live, lenderId: null, selectedLoanId: id, criteria: null, basket: [] }
    const brief = await execTool('get_selected_loan', {}, sctx, () => {})
    expect(brief).toMatchObject({ id, status: 'fundraising' })
    expect(brief).not.toHaveProperty('status_note')
    const events: unknown[] = []
    expect(await execTool('add_to_basket', { loanId: id }, sctx, (e: unknown) => events.push(e))).toMatchObject({ ok: true })
    expect(events).toEqual([{ type: 'add_to_basket', loanId: id }])
  })
})
