import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { releaseShell, searchModules } from '../../server/releaseShell.mjs'

it('selects static Search imports once, even with cycles, and omits entry code and lazy charts', () => {
  expect(searchModules({
    'index.html': { file: 'main.js', imports: ['shared'] },
    shared: { file: 'shared.js' },
    'src/components/Search.tsx': { file: 'search.js', imports: ['shared', 'a'], dynamicImports: ['chart'] },
    a: { file: 'a.js', imports: ['b'] },
    b: { file: 'b.js', imports: ['a'] },
    chart: { file: 'chart.js' },
  })).toEqual(['/search.js', '/a.js', '/b.js'])
})

it('retries a failed template read, then shares a single read without leaking Search hints', async () => {
  let attempts = 0
  const read = releaseShell('/dist', async (path) => {
    if (path.endsWith('.json')) return '["/assets/Search-A1234567.js","https://example.org/script.js"]'
    if (++attempts === 1) throw new Error('unavailable')
    return '<head></head>'
  })
  await expect(read(true)).rejects.toThrow('unavailable')
  const [plain, search] = await Promise.all([read(false), read(true)])
  expect(attempts).toBe(2)
  expect(plain).toBe('<head></head>')
  expect(search).toBe('<head><link rel="modulepreload" crossorigin fetchpriority="low" href="/assets/Search-A1234567.js"></head>')
})

const boot = readFileSync('public/boot.js', 'utf8')
it.each([
  ['/search', '{}', true],
  ['/loans/12', '{}', true],
  ['/partners', '{}', false],
  ['/search', '{"loansFromKiva":true}', false],
  ['/search', 'invalid', false],
])('honors the catalog source at %s with options %s', (pathname, stored, preload) => {
  const appendChild = vi.fn()
  runInNewContext(boot, {
    window: { location: { pathname }, localStorage: { getItem: () => stored } },
    document: { createElement: () => ({}), head: { appendChild } },
  })
  expect(appendChild).toHaveBeenCalledTimes(preload ? 1 : 0)
  if (preload) expect(appendChild).toHaveBeenCalledWith({
    rel: 'preload', as: 'fetch', href: '/api/start', crossOrigin: 'anonymous',
  })
})
