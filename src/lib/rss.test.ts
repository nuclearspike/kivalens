import { afterEach, describe, it, expect, vi } from 'vitest'
// handleRss is plain JS in klCore; createState gives a baseline server state.
import { handleRss, createState } from '../../server/klCore.mjs'
import { WARMUP_BYTES, WARMUP_MARK } from '../../scripts/serverLog.mjs'

/** A handler's Response read out: status, lower-cased headers, body text. */
async function read(response: Response) {
  return {
    statusCode: response.status,
    headers: Object.fromEntries([...response.headers].map(([k, v]) => [k.toLowerCase(), v])) as Record<string, string>,
    body: await response.text(),
  }
}
const request = (url: string) => new Request(`http://www.kivalens.org${url}`)

const mkLoan = (o: Record<string, unknown>) => ({
  status: 'fundraising',
  funded_amount: 0,
  loan_amount: 1000,
  location: { country_code: 'KE', country: 'Kenya' },
  terms: { repayment_interval: 'monthly' },
  kls_tags: [],
  themes: [],
  borrower_count: 1,
  kl_percent_women: 100,
  kl_still_needed: 500,
  kl_percent_funded: 50,
  kl_name_arr: [],
  kls_use_or_descr_arr: [],
  kl_newest_sort: 0,
  posted_date: '2026-06-01',
  name: 'Borrower',
  description: { texts: { en: 'A loan description' } },
  ...o,
})

const state = {
  ...createState(),
  rssReady: true,
  allLoans: [
    mkLoan({ id: 1, sector: 'Agriculture', partner_id: 10, name: 'Aisha' }),
    mkLoan({ id: 2, sector: 'Retail', partner_id: 20, name: 'Bao & Co <Ltd>' }),
  ],
  activePartners: [
    { id: 10, status: 'active', kl_regions: ['af'], kl_sp: [], countries: [{ iso_code: 'KE' }], rating: 5 },
    { id: 20, status: 'active', kl_regions: ['as'], kl_sp: [], countries: [{ iso_code: 'KE' }], rating: 3 },
  ],
  atheistListProcessed: false,
}

const call = async (url: string) => {
  const response = await handleRss(state, request(url))
  return { handled: response !== null, res: response ? await read(response) : (null as never) }
}
const feedUrl = (crit: object) => '/rss/' + encodeURIComponent(JSON.stringify(crit))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('handleRss feed', () => {
  it('returns valid RSS 2.0 with the right content-type and items', async () => {
    const { handled, res } = await call(feedUrl({ feed: { name: 'My Feed', link_to: 'kiva' } }))
    expect(handled).toBe(true)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch(/application\/rss\+xml/)
    expect(res.body).toContain('<?xml version="1.0" encoding="UTF-8"?>')
    expect(res.body).toContain('<rss version="2.0"')
    expect(res.body).toContain('<title>My Feed</title>')
    expect(res.body).toContain('<title>Aisha</title>')
    expect(res.body).toContain('https://www.kivalens.org/rss_click/kiva/1')
    expect((res.body.match(/<item>/g) || []).length).toBe(2)
  })

  it('XML-escapes titles/descriptions', async () => {
    const { res } = await call(feedUrl({ feed: { name: 'F', link_to: 'kiva' } }))
    expect(res.body).toContain('Bao &amp; Co &lt;Ltd&gt;')
  })

  it('applies loan criteria to the feed (sector) and link_to=kivalens', async () => {
    const { res } = await call(feedUrl({ feed: { name: 'Ag', link_to: 'kivalens' }, loan: { sector: 'Agriculture' } }))
    expect((res.body.match(/<item>/g) || []).length).toBe(1)
    expect(res.body).toContain('<title>Aisha</title>')
    expect(res.body).not.toContain('Bao')
    expect(res.body).toContain('rss_click/kivalens/1')
  })

  it('waits for the full live RSS dataset before ending the response', async () => {
    let release!: () => void
    const waitingState = {
      ...state,
      rssReady: false,
      rssReadyPromise: new Promise<void>((resolve) => {
        release = resolve
      }),
    }
    let settled = false
    const pending = handleRss(waitingState, request(feedUrl({ feed: { name: 'Waiting' } }))).then((r) => {
      settled = true
      return r
    })
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(settled).toBe(false) // no answer while the live dataset is still coming

    waitingState.rssReady = true
    release()
    const response = await pending
    expect(response).toBeInstanceOf(Response)
    const res = await read(response!)
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('<title>Waiting</title>')
  })

  it('marks each warm-up 503 with the request id the router logs, for the deploy log check (scripts/serverLog.mjs)', async () => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const warming = { ...state, rssReady: false, rssReadyPromise: new Promise<void>(() => {}) }
      const ask = (headers: Record<string, string>) =>
        handleRss(warming, new Request(`http://www.kivalens.org${feedUrl({ feed: { name: 'Warming' } })}`, { headers }))
      const pending = [ask({ 'x-request-id': 'c7ce92a0-8e9f-d344-6ed0-e07a7f430c60' }), ask({})]
      await vi.advanceTimersByTimeAsync(25_000)
      const answers = await Promise.all(pending)
      expect(answers.map((r) => r?.status)).toEqual([503, 503])
      // The router logs the body's size as bytes=, and the log check knows the warm-up answer by it.
      for (const r of answers) expect(new TextEncoder().encode(await r!.text()).length).toBe(WARMUP_BYTES)

      const lines = logged.mock.calls.map((c) => `app[web.1]: ${c.join(' ')}`)
      const ids = lines.map((l) => l.match(WARMUP_MARK)?.groups?.id).filter(Boolean)
      expect(ids).toEqual(['c7ce92a0-8e9f-d344-6ed0-e07a7f430c60'])
      expect(lines).toContain('app[web.1]: [rss] warming up: answered 503 to a request without an id')
    } finally {
      logged.mockRestore()
      vi.useRealTimers()
    }
  })

  it('marks no answer once ready, nor the 503 for a failed portfolio download', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const ok = await handleRss(state, new Request(`http://www.kivalens.org${feedUrl({ feed: { name: 'Ready' } })}`, { headers: { 'x-request-id': 'd4f7231d-948d-5931-fbe7-8c81aaf66034' } }))
      const failed = await handleRss(state, new Request(`http://www.kivalens.org${feedUrl({
        feed: { name: 'Portfolio', lender_id: `rss-mark-${Date.now()}` },
        portfolio: { pb_sector: { enabled: true, percent: 10, ltgt: 'lt' } },
      })}`, { headers: { 'x-request-id': '6bfdae51-c670-0c5e-6028-b7a3944a9f31' } }))
      expect([ok?.status, failed?.status]).toEqual([200, 503])
      // "RSS portfolio filter data is unavailable; retry shortly": 55 bytes, never the warm-up answer's size.
      expect(new TextEncoder().encode(await failed!.text()).length).toBe(55)
      expect(logged.mock.calls.some((c) => WARMUP_MARK.test(`app[web.1]: ${c.join(' ')}`))).toBe(false)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('serves a feed whose only balancer applies to nothing, without the lender or their data', async () => {
    // Balance by partner outside MFI Only is kept on the search but applies to nothing,
    // so it must not demand the lender's portfolio (400) or fail with it (503).
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 })
    vi.stubGlobal('fetch', fetchMock)
    const pbPartner = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' }
    for (const direct of ['both', 'direct']) {
      const noLender = await call(`/rss?direct=${direct}&pb_partner=hide:gt:0:all`)
      expect(noLender.res.statusCode, `${direct}, no lender`).toBe(200)
      const withLender = await call(feedUrl({ feed: { lender_id: `rss-inert-${direct}-${Date.now()}` }, partner: { direct }, portfolio: { pb_partner: pbPartner } }))
      expect(withLender.res.statusCode, `${direct}, lender`).toBe(200)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses, rather than ignores, an A+ score while the A+ data is unavailable', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const without = { ...state, atheistListProcessed: false }
      const answer = async (s: typeof state, url: string) => (await handleRss(s, request(url)))!
      const refused = await answer(without, '/rss?direct=mfi&secular_rating=3..')
      expect(refused.status).toBe(503)
      expect(refused.headers.get('retry-after')).toBe('30')
      // Never the warm-up answer's size, which the deploy's log check reads as warm-up.
      expect(new TextEncoder().encode(await refused.text()).length).not.toBe(WARMUP_BYTES)
      // Religion comes from the same sheet: without it every partner reads as Unknown.
      expect((await answer(without, '/rss?direct=mfi&religion=Secular')).status).toBe(503)
      // Refused exactly where the filter would use the data: a blank bound and a religion
      // list with a mode the filter does not know filter nothing, so they are served.
      const legacy = (partner: object) => feedUrl({ partner: { direct: 'mfi', ...partner } })
      expect((await answer(without, legacy({ secular_rating_max: '' }))).status).toBe(200)
      expect((await answer(without, legacy({ religion: 'Secular', religion_all_any_none: 'some' }))).status).toBe(200)
      expect((await answer(without, legacy({ religion: 1 }))).status).toBe(200)
      // A bound the filter does apply (an empty list compares as 0) is refused.
      expect((await answer(without, legacy({ secular_rating_max: [] }))).status).toBe(503)
      // Outside MFI Only partner settings apply to nothing, so the feed is served.
      expect((await answer(without, '/rss?direct=both&secular_rating=3..')).status).toBe(200)
      expect((await answer(without, '/rss?direct=both&religion=Secular')).status).toBe(200)
      expect((await answer({ ...state, atheistListProcessed: true }, '/rss?direct=mfi&secular_rating=3..')).status).toBe(200)
    } finally {
      errors.mockRestore()
    }
  })

  it('rejects active portfolio filters without a lender id', async () => {
    const { res } = await call(
      feedUrl({
        feed: { name: 'Portfolio' },
        portfolio: { pb_sector: { enabled: true, percent: 10, ltgt: 'lt' } },
      }),
    )
    expect(res.statusCode).toBe(400)
    expect(res.body).not.toContain('<rss')
  })

  it('fails closed when a required portfolio download is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }))
    const { res } = await call(
      feedUrl({
        feed: { name: 'Portfolio', lender_id: `rss-readiness-${Date.now()}` },
        portfolio: { pb_sector: { enabled: true, percent: 10, ltgt: 'lt' } },
      }),
    )

    expect(res.statusCode).toBe(503)
    expect(res.headers['retry-after']).toBe('30')
    expect(res.body).not.toContain('<rss')
  })

  it('returns 400 on malformed criteria', async () => {
    const { res } = await call('/rss/not-valid-json')
    expect(res.statusCode).toBe(400)
  })

  it.each(['null', '5', '[1,2]', '"text"'])('returns 400 on criteria that are not an object (%s)', async (json) => {
    const { res } = await call('/rss/' + encodeURIComponent(json))
    expect(res.statusCode).toBe(400)
  })

  it.each([
    ['an object whose toString is null', { toString: null }, 'KivaLens'],
    ['a number', 5, '5'],
    ['a list', ['My', 'Feed'], 'My,Feed'],
  ])("serves a feed whose name and lender are given as %s", async (_what, value, title) => {
    // Codex cross-examination of c7fa6831: a feed name or lender id that String() refuses failed
    // the whole feed with 500. Read as text, one that cannot be read is none.
    const { res } = await call(feedUrl({ feed: { name: value, lender_id: value, link_to: 'kiva' } }))
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain(`<title>${title}`)
    expect((res.body.match(/<item>/g) || []).length).toBe(2)
  })

  it('does not handle unrelated urls', async () => {
    expect((await call('/api/whatever')).handled).toBe(false)
  })
})

describe('handleRss click redirect', () => {
  it('redirects to the Kiva lend page for link_to=kiva', async () => {
    const { handled, res } = await call('/rss_click/kiva/12345')
    expect(handled).toBe(true)
    expect(res.statusCode).toBe(302)
    expect(res.headers['location']).toBe('https://www.kiva.org/lend/12345?app_id=org.kiva.kivalens')
  })

  it('redirects to the KivaLens loan view otherwise', async () => {
    const { res } = await call('/rss_click/kivalens/777')
    expect(res.headers['location']).toBe('https://www.kivalens.org/loans/777')
  })

  it('answers a half-written escape with 400 instead of throwing', async () => {
    for (const path of ['/rss_click/%FF/1', '/rss_click/kiva/%E0%A4%A']) {
      const { handled, res } = await call(path)
      expect(handled).toBe(true)
      expect(res.statusCode).toBe(400)
      expect(res.headers['location']).toBeUndefined()
    }
  })
})
