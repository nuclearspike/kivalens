import { MAX_BODY_BYTES, parseBeacon } from './beacon'
import { DASHBOARD_CSP, dashboardCss, dashboardHtml, dashboardJs } from './dashboard'
import { authorized, parseStatsQuery, stats } from './stats'
import { beaconStatements, nightly, type SqlDatabase } from './store'

/**
 * rum.kivalens.org: the first-party collector for kivalens.org's real-user
 * measurement and browser errors (src/lib/rum sends; migrations/ holds the
 * tables). A page report is one small text POST; the answer is always quick and
 * never an error page, because a lender's browser is not the place to debug the
 * collector. `wrangler tail` shows refusals.
 */

interface Env {
  DB: D1Database
  BEACON_LIMIT?: { limit(opts: { key: string }): Promise<{ success: boolean }> }
  /** Comma-separated page origins allowed to report, e.g. https://www.kivalens.org */
  ALLOWED_ORIGINS: string
  /** The owner's key for /v1/stats and the dashboard (wrangler secret put STATS_KEY). Unset: no access. */
  STATS_KEY?: string
}

const CONTENT_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }
const PRIVATE_HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }
const HTTPS_SECURITY_HEADERS = {
  ...CONTENT_HEADERS,
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
}
const API_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
/** The certificate authority reads these over plain HTTP when the hostname's certificate is issued or renewed. */
const VALIDATION_PATHS = ['/.well-known/acme-challenge/', '/.well-known/pki-validation/']

/**
 * Plain HTTP serves nothing here, on port 80 or Cloudflare's other HTTP ports. A page, file or beacon is
 * redirected to the same path and query over HTTPS on the standard port (308 keeps a beacon a POST). The numbers
 * (/v1/stats and anything under it) and any request carrying a key are refused instead: the key has already
 * crossed the network unencrypted, and a redirect would make sending it that way look as if it worked. The
 * validation paths are left out of this rule and get the answer they had before it existed, because Cloudflare
 * documents that a redirect there can fail a certificate renewal.
 */
function plainHttp(request: Request, url: URL): Response | null {
  if (url.protocol !== 'http:' || VALIDATION_PATHS.some((p) => url.pathname.startsWith(p))) return null
  const secure = new URL(url)
  secure.protocol = 'https:'
  secure.port = ''
  if (request.headers.has('Authorization') || url.pathname === '/v1/stats' || url.pathname.startsWith('/v1/stats/')) {
    const body = JSON.stringify({ error: `Plain HTTP is refused. Use ${secure.origin}.` })
    return new Response(body, { status: 403, headers: { ...PRIVATE_HEADERS, ...CONTENT_HEADERS, 'Content-Type': 'application/json; charset=utf-8' } })
  }
  const status = request.method === 'GET' || request.method === 'HEAD' ? 301 : 308
  return new Response(null, { status, headers: { Location: secure.href } })
}

/** The dashboard's three files: public code, no data. The data needs the key (/v1/stats). */
function dashboardFile(pathname: string): Response | null {
  const page = (body: string, type: string) =>
    new Response(body, { headers: { ...PRIVATE_HEADERS, 'Content-Security-Policy': DASHBOARD_CSP, 'Content-Type': `${type}; charset=utf-8` } })
  if (pathname === '/dashboard' || pathname === '/dashboard/') return page(dashboardHtml, 'text/html')
  if (pathname === '/dashboard.css') return page(dashboardCss, 'text/css')
  if (pathname === '/dashboard.js') return page(dashboardJs(), 'text/javascript')
  return null
}

function cors(origin: string | null, allowed: ReadonlySet<string>): Record<string, string> {
  return origin && allowed.has(origin)
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
    : {}
}

const BEACON_READ_TIMEOUT_MS = 10_000
/**
 * Count stream bytes because Content-Length can be forged or absent.
 * Return null for oversize, undefined for timeout, or the decoded body.
 */
async function readBeaconBody(request: Request): Promise<string | null | undefined> {
  const declared = Number(request.headers.get('Content-Length'))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    void request.body?.cancel().catch(() => {})
    return null
  }
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), BEACON_READ_TIMEOUT_MS)
  })
  let canceled = false
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), deadline])
      if (!next) {
        canceled = true
        void reader.cancel().catch(() => {})
        return undefined
      }
      const { done, value } = next
      if (done) return body + decoder.decode()
      bytes += value.byteLength
      if (bytes > MAX_BODY_BYTES) {
        canceled = true
        void reader.cancel().catch(() => {})
        return null
      }
      body += decoder.decode(value, { stream: true })
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    // The canceled stream is discarded with this request; no lock handoff is needed.
    if (!canceled) reader.releaseLock()
  }
}

async function statsResponse(request: Request, env: Env, url: URL): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...PRIVATE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' } })
  if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405)
  if (!env.STATS_KEY) return json({ error: 'No stats key is configured.' }, 503)
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  if (env.BEACON_LIMIT && !(await env.BEACON_LIMIT.limit({ key: `stats:${ip}` })).success) return json({ error: 'Too many requests.' }, 429)
  if (!(await authorized(request, env.STATS_KEY))) return json({ error: 'Unauthorized' }, 401)
  const origins = env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  const hosts = new Set(origins.map((o) => new URL(o).host))
  const q = parseStatsQuery(url, Date.now(), hosts)
  if ('error' in q) return json(q, 400)
  try {
    return json(await stats(env.DB as unknown as SqlDatabase, q, Date.now()))
  } catch (e) {
    console.error('stats failed', e)
    return json({ error: 'The numbers could not be read.' }, 500)
  }
}

/** An HTTPS request: the dashboard, the owner's numbers, or a page's report. */
async function answer(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const origins = new Set(env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean))
  const origin = request.headers.get('Origin')
  const headers = cors(origin, origins)

  if (url.pathname === '/v1/health') return new Response('ok', { headers: { 'Cache-Control': 'no-store' } })
  if (request.method === 'GET') {
    const file = dashboardFile(url.pathname)
    if (file) return file
  }
  if (url.pathname === '/v1/stats') return statsResponse(request, env, url)
  if (url.pathname !== '/v1/beacon') return new Response('Not found', { status: 404 })
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers })

  try {
    if (!origin || !origins.has(origin)) return new Response(null, { status: 403 })
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
    if (env.BEACON_LIMIT && !(await env.BEACON_LIMIT.limit({ key: ip })).success) {
      return new Response(null, { status: 429, headers })
    }
    const body = await readBeaconBody(request)
    if (body === undefined) return new Response(null, { status: 408, headers })
    if (body === null) return new Response(null, { status: 413, headers })
    const hosts = new Set([...origins].map((o) => new URL(o).host))
    const beacon = parseBeacon(body, new URL(origin).host, hosts)
    if ('refused' in beacon) {
      console.log(`refused: ${beacon.refused}`)
      return new Response(null, { status: 400, headers })
    }
    const cf = (request as Request & { cf?: { country?: string } }).cf
    const country = typeof cf?.country === 'string' && /^[A-Z]{2}$/.test(cf.country) ? cf.country : null
    const db = env.DB as unknown as SqlDatabase
    // Stored after the answer goes back, so the page is never kept waiting.
    ctx.waitUntil(
      db.batch(beaconStatements(db, beacon, Date.now(), country)).catch((e: unknown) => {
        console.error('store failed', e)
      }),
    )
    return new Response(null, { status: 204, headers })
  } catch (e) {
    console.error('beacon failed', e)
    return new Response(null, { status: 204, headers })
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    const insecure = plainHttp(request, url)
    if (insecure) return insecure
    const response = await answer(request, env, ctx, url)
    // Apply the policy to every HTTPS response, including the root 404 and bodyless beacons.
    if (url.protocol === 'https:') {
      for (const [name, value] of Object.entries(HTTPS_SECURITY_HEADERS)) response.headers.set(name, value)
      if (!response.headers.has('Content-Security-Policy')) response.headers.set('Content-Security-Policy', API_CSP)
    }
    return response
  },

  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(nightly(env.DB as unknown as SqlDatabase, Date.now()))
  },
} satisfies ExportedHandler<Env>
