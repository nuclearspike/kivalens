#!/usr/bin/env node
// Checks that the live collector at rum.kivalens.org (cloudflare/rum) is reachable only over HTTPS: plain-HTTP
// pages, files and beacons, on port 80 and Cloudflare's other HTTP ports, redirect to HTTPS; /v1/stats over plain
// HTTP is refused with no numbers on every one of those ports; the certificate-validation paths are not
// redirected (they keep the 404 they had before). Every HTTPS answer, including the bare hostname's 404, carries
// the six headers graded by Security Headers, and a beacon preflight still allows the KivaLens site.
//
//   node scripts/check-rum-https.mjs [--host rum.kivalens.org]
//
// Free: a few GET, HEAD, OPTIONS and POST requests, with no stats key and nothing stored. Redirects are not
// followed, so the POST to /v1/beacon never reaches the collector's tables. Exit 0 when every check passes, 1 when
// any fails.

const opt = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback }
const HOST = opt('--host', 'rum.kivalens.org')
const HTTP_PORTS = ['', ':8080', ':8880', ':2052', ':2082', ':2086', ':2095']
const ORIGIN = 'https://www.kivalens.org'
const HTTPS_HEADERS = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
}
const DEFAULT_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
let failures = 0

const send = (url, init = {}) => fetch(url, {
  ...init, redirect: 'manual', signal: AbortSignal.timeout(15_000),
  headers: { 'User-Agent': 'kivalens check-rum-https', ...init.headers },
})

function check(label, ok, detail) {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  (${detail})` : ''}`)
}

async function attempt(label, fn) {
  try { await fn() } catch (error) { check(label, false, error.message) }
}

async function redirects(from, to, status, method = 'GET', init = {}) {
  await attempt(`${method} ${from}`, async () => {
    const response = await send(from, { method, ...init })
    const location = response.headers.get('location')
    check(`${method} ${from} -> ${status} ${to}`, response.status === status && location === to, `${response.status} ${location ?? ''}`)
  })
}

for (const [path, status, method = 'GET'] of [
  ['/', 404], ['/', 404, 'HEAD'], ['/dashboard', 200], ['/dashboard.css', 200], ['/dashboard.js', 200],
  ['/v1/health', 200], ['/v1/stats', 401], ['/no-such-path', 404], ['/v1/beacon', 204, 'OPTIONS'],
]) {
  const url = `https://${HOST}${path}`
  await attempt(`${method} ${url}`, async () => {
    const response = await send(url, { method, headers: method === 'OPTIONS' ? { Origin: ORIGIN } : {} })
    const badHeaders = Object.entries(HTTPS_HEADERS)
      .filter(([name, value]) => response.headers.get(name) !== value)
      .map(([name]) => name)
    const csp = response.headers.get('content-security-policy') ?? ''
    const validCsp = path.startsWith('/dashboard')
      ? ["default-src 'none'", "frame-ancestors 'none'", "script-src 'self'", "connect-src 'self'"]
        .every((directive) => csp.split(';').some((part) => part.trim() === directive))
      : csp === DEFAULT_CSP
    if (!validCsp) badHeaders.push('content-security-policy')
    check(`${method} ${url} answers ${status} with all security headers`, response.status === status && badHeaders.length === 0,
      badHeaders.length ? `status ${response.status}, missing or unexpected: ${badHeaders.join(', ')}` : String(response.status))
    // The site and collector ship separately. A healthy but outdated Worker
    // can still show raw keys or put an imported criterion under Other.
    if (path === '/dashboard.js') {
      const js = await response.text()
      for (const [key, name] of [
        ['aboutWhatsNew', 'About › What’s New'],
        ['limit_results', 'Results cap (imported search)'],
        ['limit_results', 'Borrower'],
        ['partner_country_code', 'Partner country (imported search)'],
        ['partner_country_code', 'Partner'],
      ]) {
        check(`dashboard maps ${key} to ${name}`, js.includes(`${JSON.stringify(key)}:${JSON.stringify(name)}`))
      }
    }
    if (method === 'OPTIONS') {
      check('beacon preflight allows KivaLens to POST', response.headers.get('access-control-allow-origin') === ORIGIN
        && response.headers.get('access-control-allow-methods') === 'POST, OPTIONS' && response.headers.get('vary') === 'Origin')
    }
  })
}

for (const port of HTTP_PORTS) await redirects(`http://${HOST}${port}/dashboard`, `https://${HOST}/dashboard`, 301)
await redirects(`http://${HOST}/`, `https://${HOST}/`, 301)
await redirects(`http://${HOST}/no-such-path`, `https://${HOST}/no-such-path`, 301)
await redirects(`http://${HOST}/dashboard.js?from=check`, `https://${HOST}/dashboard.js?from=check`, 301)
await redirects(`http://${HOST}/v1/health`, `https://${HOST}/v1/health`, 301, 'HEAD')
await redirects(`http://${HOST}/v1/beacon`, `https://${HOST}/v1/beacon`, 308, 'POST',
  { headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: '{}' })
await redirects(`http://${HOST}/v1/beacon`, `https://${HOST}/v1/beacon`, 308, 'OPTIONS', { headers: { Origin: ORIGIN } })

for (const target of [...HTTP_PORTS.map((port) => `${port}/v1/stats`), '/v1/stats/']) {
  await attempt(`GET http://${HOST}${target}`, async () => {
    const response = await send(`http://${HOST}${target}`)
    const body = await response.text()
    check(`GET http://${HOST}${target} is refused, not redirected`,
      response.status === 403 && !response.headers.get('location') && body.includes('Plain HTTP is refused'), `${response.status} ${body.slice(0, 80)}`)
  })
}

for (const path of ['/.well-known/acme-challenge/check-rum-https', '/.well-known/pki-validation/check-rum-https.txt']) {
  await attempt(`GET http://${HOST}${path}`, async () => {
    const response = await send(`http://${HOST}${path}`)
    check(`GET http://${HOST}${path} keeps its 404, not a redirect (certificate validation)`,
      response.status === 404 && !response.headers.get('location'), String(response.status))
  })
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exitCode = failures ? 1 : 0
