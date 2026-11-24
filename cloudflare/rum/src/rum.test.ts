import { describe, expect, it, beforeEach, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { METRICS } from '../../../src/lib/rum/payload'
import { MAX_BODY_BYTES, USAGE_SINCE, fingerprint, parseBeacon, parseUsage, type Beacon } from './beacon'
import { DAILY_DAYS, RAW_DAYS, ROLLUP_DAYS, beaconStatements, dayOf, monthlyStatements, monthsToRoll, nightly, nightlyStatements, rollupStatements, retentionStatements, type SqlDatabase, type SqlStatement } from './store'
import { authorized, parseStatsQuery, stats } from './stats'
import worker from './index'

/**
 * The collector's rules, and its SQL run for real: D1 is SQLite, so node:sqlite
 * executes the same statements (the shim below is the part of D1's API used).
 */

class Stmt implements SqlStatement {
  constructor(private db: DatabaseSync, private sql: string, private values: unknown[] = []) {}
  bind(...values: unknown[]): SqlStatement {
    return new Stmt(this.db, this.sql, values)
  }
  async run(): Promise<unknown> {
    return this.db.prepare(this.sql).run(...(this.values as never[]))
  }
  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[] }
  }
}
function memoryD1(): SqlDatabase & { raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:')
  // Every migration, in order, as D1 applies them.
  const dir = path.join(__dirname, '../migrations')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) raw.exec(readFileSync(path.join(dir, file), 'utf8'))
  return {
    raw,
    prepare: (sql) => new Stmt(raw, sql),
    batch: async (statements) => {
      raw.exec('BEGIN')
      try {
        for (const s of statements) await s.run()
        raw.exec('COMMIT')
      } catch (e) {
        raw.exec('ROLLBACK')
        throw e
      }
    },
  }
}

const HOSTS = new Set(['www.kivalens.org', 'kivalens.org'])
const report = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ v: 1, view: 'view-0001', host: 'www.kivalens.org', route: 'search', version: '2026.9.25', final: true, m: { lcp: 900 }, ...over })
const ok = (b: ReturnType<typeof parseBeacon>): Beacon => {
  if ('refused' in b) throw new Error(`refused: ${b.refused}`)
  return b
}
const NOW = Date.UTC(2026, 8, 25, 12)

describe('what the collector accepts', () => {
  it('keeps a page report from an allowed page', () => {
    const b = ok(parseBeacon(report({ lang: 'de', device: 'mobile', net: '4g', source: 'kl', chats: 2 }), 'www.kivalens.org', HOSTS))
    expect(b.view).toMatchObject({ view: 'view-0001', host: 'www.kivalens.org', route: 'search', lang: 'de', device: 'mobile', source: 'kl', chats: 2, metrics: { lcp: 900 } })
  })

  it('refuses a report whose host is not the page that sent it, or not ours', () => {
    expect(parseBeacon(report(), 'kivalens.org', HOSTS)).toEqual({ refused: 'host' })
    expect(parseBeacon(report({ host: 'beta.kivalens.org' }), 'beta.kivalens.org', HOSTS)).toEqual({ refused: 'host' })
    expect(parseBeacon(report({ host: 'evil.example' }), 'evil.example', HOSTS)).toEqual({ refused: 'host' })
  })

  it('refuses what is not a report', () => {
    expect(parseBeacon('nope', 'www.kivalens.org', HOSTS)).toEqual({ refused: 'not JSON' })
    expect(parseBeacon('[1]', 'www.kivalens.org', HOSTS)).toEqual({ refused: 'not an object' })
    expect(parseBeacon(report({ v: 2 }), 'www.kivalens.org', HOSTS)).toEqual({ refused: 'unknown version' })
    expect(parseBeacon(report({ view: 'x' }), 'www.kivalens.org', HOSTS)).toEqual({ refused: 'view, route or version' })
    // A path can never be a route label: only a route id is.
    expect(parseBeacon(report({ route: '/loans/2931233' }), 'www.kivalens.org', HOSTS)).toEqual({ refused: 'view, route or version' })
    expect(parseBeacon('x'.repeat(MAX_BODY_BYTES + 1), 'www.kivalens.org', HOSTS)).toEqual({ refused: 'too large' })
    expect(parseBeacon(report({ final: false }), 'www.kivalens.org', HOSTS)).toEqual({ refused: 'nothing to keep' })
  })

  it('scrubs an error again, so a page from an older build cannot store an address or id', () => {
    const page = 'https://www.kivalens.org'
    const b = ok(
      parseBeacon(
        report({
          final: false,
          errors: [
            {
              message: 'HTTP 404: https://api.kivaws.org/v1/lenders/jane1987/loans.json for loan 2931233',
              source: `${page}/loans/2931233?lender=jane`,
              stack: `Error\n at ${page}/partners/246:1:2\n at f (${page}/assets/index-Ab.js:3:4)`,
            },
          ],
        }),
        'www.kivalens.org',
        HOSTS,
      ),
    )
    expect(b.errors[0]).toMatchObject({
      message: 'HTTP 404: https://api.kivaws.org/… for loan #',
      source: '[page]',
      stack: `Error\n at [page]:1:2\n at f (${page}/assets/index-Ab.js:3:4)`,
    })
  })

  it('scrubs the message at the top of a stack from an older page, which scrubbed only its addresses', () => {
    const page = 'https://www.kivalens.org'
    const b = ok(
      parseBeacon(
        report({
          final: false,
          errors: [
            {
              message: 'HTTP 404',
              stack: `Error: HTTP 404: https://api.kivaws.org/v1/lenders/example_lender/loans.json; loan 9876543\n at f (${page}/assets/index-Ab.js:3:14567)`,
            },
          ],
        }),
        'www.kivalens.org',
        HOSTS,
      ),
    )
    expect(b.errors[0].stack).toBe(`Error: HTTP 404: https://api.kivaws.org/… loan #\n at f (${page}/assets/index-Ab.js:3:14567)`)
  })

  it('scrubs a stack a second time without losing what the page kept', () => {
    // The page has already scrubbed it: [page] and a cut address keep their positions.
    const stack = 'Error: lender.js:#abc, loan #\n    at f ([page]:1:23456)\n    at g (https://cdn.example.com/…)\n    at h (https://www.kivalens.org/assets/index-12345678.js:12345:23456)'
    const b = ok(parseBeacon(report({ final: false, errors: [{ message: 'x', stack }] }), 'www.kivalens.org', HOSTS))
    expect(b.errors[0].stack).toBe(stack)
  })

  it('keeps only known, sane numbers', () => {
    const b = ok(parseBeacon(report({ m: { lcp: 1200, cls: 0.12, inp: -5, fcp: 'fast', bogus: 3, ttfb: 10 * 60_000 + 1, results: Number.NaN } }), 'www.kivalens.org', HOSTS))
    expect(b.view!.metrics).toEqual({ lcp: 1200, cls: 0.12 })
  })

  it('takes at most 20 errors, each capped, counted and fingerprinted', () => {
    const errors = Array.from({ length: 30 }, (_, i) => ({ message: `boom ${i}`, source: 'https://www.kivalens.org/assets/index.js', line: i, count: 2, route: 'loan' }))
    const b = ok(parseBeacon(report({ final: false, errors }), 'www.kivalens.org', HOSTS))
    expect(b.view).toBeNull()
    expect(b.errors).toHaveLength(20)
    expect(b.errors[3]).toMatchObject({ message: 'boom 3', count: 2, route: 'loan', fingerprint: fingerprint(['loan', 'boom 3', 'https://www.kivalens.org/assets/index.js', 3]) })
    expect(ok(parseBeacon(report({ errors: [{ message: 'm'.repeat(900) }] }), 'www.kivalens.org', HOSTS)).errors[0].message).toHaveLength(500)
  })
})

describe('what the collector stores', () => {
  let db: ReturnType<typeof memoryD1>
  beforeEach(() => {
    db = memoryD1()
  })
  const store = (body: string, at = NOW, host = 'www.kivalens.org') => db.batch(beaconStatements(db, ok(parseBeacon(body, host, HOSTS)), at, 'US'))
  const rows = (sql: string) => db.raw.prepare(sql).all() as Array<Record<string, unknown>>

  it('has a column for every metric the page sends', () => {
    const columns = new Set(rows('PRAGMA table_info(views)').map((c) => c.name))
    for (const m of METRICS) expect(columns.has(m), m).toBe(true)
  })

  it('keeps one row per page view: a second report of the same view replaces the first', async () => {
    await store(report({ m: { lcp: 900 } }))
    await store(report({ m: { lcp: 950, inp: 80 } }))
    expect(rows('SELECT view, lcp, inp, country, day FROM views')).toEqual([{ view: 'view-0001', lcp: 950, inp: 80, country: 'US', day: '2026-09-25' }])
  })

  it('counts an error across reports on the same day, and starts again the next day', async () => {
    const err = { message: 'x is undefined', source: 'https://www.kivalens.org/assets/a.js', line: 3, count: 2 }
    await store(report({ view: 'view-0001', errors: [err] }))
    await store(report({ view: 'view-0002', errors: [{ ...err, count: 5 }] }))
    await store(report({ view: 'view-0003', errors: [err] }), NOW + 86_400_000)
    expect(rows('SELECT day, count FROM errors ORDER BY day')).toEqual([
      { day: '2026-09-25', count: 7 },
      { day: '2026-09-26', count: 2 },
    ])
  })

  it('keeps the same error on two pages as two rows', async () => {
    const err = { message: 'x is undefined', source: 'https://www.kivalens.org/assets/a.js', line: 3 }
    await store(report({ view: 'view-0001', errors: [{ ...err, route: 'search' }, { ...err, route: 'loan' }] }))
    expect(rows('SELECT route, count FROM errors ORDER BY route')).toEqual([
      { route: 'loan', count: 1 },
      { route: 'search', count: 1 },
    ])
  })

  it('summarises a day as percentiles per host and page, and across pages', async () => {
    for (let i = 1; i <= 100; i++) {
      await store(report({ view: `view-${String(i).padStart(4, '0')}`, route: i % 2 ? 'search' : 'loan', m: { lcp: i } }))
    }
    await store(report({ view: 'apex-0001', host: 'kivalens.org', m: { lcp: 5000 } }), NOW, 'kivalens.org')
    await db.batch(rollupStatements(db, '2026-09-25'))
    const all = rows("SELECT n, p50, p75, p95 FROM daily WHERE host = 'www.kivalens.org' AND route = '*' AND metric = 'lcp'")
    expect(all).toEqual([{ n: 100, p50: 50, p75: 75, p95: 95 }])
    const views = rows("SELECT route, n FROM daily WHERE host = 'www.kivalens.org' AND metric = 'views' ORDER BY route")
    expect(views).toEqual([{ route: '*', n: 100 }, { route: 'loan', n: 50 }, { route: 'search', n: 50 }])
    // Hosts never mix: the apex's one slow view is the apex's alone.
    expect(rows("SELECT n, p50 FROM daily WHERE host = 'kivalens.org' AND route = '*' AND metric = 'lcp'")).toEqual([{ n: 1, p50: 5000 }])
    // Re-running a day replaces its rows rather than adding to them.
    await db.batch(rollupStatements(db, '2026-09-25'))
    expect(rows("SELECT COUNT(*) AS c FROM daily WHERE host = 'www.kivalens.org' AND route = '*' AND metric = 'lcp'")).toEqual([{ c: 1 }])
  })

  it(`keeps raw rows ${RAW_DAYS} days and daily summaries ${DAILY_DAYS}`, async () => {
    const day = (n: number) => NOW - n * 86_400_000
    await store(report({ view: 'view-old1' }), day(RAW_DAYS + 1))
    await store(report({ view: 'view-new1', errors: [{ message: 'e' }] }), day(RAW_DAYS - 1))
    await store(report({ view: 'view-old2', errors: [{ message: 'e' }] }), day(RAW_DAYS + 1))
    db.raw.exec(`INSERT INTO daily VALUES ('${dayOf(day(DAILY_DAYS + 1))}', 'www.kivalens.org', '*', 'lcp', 1, 1, 1, 1),
                                         ('${dayOf(day(DAILY_DAYS - 1))}', 'www.kivalens.org', '*', 'lcp', 1, 1, 1, 1)`)
    await db.batch(retentionStatements(db, NOW))
    expect(rows('SELECT view FROM views')).toEqual([{ view: 'view-new1' }])
    expect(rows('SELECT day FROM errors')).toEqual([{ day: dayOf(day(RAW_DAYS - 1)) }])
    expect(rows('SELECT day FROM daily')).toEqual([{ day: dayOf(day(DAILY_DAYS - 1)) }])
  })

  it('runs the nightly job end to end, catching up on nights it missed', async () => {
    await store(report({ view: 'view-y001', m: { lcp: 700 } }), NOW - 86_400_000)
    await store(report({ view: 'view-y005', m: { lcp: 300 } }), NOW - 5 * 86_400_000)
    await nightly(db, NOW)
    expect(rows("SELECT day, n, p50 FROM daily WHERE metric = 'lcp' AND route = '*' ORDER BY day")).toEqual([
      { day: '2026-09-20', n: 1, p50: 300 },
      { day: '2026-09-24', n: 1, p50: 700 },
    ])
  })

  it('stays within the free plan: at most 50 D1 queries a night, and a report is one batch of 21 or fewer', () => {
    expect(nightlyStatements(db, NOW).length).toBeLessThanOrEqual(50)
    expect(ROLLUP_DAYS).toBeGreaterThanOrEqual(2)
    const errors = Array.from({ length: 20 }, (_, i) => ({ message: `e${i}` }))
    expect(beaconStatements(db, ok(parseBeacon(report({ errors }), 'www.kivalens.org', HOSTS)), NOW, null).length).toBe(21)
  })
})

describe('usage statistics', () => {
  // A day after usage statistics existed, so a browser number's birthday is real.
  const T = Date.UTC(2026, 9, 10, 12)
  const DAY_MS = 86_400_000
  const ID_A = 'AAAAAAAAAAAAAAAAAAAAAA'
  const ID_B = 'BBBBBBBBBBBBBBBBBBBBBB'
  const usage = (over: Record<string, unknown> = {}) => ({
    id: ID_A, born: '2026-10-01', lender: 1, saved: 2, searches: 3,
    c: { sector: 2, 'sector:none': 1, age: 1, 'mode:both': 3 }, p: { search: 2, loan: 4 }, e: { basket_add: 2, 'preset:popular': 1 },
    ...over,
  })
  let db: ReturnType<typeof memoryD1>
  beforeEach(() => {
    db = memoryD1()
  })
  const store = (body: string, at = T, host = 'www.kivalens.org') => db.batch(beaconStatements(db, ok(parseBeacon(body, host, HOSTS, at)), at, 'US'))
  const rows = (sql: string) => db.raw.prepare(sql).all() as Array<Record<string, unknown>>

  it('accepts the usage part, keeping only names of the right shape and whole counts', () => {
    const today = '2026-10-10'
    const u = parseUsage(usage({ c: { sector: 2, 'Sector!': 1, age: -1, tags: 1.5, ['x'.repeat(41)]: 1, 'sort:newest': 1 }, lender: 'yes', saved: 5000 }), today)
    expect(u).toMatchObject({ browser: ID_A, born: '2026-10-01', lender: 0, saved: 0, searches: 3 })
    expect(u!.counts.c).toEqual({ sector: 2, 'sort:newest': 1 })
    // A page is a route id, as the page's report names it.
    expect(parseUsage(usage({ p: { basketLoan: 1, '/loans/1': 1 } }), today)!.counts.p).toEqual({ basketLoan: 1 })
    // At most 150 names of a kind.
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, 1]))
    expect(Object.keys(parseUsage(usage({ c: many }), today)!.counts.c)).toHaveLength(150)
  })

  it('drops a malformed usage part but keeps the page timings, and reads an impossible birthday as today', () => {
    const b = ok(parseBeacon(report({ u: usage({ id: 'short' }) }), 'www.kivalens.org', HOSTS, T))
    expect(b.view).toMatchObject({ metrics: { lcp: 900 }, usage: null })
    expect(parseUsage(usage({ born: '2019-01-01' }), '2026-10-10')!.born).toBe('2026-10-10')
    expect(parseUsage(usage({ born: '2030-01-01' }), '2026-10-10')!.born).toBe('2026-10-10')
    expect(parseUsage(usage({ born: USAGE_SINCE }), '2026-10-10')!.born).toBe(USAGE_SINCE)
    expect(parseUsage('nope', '2026-10-10')).toBeNull()
  })

  it('stores it with the page view, and nothing for a browser that does not share it', async () => {
    await store(report({ view: 'view-u001', u: usage() }))
    await store(report({ view: 'view-u002' }))
    expect(rows('SELECT view, browser, born, lender, saved, searches, usage FROM views ORDER BY view')).toEqual([
      { view: 'view-u001', browser: ID_A, born: '2026-10-01', lender: 1, saved: 2, searches: 3, usage: JSON.stringify({ c: { sector: 2, 'sector:none': 1, age: 1, 'mode:both': 3 }, p: { search: 2, loan: 4 }, e: { basket_add: 2, 'preset:popular': 1 } }) },
      { view: 'view-u002', browser: null, born: null, lender: null, saved: null, searches: null, usage: null },
    ])
  })

  async function seed() {
    // Browser A: two page loads on two days, a lender ID, number made on Oct 1.
    await store(report({ view: 'view-a001', u: usage() }), T - DAY_MS)
    await store(report({ view: 'view-a002', u: usage({ searches: 1, c: { sector: 1, 'mode:mfi': 1, partner_risk_rating: 1 }, p: { search: 1 }, e: {} }) }), T)
    // Browser B: new on Oct 10, no lender ID, one search with no criteria.
    await store(report({ view: 'view-b001', u: usage({ id: ID_B, born: '2026-10-10', lender: 0, searches: 1, c: { 'mode:both': 1 }, p: { search: 1 }, e: {} }) }), T)
    // A page load that shares nothing, and one on the apex.
    await store(report({ view: 'view-x001' }), T)
    await store(report({ view: 'view-apex', host: 'kivalens.org', u: usage({ id: 'CCCCCCCCCCCCCCCCCCCCCC', born: '2026-10-10' }) }), T, 'kivalens.org')
  }

  it('counts each browser once, new on the day its number was made, with its lender ID and searches', async () => {
    await seed()
    const r = await stats(db, { from: '2026-10-04', to: '2026-10-10', host: 'www.kivalens.org' }, T)
    // A's number was made on Oct 1, before this window: A is returning, B is new.
    expect(r.totals).toEqual({ pages: 4, shared: 3, browsers: 2, new_browsers: 1, lender_browsers: 1, searches: 5 })
    expect(r.daily).toEqual([
      { day: '2026-10-09', pages: 1, shared: 1, browsers: 1, new_browsers: 0, lender_browsers: 1, searches: 3 },
      { day: '2026-10-10', pages: 3, shared: 2, browsers: 2, new_browsers: 1, lender_browsers: 1, searches: 2 },
    ])
    // A window that includes Oct 1 counts A as new too.
    const wider = await stats(db, { from: '2026-10-01', to: '2026-10-10', host: 'www.kivalens.org' }, T)
    expect(wider.totals.new_browsers).toBe(2)
    // Every site: the apex's browser is its own (a site's numbers are its own origin's).
    expect((await stats(db, { from: '2026-10-04', to: '2026-10-10', host: '*' }, T)).totals.browsers).toBe(3)
  })

  it('says how many browsers used each criterion, page and action, and how many times', async () => {
    await seed()
    const r = await stats(db, { from: '2026-10-04', to: '2026-10-10', host: 'www.kivalens.org' }, T)
    const by = (list: Array<{ key: string; browsers: number; n: number }>) => Object.fromEntries(list.map((x) => [x.key, [x.browsers, x.n]]))
    expect(by(r.criteria)).toEqual({ sector: [1, 3], 'sector:none': [1, 1], age: [1, 1], 'mode:both': [2, 4], 'mode:mfi': [1, 1], partner_risk_rating: [1, 1] })
    expect(by(r.pages)).toEqual({ search: [2, 4], loan: [1, 4] })
    expect(by(r.events)).toEqual({ basket_add: [1, 2], 'preset:popular': [1, 1] })
    // Filter depth: A used sector, age and partner_risk_rating (the mode and list modes are not criteria of their own); B none.
    expect(r.depth).toEqual([
      { key: '0', browsers: 1 }, { key: '1', browsers: 0 }, { key: '2', browsers: 0 },
      { key: '3-4', browsers: 1 }, { key: '5-7', browsers: 0 }, { key: '8+', browsers: 0 },
    ])
    expect(r.countries).toEqual([{ key: 'US', browsers: 2, n: 4 }])
    expect(r.landing).toEqual([{ key: 'search', browsers: 2, n: 4 }])
  })

  it('splits page loads by country, device, language and first page, each value on its own row', async () => {
    const at = (view: string, over: Record<string, unknown>, country: string) =>
      db.batch(beaconStatements(db, ok(parseBeacon(report({ view, ...over }), 'www.kivalens.org', HOSTS, T)), T, country))
    await at('view-d001', { device: 'mobile', lang: 'de', route: 'loan', u: usage() }, 'DE')
    await at('view-d002', { device: 'desktop', lang: 'en', route: 'search', u: usage({ id: ID_B }) }, 'US')
    await at('view-d003', { device: 'desktop', lang: 'en', route: 'search' }, 'US')
    const r = await stats(db, { from: '2026-10-10', to: '2026-10-10', host: 'www.kivalens.org' }, T)
    expect(r.countries).toEqual([{ key: 'US', browsers: 1, n: 2 }, { key: 'DE', browsers: 1, n: 1 }])
    expect(r.devices).toEqual([{ key: 'desktop', browsers: 1, n: 2 }, { key: 'mobile', browsers: 1, n: 1 }])
    expect(r.langs).toEqual([{ key: 'en', browsers: 1, n: 2 }, { key: 'de', browsers: 1, n: 1 }])
    expect(r.landing).toEqual([{ key: 'search', browsers: 1, n: 2 }, { key: 'loan', browsers: 1, n: 1 }])
  })

  it('writes month totals nightly while all the month is still in the raw rows, then leaves them standing', async () => {
    await seed()
    await store(report({ view: 'view-sep1', u: usage({ id: 'DDDDDDDDDDDDDDDDDDDDDD', born: '2026-09-28' }) }), Date.UTC(2026, 8, 28, 12))
    // On Oct 10 September is whole inside the 45 days kept, so both months are rewritten.
    expect(monthsToRoll(T)).toEqual(['2026-09', '2026-10'])
    // From mid-November, October's first days are gone: its totals stand as written.
    expect(monthsToRoll(Date.UTC(2026, 10, 20))).toEqual(['2026-11'])
    await nightly(db, T)
    expect(rows("SELECT month, metric, n FROM monthly WHERE host = 'www.kivalens.org' AND month = '2026-09' ORDER BY metric")).toEqual([
      { month: '2026-09', metric: 'browsers', n: 1 },
      { month: '2026-09', metric: 'lender_browsers', n: 1 },
      { month: '2026-09', metric: 'new_browsers', n: 1 },
      { month: '2026-09', metric: 'pages', n: 1 },
      { month: '2026-09', metric: 'searches', n: 3 },
      { month: '2026-09', metric: 'shared', n: 1 },
    ])
    expect(rows("SELECT key, browsers, n FROM monthly_usage WHERE month = '2026-10' AND host = 'www.kivalens.org' AND kind = 'c' AND key = 'sector'")).toEqual([{ key: 'sector', browsers: 1, n: 3 }])
    expect(rows("SELECT key, browsers FROM monthly_usage WHERE month = '2026-10' AND host = 'www.kivalens.org' AND kind = 'd' ORDER BY key")).toEqual([
      { key: '0', browsers: 1 },
      { key: '3-4', browsers: 1 },
    ])
    // Re-running replaces rather than adds.
    await db.batch(monthlyStatements(db, '2026-10'))
    expect(rows("SELECT COUNT(*) AS c FROM monthly_usage WHERE month = '2026-10' AND kind = 'c' AND key = 'sector' AND host = 'www.kivalens.org'")).toEqual([{ c: 1 }])
    // The dashboard's months: September from the totals, October live.
    const r = await stats(db, { from: '2026-10-04', to: '2026-10-10', host: 'www.kivalens.org' }, T)
    expect(r.months.map((m) => [m.month, m.live, m.browsers])).toEqual([['2026-09', false, 1], ['2026-10', true, 2]])
    // Still inside the free plan's 50 queries a night with two months to write.
    expect(nightlyStatements(db, T).length).toBeLessThanOrEqual(50)
  })

  // The MFI Builder game (mfi.kivalens.org) sends the shape mfi-builder/src/usage.ts buildReport makes:
  // no timings, route 'game', and usage whose actions are its milestones, where the visit came from and
  // how long was played.
  const GAME_HOSTS = new Set([...HOSTS, 'mfi.kivalens.org'])
  const gameReport = (view: string, u?: Record<string, unknown>) =>
    JSON.stringify({ v: 1, view, host: 'mfi.kivalens.org', route: 'game', version: 'index-DpZUMW9U', final: true, lang: 'en', device: 'desktop', ...(u ? { u } : {}) })
  const gameUsage = (id: string, e: Record<string, number>, p: Record<string, number> = { overview: 1 }) =>
    ({ id, born: '2026-09-28', lender: 0, saved: 0, searches: 0, c: {}, p, e })
  const storeGame = (body: string, at = T) => db.batch(beaconStatements(db, ok(parseBeacon(body, 'mfi.kivalens.org', GAME_HOSTS, at)), at, 'CA'))

  it('takes the MFI game\'s reports as its own site, and counts its players, milestones, arrivals and views', async () => {
    // Only once the game's origin is allowed (wrangler.jsonc).
    expect('refused' in parseBeacon(gameReport('game-0001'), 'mfi.kivalens.org', HOSTS, T)).toBe(true)
    const allowed = readFileSync(path.join(__dirname, '../wrangler.jsonc'), 'utf8')
    expect(allowed).toMatch(/"ALLOWED_ORIGINS": "[^"]*https:\/\/mfi\.kivalens\.org/)
    await storeGame(gameReport('game-0001', gameUsage(ID_A, { 'reached:setup': 1, 'reached:opened': 1, 'first:setup': 1, 'first:opened': 1, 'from:kiva': 1, days: 30, minutes: 12 }, { overview: 2, lending: 1 })))
    await storeGame(gameReport('game-0002', gameUsage(ID_B, { 'reached:setup': 1, 'first:setup': 1, 'from:kivalens': 1, minutes: 3 })))
    // A player with Global Privacy Control: a page load, nothing else.
    await storeGame(gameReport('game-0003'))
    await seed()
    const r = await stats(db, { from: '2026-10-04', to: '2026-10-10', host: 'mfi.kivalens.org' }, T)
    expect(r.totals).toMatchObject({ pages: 3, shared: 2, browsers: 2, lender_browsers: 0, searches: 0 })
    const by = (list: Array<{ key: string; browsers: number; n: number }>) => Object.fromEntries(list.map((x) => [x.key, [x.browsers, x.n]]))
    expect(by(r.events)).toEqual({
      'reached:setup': [2, 2], 'reached:opened': [1, 1], 'first:setup': [2, 2], 'first:opened': [1, 1],
      'from:kiva': [1, 1], 'from:kivalens': [1, 1], days: [1, 30], minutes: [2, 15],
    })
    expect(by(r.pages)).toEqual({ overview: [2, 3], lending: [1, 1] })
    expect(r.landing).toEqual([{ key: 'game', browsers: 2, n: 3 }])
    // KivaLens's own numbers are untouched by the game's.
    expect((await stats(db, { from: '2026-10-04', to: '2026-10-10', host: 'www.kivalens.org' }, T)).totals.browsers).toBe(2)
  })

  it('adds up the game\'s first counts over every month kept, so a player is counted once ever', async () => {
    const SEP = Date.UTC(2026, 8, 28, 12)
    // September: A sets up and opens. October: A comes back (no new first counts) and B sets up.
    await storeGame(gameReport('game-s001', gameUsage(ID_A, { 'reached:setup': 1, 'reached:opened': 1, 'first:setup': 1, 'first:opened': 1 })), SEP)
    await storeGame(gameReport('game-o001', gameUsage(ID_A, { 'reached:setup': 1, 'reached:opened': 1, 'reached:first_loan': 1, 'first:first_loan': 1 })), T)
    await storeGame(gameReport('game-o002', gameUsage(ID_B, { 'reached:setup': 1, 'first:setup': 1 })), T)
    await nightly(db, T)
    const r = await stats(db, { from: '2026-10-04', to: '2026-10-10', host: 'mfi.kivalens.org' }, T)
    expect(r.firsts).toEqual([{ key: 'first:first_loan', n: 1 }, { key: 'first:opened', n: 1 }, { key: 'first:setup', n: 2 }])
    // In the window, both players are at setup or beyond.
    expect(r.events.find((x) => x.key === 'reached:setup')).toMatchObject({ browsers: 2 })
    // Once September's raw rows expire, its month totals still carry its first counts.
    db.raw.exec("DELETE FROM views WHERE day < '2026-10-01'")
    expect((await stats(db, { from: '2026-10-04', to: '2026-10-10', host: 'mfi.kivalens.org' }, T)).firsts).toEqual(r.firsts)
    // A site with none has none.
    expect((await stats(db, { from: '2026-10-04', to: '2026-10-10', host: 'www.kivalens.org' }, T)).firsts).toEqual([])
  })

  it('reads a window inside the raw rows only, and a site it knows', () => {
    const q = (s: string) => parseStatsQuery(new URL(`https://rum.kivalens.org/v1/stats?${s}`), T, HOSTS)
    expect(q('')).toEqual({ from: '2026-09-11', to: '2026-10-10', host: 'www.kivalens.org' })
    expect(q('from=2026-01-01&to=2026-10-10&host=*')).toEqual({ from: dayOf(T - (RAW_DAYS - 1) * DAY_MS), to: '2026-10-10', host: '*' })
    expect(q('from=2026-10-10&to=2026-10-01')).toEqual({ error: 'The window ends before it starts.' })
    expect(q('host=evil.example')).toEqual({ error: 'Unknown host.' })
    expect(q('from=yesterday')).toEqual({ error: 'Dates are YYYY-MM-DD.' })
  })

  it('opens the numbers only to the key', async () => {
    const req = (auth?: string) => new Request('https://rum.kivalens.org/v1/stats', { headers: auth ? { Authorization: auth } : {} })
    expect(await authorized(req('Bearer s3cret'), 's3cret')).toBe(true)
    expect(await authorized(req('Bearer s3cre'), 's3cret')).toBe(false)
    expect(await authorized(req(), 's3cret')).toBe(false)
    expect(await authorized(req('s3cret'), 's3cret')).toBe(false)
    // No key configured: nobody gets in, however the request is shaped.
    expect(await authorized(req('Bearer '), undefined)).toBe(false)
  })

  it('serves the dashboard under a strict policy, and the numbers only with the key', async () => {
    await seed()
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext
    const env = (key?: string) => ({ DB: db as unknown as D1Database, ALLOWED_ORIGINS: 'https://www.kivalens.org,https://kivalens.org', STATS_KEY: key })
    const get = (path: string, key?: string, auth?: string) =>
      worker.fetch(new Request(`https://rum.kivalens.org${path}`, { headers: auth ? { Authorization: auth } : {} }) as never, env(key) as never, ctx)
    const page = await get('/dashboard', 'k')
    expect(page.status).toBe(200)
    expect(page.headers.get('Content-Security-Policy')).toContain("script-src 'self'")
    expect(page.headers.get('X-Robots-Tag')).toContain('noindex')
    expect(await page.text()).toContain('<script src="/dashboard.js"></script>')
    const js = await (await get('/dashboard.js', 'k')).text()
    // The page's code carries names, never numbers: those need the key.
    expect(js).toContain('"sector":"Sector"')
    expect(() => new Function(js)).not.toThrow()
    expect(js).toContain('"gameHost":"mfi.kivalens.org"')
    expect(js).toContain('"second_office","Opened a second office"')
    // The game's chart counts players, in its heading and in each day's hover alike.
    expect(js).toContain("isGame() ? 'Players per day' : 'Browsers per day'")
    expect(js).toContain("isGame() ? ' players (' : ' browsers ('")
    expect(await (await get('/dashboard', 'k')).text()).toContain('<option value="mfi.kivalens.org">')
    expect(js).not.toContain(ID_A)
    expect((await get('/v1/stats', undefined, 'Bearer k')).status).toBe(503)
    expect((await get('/v1/stats', 'k')).status).toBe(401)
    expect((await get('/v1/stats', 'k', 'Bearer wrong')).status).toBe(401)
    const ok200 = await get('/v1/stats?from=2026-10-04&to=2026-10-10', 'k', 'Bearer k')
    expect(ok200.status).toBe(200)
    expect(ok200.headers.get('Cache-Control')).toBe('no-store')
    const body = (await ok200.json()) as { totals: { browsers: number } }
    expect(body.totals.browsers).toBeGreaterThanOrEqual(0)
  })

  it('answers plain HTTP only with a way to HTTPS, and never reads the numbers over it', async () => {
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext
    const env = { DB: db as unknown as D1Database, ALLOWED_ORIGINS: 'https://www.kivalens.org', STATS_KEY: 'k' }
    const send = (url: string, init: RequestInit = {}) => worker.fetch(new Request(url, init) as never, env as never, ctx)
    for (const [from, to] of [
      ['http://rum.kivalens.org/dashboard', 'https://rum.kivalens.org/dashboard'],
      ['http://rum.kivalens.org/dashboard.js?v=2', 'https://rum.kivalens.org/dashboard.js?v=2'],
      ['http://rum.kivalens.org:8080/v1/health', 'https://rum.kivalens.org/v1/health'],
      ['http://rum.kivalens.org/.well-known/security.txt', 'https://rum.kivalens.org/.well-known/security.txt'],
    ]) {
      const response = await send(from)
      expect(response.status, from).toBe(301)
      expect(response.headers.get('Location'), from).toBe(to)
    }
    expect((await send('http://rum.kivalens.org/dashboard', { method: 'HEAD' })).status).toBe(301)
    const beacon = await send('http://rum.kivalens.org/v1/beacon', { method: 'POST', headers: { Origin: 'https://www.kivalens.org' }, body: '{}' })
    expect(beacon.status).toBe(308)
    expect(beacon.headers.get('Location')).toBe('https://rum.kivalens.org/v1/beacon')
    expect((await send('http://rum.kivalens.org/v1/beacon', { method: 'OPTIONS', headers: { Origin: 'https://www.kivalens.org' } })).status).toBe(308)
    // The key has already crossed the network unencrypted: no numbers, and no redirect that would hide the mistake.
    for (const [url, auth] of [
      ['http://rum.kivalens.org/v1/stats?from=2026-10-04&to=2026-10-10', 'Bearer k'],
      ['http://rum.kivalens.org/v1/stats', undefined],
      ['http://rum.kivalens.org/v1/stats/', undefined],
      ['http://rum.kivalens.org:8080/v1/stats', 'Bearer k'],
      ['http://rum.kivalens.org/dashboard', 'Bearer k'],
    ] as const) {
      const refused = await send(url, { headers: auth ? { Authorization: auth } : {} })
      expect(refused.status, url).toBe(403)
      expect(refused.headers.get('Location'), url).toBeNull()
      expect(await refused.json(), url).toEqual({ error: 'Plain HTTP is refused. Use https://rum.kivalens.org.' })
    }
    // The certificate authority reads these over plain HTTP; they answer as they would over HTTPS.
    for (const path of ['/.well-known/acme-challenge/t1', '/.well-known/pki-validation/t2.txt']) {
      const response = await send(`http://rum.kivalens.org${path}`)
      expect(response.status, path).toBe(404)
      expect(response.headers.get('Location'), path).toBeNull()
    }
  })

  it('tells browsers to use HTTPS on every answer, and keeps the dashboard out of frames', async () => {
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext
    const env = { DB: db as unknown as D1Database, ALLOWED_ORIGINS: 'https://www.kivalens.org', STATS_KEY: 'k' }
    const send = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://rum.kivalens.org${path}`, init) as never, env as never, ctx)
    const answers = [
      await send('/dashboard'), await send('/dashboard.css'), await send('/dashboard.js'), await send('/v1/health'),
      await send('/v1/stats'), await send('/no-such-path'),
      await send('/v1/beacon', { method: 'OPTIONS', headers: { Origin: 'https://www.kivalens.org' } }),
    ]
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 401, 404, 204])
    for (const response of answers) expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains')
    for (const response of answers.slice(0, 3)) {
      expect(response.headers.get('X-Frame-Options')).toBe('DENY')
      expect(response.headers.get('Permissions-Policy')).toContain('camera=()')
      expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    }
  })

  it('rejects an oversized beacon before consuming an unbounded request body', async () => {
    const ctx = { waitUntil: () => {} } as unknown as ExecutionContext
    const env = { DB: db as unknown as D1Database, ALLOWED_ORIGINS: 'https://www.kivalens.org' }
    const url = 'https://rum.kivalens.org/v1/beacon'
    const origin = { Origin: 'https://www.kivalens.org' }
    const declared = new Request(url, {
      method: 'POST', headers: { ...origin, 'Content-Length': String(MAX_BODY_BYTES + 1) }, body: 'x',
    })
    expect((await worker.fetch(declared as never, env as never, ctx)).status).toBe(413)

    let canceled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(32 * 1024)) },
      cancel() { canceled = true },
    })
    const unknownLength = new Request(url, {
      method: 'POST', headers: origin, body: stream, duplex: 'half',
    } as RequestInit & { duplex: 'half' })
    expect((await worker.fetch(unknownLength as never, env as never, ctx)).status).toBe(413)
    expect(canceled).toBe(true)
  })

  it('ends a stalled beacon upload without storing it', async () => {
    vi.useFakeTimers()
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    let canceled = false
    const stream = new ReadableStream<Uint8Array>({
      start(c) { controller = c; c.enqueue(new TextEncoder().encode('{')) },
      cancel() { canceled = true },
    })
    const request = new Request('https://rum.kivalens.org/v1/beacon', {
      method: 'POST', headers: { Origin: 'https://www.kivalens.org' }, body: stream, duplex: 'half',
    } as RequestInit & { duplex: 'half' })
    const waitUntil = vi.fn()
    const ctx = { waitUntil } as unknown as ExecutionContext
    const env = { DB: db as unknown as D1Database, ALLOWED_ORIGINS: 'https://www.kivalens.org' }
    const responsePromise = worker.fetch(request as never, env as never, ctx)
    let response: Response | undefined
    void responsePromise.then((value) => { response = value })
    try {
      await vi.advanceTimersByTimeAsync(10_001)
      expect(response?.status).toBe(408)
      expect(canceled).toBe(true)
      expect(waitUntil).not.toHaveBeenCalled()
    } finally {
      if (!canceled) controller?.close()
      await responsePromise
      vi.useRealTimers()
    }
  })
})
