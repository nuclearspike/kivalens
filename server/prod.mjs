/**
 * prod.mjs — KivaLens production server (Heroku).
 *
 * Serves the built SPA from dist/ and mounts the shared API + proxy handlers
 * (server/klCore.mjs) — the exact same endpoints the Vite dev plugin serves.
 * Runs on Node builtins plus a single runtime dependency (`redis`, a regular
 * dependency so it survives Heroku's devDependency prune) used only for the
 * optional warm-start cache (server/klCache.mjs). Start with `node server/prod.mjs`.
 */

import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createState, startRefresh, handleApi, handleProxy, handleRss } from './klCore.mjs'
import { handleChat } from './aiChat.mjs'
import { closeCache } from './klCache.mjs'
import { configureNodeRuntime } from './nodeRuntime.mjs'
import { nodeGzip, sendResponse, toRequest } from './nodeAdapter.mjs'
import { pageOf } from './routeMap.mjs'
import { releaseShell } from './releaseShell.mjs'
import { canonicalRedirect } from './canonicalUrl.mjs'
import { legacyRedirect } from './legacyRedirect.mjs'
import { shellLookup } from './pageMeta.mjs'
import { renderShell } from './shell.mjs'
import { buildSitemap } from './sitemap.mjs'
import { handleAiDiscovery } from './aiDiscovery.mjs'
import { SECURITY_HEADERS } from './securityHeaders.mjs'
import { litePrivacyResponseForRequest } from './litePrivacy.mjs'

const PORT = process.env.PORT || 3000
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const log = (msg) => console.log(`[KL] ${msg}`)

// ---------------------------------------------------------------------------
// Security headers: the shared set (securityHeaders.mjs), on every response.
// ---------------------------------------------------------------------------

function setSecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value)
}

// ---------------------------------------------------------------------------
// Static file serving. The app's routes are real paths, so a request for a page
// is served the shell (the router takes it from there) and only a request that
// looks like a file it does not have is a 404.
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

const COMPRESSIBLE = new Set(['.css', '.html', '.js', '.json', '.mjs', '.svg', '.txt', '.webmanifest'])

// What a missing path has to look like to be answered 404 rather than the app
// shell. The list is the file kinds this site actually serves, so a path
// segment that merely contains a dot stays a page.
const ASSET_EXTENSION =
  /\.(js|mjs|css|map|json|webmanifest|html|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|txt|xml)$/i

function acceptedEncoding(req, filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (!COMPRESSIBLE.has(ext)) return null
  const accepted = new Map(
    String(req.headers['accept-encoding'] || '')
      .split(',')
      .map((part) => {
        const [name, ...params] = part.trim().toLowerCase().split(';')
        const qParam = params.find((param) => param.trim().startsWith('q='))
        const q = qParam ? Number(qParam.trim().slice(2)) : 1
        return [name, Number.isFinite(q) ? q : 0]
      }),
  )
  const quality = (name) => accepted.get(name) ?? accepted.get('*') ?? 0
  if (quality('br') > 0 && fs.existsSync(`${filePath}.br`)) return { name: 'br', file: `${filePath}.br` }
  if (quality('gzip') > 0 && fs.existsSync(`${filePath}.gz`)) return { name: 'gzip', file: `${filePath}.gz` }
  return null
}

function sendFile(req, res, filePath, status = 200) {
  const ext = path.extname(filePath).toLowerCase()
  const encoded = acceptedEncoding(req, filePath)
  const source = encoded?.file || filePath
  fs.readFile(source, (err, data) => {
    if (err) {
      res.statusCode = 404
      res.end('Not found')
      return
    }
    res.statusCode = status
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream')
    if (COMPRESSIBLE.has(ext)) res.setHeader('Vary', 'Accept-Encoding')
    if (encoded) res.setHeader('Content-Encoding', encoded.name)
    res.setHeader('Content-Length', data.length)
    if (filePath.includes(`${path.sep}assets${path.sep}`)) {
      // Vite content-hashes asset filenames — safe to cache forever.
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    } else if (ext === '.html') {
      res.setHeader('Cache-Control', 'no-cache')
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600')
    }
    if (req.method === 'HEAD') res.end()
    else res.end(data)
  })
}

/**
 * The app shell, with this page's own title, description, canonical address and
 * share card written into it.
 *
 * The site is one page driven by the History API, so the shell is the only HTML
 * there is: a crawler or a link preview reads whatever this writes, and the app
 * writes the same fields again in the lender's language as they move around.
 * Only the unmodified template and the Search variant live across requests.
 */
const readShell = releaseShell(DIST)

async function serveShell(state, req, res, pathname, search) {
  let html
  try {
    html = await readShell(pageOf(pathname) === 'search')
  } catch {
    res.statusCode = 500
    res.end('Shell unavailable')
    return
  }
  // The page's own head, and an ETag over the finished body (shell.mjs).
  const { body, etag } = renderShell(html, { pathname, search, lookup: shellLookup(state, pathname) })
  res.setHeader('Content-Type', MIME['.html'])
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('ETag', etag)
  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304
    res.end()
    return
  }
  res.statusCode = 200
  res.setHeader('Content-Length', Buffer.byteLength(body))
  if (req.method === 'HEAD') res.end()
  else res.end(body)
}

/**
 * A path, decoded where it can be. `decodeURIComponent` throws on a half-written
 * escape — `/%FF` — which anyone can send, so a throw here would take the whole
 * process with it. The raw path stands in; it will match no file and no route,
 * and the visitor gets the app.
 */
function safeDecode(pathname) {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

// A tab opened before a release still imports the previous catalog filenames.
// Only these data-only modules share a stable interface (a default export keyed
// by translation ID). Never substitute a new application chunk for an old one.
const CATALOG_PATH = /^\/assets\/(es|fr|de|it|nl|pt-BR|ja|zh-Hans)-[\w-]{8}\.js$/
const catalogs = new Map()
const releaseAssets = new Set()
for (const file of fs.readdirSync(path.join(DIST, 'assets'), { withFileTypes: true })) {
  const url = '/assets/' + file.name
  if (file.isFile() && /-[\w-]{8}\.(?:js|css)$/.test(file.name)) releaseAssets.add(url)
  const match = CATALOG_PATH.exec(url)
  if (match && file.isFile()) catalogs.set(match[1], url)
}

function serveStatic(state, req, res) {
  const [rawPath, rawQuery] = (req.url || '/').split('?')
  const search = rawQuery ? `?${rawQuery}` : ''

  // Strip query, decode, normalize
  let pathname = safeDecode(rawPath)
  if (pathname === '/') return serveShell(state, req, res, '/', search)

  // Resolve against DIST and guard against path traversal
  const resolved = path.normalize(path.join(DIST, pathname))
  if (!resolved.startsWith(DIST + path.sep)) {
    res.statusCode = 403
    res.end('Forbidden')
    return
  }

  fs.stat(resolved, (err, stat) => {
    if (!err && stat.isFile()) return sendFile(req, res, resolved)
    if (err?.code === 'ENOENT' && (req.method === 'GET' || req.method === 'HEAD')) {
      const match = CATALOG_PATH.exec(pathname)
      const current = match && catalogs.get(match[1])
      if (current && current !== pathname) {
        // Cache the real file under its own hash, never the redirect across releases.
        res.writeHead(302, { Location: current, 'Cache-Control': 'no-store' })
        res.end()
        return
      }
    }
    // No file. A request a browser makes for a page is a client route and gets
    // the app shell; anything else is a genuine 404. Asking whether the request
    // accepts HTML rather than whether the path has a file extension keeps a
    // path segment containing a dot — a loan or partner id one day — from being
    // mistaken for a file.
    const accept = String(req.headers.accept || '')
    const wantsPage = accept.includes('text/html') || accept.includes('*/*') || accept === ''
    if (wantsPage && !ASSET_EXTENSION.test(pathname)) {
      serveShell(state, req, res, pathname, search)
    } else {
      res.statusCode = 404
      res.end('Not found')
    }
  })
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

configureNodeRuntime()
const state = createState()
const refresh = startRefresh(state, log)

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((e) => {
    // One bad request is not a reason for every other lender to lose the site.
    console.error('Request failed:', req.method, req.url, e)
    if (!res.headersSent) {
      res.statusCode = 500
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    }
    res.end('Server error')
  })
})

async function handleRequest(req, res) {
  setSecurityHeaders(res)

  // One permanent redirect to the canonical origin (https://www.kivalens.org)
  // for plain-HTTP and bare-apex requests; see canonicalUrl.mjs.
  const location = canonicalRedirect(req)
  if (location) {
    res.statusCode = 301
    res.setHeader('Location', location)
    res.end()
    return
  }

  // App-only notice, deliberately outside the site's navigation and app shell.
  const litePrivacy = litePrivacyResponseForRequest(req.method, req.url)
  if (litePrivacy) return sendResponse(res, litePrivacy)

  // The pages worth finding, listed from the partners already in memory.
  if ((req.url || '').split('?')[0] === '/sitemap.xml') {
    const body = buildSitemap(state.partners ?? [])
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/xml; charset=utf-8')
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.setHeader('Content-Length', Buffer.byteLength(body))
    if (req.method === 'HEAD') res.end()
    else res.end(body)
    return
  }

  // Keep query strings, stale language catalogs and non-file paths on the normal path.
  if ((req.method === 'GET' || req.method === 'HEAD') && releaseAssets.has(req.url)) {
    return sendFile(req, res, path.join(DIST, req.url))
  }

  // The shared handlers speak Fetch (http.mjs); each answers only its own paths.
  const request = toRequest(req, res)
  const response =
    handleAiDiscovery(request) ??
    (await handleProxy(request)) ??
    (await handleRss(state, request)) ??
    (await handleChat(state, request)) ??
    (await handleApi(state, request, nodeGzip))
  if (response) return sendResponse(res, response)

  // A page that moved answers with one permanent redirect, after the data and
  // proxy endpoints have claimed their own paths and before the shell is served.
  const moved = legacyRedirect(req)
  if (moved) {
    res.statusCode = 301
    res.setHeader('Location', moved)
    res.end()
    return
  }

  serveStatic(state, req, res)
}

server.listen(PORT, () => log(`KivaLens server listening on :${PORT} (serving ${DIST})`))

process.on('SIGTERM', () => {
  refresh.stop()
  closeCache()
  server.close(() => process.exit(0))
})
