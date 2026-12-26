// The release gate runs this against its own dist. All browser requests stay local.
import type { Page } from 'playwright-core'
import { compressLoan, processListed } from '../../server/klCore.mjs'
import { recorded } from './upstream'

export async function loadApp(page: Page) {
  const batch = processListed(recorded('kiva-search-page.json').loans!, recorded('kiva-loan-details.json').loans!)
  const loans = batch.kept.map(({ loan }) => compressLoan(loan))
  page.setDefaultTimeout(4000)
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url())
    if (origin !== 'http://localhost') return route.abort()
    if (pathname === '/search' || pathname === '/options') return route.fulfill({ path: 'dist/index.html' })
    if (pathname.startsWith('/assets/')) return route.fulfill({ path: 'dist' + pathname })
    if (pathname === '/api/start') return route.fulfill({ json: {
      batch: 1, pages: 1, loanLengths: [JSON.stringify(loans).length], descrLengths: [], builtAt: Date.now(),
    } })
    if (pathname === '/api/loans/1/1') return route.fulfill({ json: loans })
    if (pathname === '/api/partners' || pathname === '/api/since/1') return route.fulfill({ json: [] })
    if (pathname === '/api/options') return route.fulfill({ json: {} })
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://localhost/search')
  await page.locator('.kl-layout-options input:checked').waitFor()
  await page.waitForFunction(() => localStorage.getItem('kl_saved_matches_v1') !== null)
}
