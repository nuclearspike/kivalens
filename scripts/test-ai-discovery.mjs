import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { handleAiDiscovery, discoveryDocuments } from '../server/aiDiscovery.mjs'
import { applyPageMeta, pageMeta } from '../server/pageMeta.mjs'
import { renderShell } from '../server/shell.mjs'

const site = 'https://www.kivalens.org'
const mixedCasePages = [
  ['/About/Advanced', '/about/advanced.md', false],
  ['/Basket', null, false],
  ['/About/', '/about.md', true],
]
function assertPageDiscovery(html, markdown, schema) {
  if (markdown) assert.ok(html.includes(`rel="alternate" href="${site}${markdown}"`))
  else assert.ok(!html.includes('type="text/markdown"'))
  assert.equal(html.includes('id="kivalens-discovery"'), schema)
}
for (const [pathname, markdown, schema] of mixedCasePages) {
  const { body } = renderShell('<html><head><title>Test</title></head></html>', { pathname, search: '', lookup: {} })
  assertPageDiscovery(body, markdown, schema)
}
for (const [path, content] of discoveryDocuments) {
  const get = handleAiDiscovery(new Request(site + path))
  assert.equal(get.status, 200)
  assert.match(get.headers.get('content-type'), /^text\/markdown/)
  assert.equal(await get.text(), content)
  const head = handleAiDiscovery(new Request(site + path, { method: 'HEAD' }))
  assert.equal(await head.text(), '')
  assert.equal(head.headers.get('content-type'), get.headers.get('content-type'))
}
for (const path of ['/missing.md', '/basket.md', '/loans/123.md', '/mcp', '/mcp/resources', '/.well-known/mcp.json']) {
  assert.equal(handleAiDiscovery(new Request(site + path)).status, 404)
}
assert.equal(handleAiDiscovery(new Request(site + '/llms.txt', { method: 'POST' })).status, 405)
assert.equal(handleAiDiscovery(new Request(site + '/llm.txt')).headers.get('location'), '/llms.txt')
assert.equal(handleAiDiscovery(new Request(site + '/basket')), null)
const index = await handleAiDiscovery(new Request(site + '/llms.txt')).text()
for (const path of discoveryDocuments.keys()) assert.ok(index.includes(site + path))
assert.ok(!index.includes('/en/lite-privacy'))
assert.ok(!index.includes('localhost'))
const meta = pageMeta({ pathname: '/about' })
const html = applyPageMeta('<html><head><title>Original</title></head></html>', meta)
assert.match(html, /rel="alternate"[^>]+about.md/)
assert.match(html, /rel="describedby"[^>]+llms.txt/)
assert.match(html, /"@type":"WebApplication"/)
assert.equal((applyPageMeta(html, meta).match(/rel="alternate"/g) || []).length, 1)
assert.equal((applyPageMeta(html, meta).match(/application\/ld\+json/g) || []).length, 1)
assert.ok(applyPageMeta(html + '<script type="application/ld+json">{"name":"unrelated"}</script>', meta).includes('{"name":"unrelated"}'))
const privateHtml = applyPageMeta('<title>x</title>', pageMeta({ pathname: '/basket' }))
assert.ok(!privateHtml.includes('rel="alternate"'))
assert.ok(!privateHtml.includes('application/ld+json'))
// The failing-first regression is also run against the actual built Node server.
const runtime = process.env.DISCOVERY_RUNTIME
if (runtime) {
  const port = 23000 + Math.floor(Math.random() * 10000)
  const child = spawn(process.execPath, ['--import', new URL('./offline-discovery.mjs', import.meta.url).pathname, runtime + '/server/prod.mjs'], {
    env: { PATH: process.env.PATH, PORT: String(port), NODE_ENV: 'test' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', data => { output += data })
  child.stderr.on('data', data => { output += data })
  try {
    for (let tries = 0; !output.includes('server listening'); tries++) {
      if (child.exitCode !== null || tries >= 200) throw new Error('Server startup failed: ' + output.slice(-2000))
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const base = 'http://127.0.0.1:' + port
    for (const path of ['/llms.txt', '/llms-full.txt', ...discoveryDocuments.keys()]) {
      const response = await fetch(base + path)
      assert.equal(response.status, 200, path)
      assert.match(response.headers.get('content-type'), /text\/(plain|markdown)/, path)
      assert.match(await response.text(), /^# /, path)
      const head = await fetch(base + path, { method: 'HEAD' })
      assert.equal(head.status, 200, path)
      assert.equal(await head.text(), '', path)
    }
    for (const path of ['/missing.md', '/mcp', '/.well-known/mcp.json']) {
      const response = await fetch(base + path, { headers: { Accept: 'text/html' } })
      assert.equal(response.status, 404, path + ' must never return an HTML app shell')
    }
    for (const [pathname, markdown, schema] of mixedCasePages) {
      const response = await fetch(base + pathname, { redirect: 'manual' })
      assert.equal(response.status, 200, pathname)
      assertPageDiscovery(await response.text(), markdown, schema)
    }
    const page = await (await fetch(base + '/about')).text()
    assert.match(page, /rel="alternate"[^>]+about.md/)
    assert.match(page, /"@type":"WebApplication"/)
    const post = await fetch(base + '/llms.txt', { method: 'POST', body: 'unused' })
    assert.equal(post.status, 405)
    console.log('Built Node HTTP: discovery GET/HEAD, page links, schema, method rejection and missing routes passed.')
  } finally {
    child.kill('SIGTERM')
    if (child.exitCode === null) await once(child, 'exit')
  }
}
console.log('Public discovery checks passed.')
