import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { chromium } from 'playwright-core'
import { expect, it, vi } from 'vitest'
import { loadApp } from './loadSearchBuild'

// Exercise the production file server without its background downloads from Kiva.
vi.mock(import('../../server/klCore.mjs'), async original => ({
  ...await original(),
  startRefresh: () => ({ stop() {} }),
}))

// These are the catalog names a tab opened on f0bc07ed still requested after the next release.
const previous = [
  ['fr', 'BzEStj_u', 'Rechercher'],
  ['it', 'CQShyqOi', 'Cerca'],
  ['de', 'CBOQ9EJH', 'Suche'],
  ['es', 'Bfvy_Q41', 'Buscar'],
  ['nl', 'CmFl-edv', 'Zoeken'],
  ['pt-BR', 'B_mmAgVk', 'Buscar'],
  ['ja', 'BQzTCYda', '検索'],
  ['zh-Hans', 'B1ya5nQ8', '搜索'],
]

it.runIf(process.env.KL_TEST_BUILD === '1')('translates an open tab across releases without a reload', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  // Keep the real request handler. Bind this server only to a free local port.
  const listen = http.Server.prototype.listen
  const local = vi.spyOn(http.Server.prototype, 'listen').mockImplementationOnce(function (this: http.Server) {
    return listen.call(this, 0, '127.0.0.1')
  })
  let server: http.Server | undefined
  try {
    await import('../../server/prod.mjs')
    server = local.mock.instances[0] as http.Server
    if (!server.listening) await new Promise(resolve => server!.once('listening', resolve))
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1680, height: 900 } })
    await loadApp(page)
    const search = page.locator('[data-aikl="nav-search"]')
    expect(await search.innerText()).toBe('Search')
    const before = await page.evaluate(() => performance.timeOrigin)
    for (const [locale, hash, label] of previous) {
      const stale = origin + '/assets/' + locale + '-' + hash + '.js'
      // Only substitute the URL. The built app must use the production server's real response.
      await page.route('**/assets/' + locale + '-*.js', async route => {
        await route.fulfill({ response: await route.fetch({ url: stale }) })
      }, { times: 1 })
      await page.locator('.kl-language-menu button').click()
      await page.locator('[role=menuitemradio][lang="' + locale + '"]').click()
      await page.waitForFunction(lang => document.documentElement.lang === lang, locale)
      // The broken page changed both the code and <html lang> but still said "Search".
      expect(await search.innerText(), locale).toBe(label)
      expect(await page.evaluate(() => localStorage.getItem('KivaLensLocale'))).toBe(locale)
      const redirect = await fetch(stale, { method: 'HEAD', redirect: 'manual' })
      expect(redirect.status).toBe(302)
      expect(redirect.headers.get('cache-control')).toBe('no-store')
      const target = redirect.headers.get('location')!
      expect(target).toMatch(new RegExp('^/assets/' + locale + '-[\\w-]{8}\\.js$'))
      const current = await fetch(origin + target, { method: 'HEAD', redirect: 'manual' })
      expect(current.status).toBe(200)
      expect(current.headers.get('cache-control')).toContain('immutable')
    }
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(before)
    await page.reload()
    await search.waitFor()
    expect(await search.innerText()).toBe('搜索')
    for (const name of ['fr-invalid.js', 'xx-BzEStj_u.js', 'index-BzEStj_u.js', 'fr-BzEStj_u.css']) {
      const response = await fetch(origin + '/assets/' + name, { redirect: 'manual' })
      expect(response.status, name).toBe(404)
    }
  } finally {
    local.mockRestore()
    await browser.close()
    if (server) await new Promise(resolve => server!.close(resolve))
  }
})
