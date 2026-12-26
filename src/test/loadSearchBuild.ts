// The release gate runs this against its own dist. All browser requests stay local.
import type { Page } from 'playwright-core'
import { compressLoan, processListed } from '../../server/klCore.mjs'
import { recorded, type Recorded } from './upstream'
import type { Partner } from '../types'

// Advance the visit on each full navigation, after pagehide has finished
// recording the old visit. Keep the browser's real preferences intact.
export async function startNewVisitsOnNavigation(page: Page) {
  await page.addInitScript(() => {
    const raw = localStorage.getItem('kl_visits')
    if (!raw) return
    const visit = JSON.parse(raw)
    const gap = 2 * 60 * 60_000
    const then = Date.now() - gap
    localStorage.setItem('kl_visits', JSON.stringify({
      ...visit, start: then, seen: then, previousEnd: visit.previousEnd == null ? null : then - gap,
    }))
  })
}

export async function loadApp(page: Page, { loanDetails = false, keywordsReady, partners = [], extraLoans = [] }: {
  loanDetails?: boolean
  keywordsReady?: Promise<void>
  partners?: Partner[]
  extraLoans?: Recorded['loans']
} = {}) {
  const batch = processListed(
    [...recorded('kiva-search-page.json').loans!, ...extraLoans],
    [...recorded('kiva-loan-details.json').loans!, ...extraLoans],
  )
  const loans = batch.kept.map(({ loan }) => compressLoan(loan))
  const keywords = batch.kept.map(entry => entry.keywords)
  page.setDefaultTimeout(4000)
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url())
    if (origin !== 'http://localhost') return route.abort()
    if (pathname === '/search' || pathname === '/options') return route.fulfill({ path: 'dist/index.html' })
    if (pathname.startsWith('/assets/')) return route.fulfill({ path: 'dist' + pathname })
    if (pathname === '/api/start') return route.fulfill({ json: {
      batch: 1, pages: 1, loanLengths: [JSON.stringify(loans).length], descrLengths: keywordsReady ? [JSON.stringify(keywords).length] : [], builtAt: Date.now(),
    } })
    if (pathname === '/api/loans/1/1') return route.fulfill({ json: loans })
    if (keywordsReady && pathname === '/api/loans/1/keywords/1') {
      return keywordsReady.then(() => route.fulfill({ json: keywords }))
    }
    // The detail query includes the repayment months which the list omits.
    if (loanDetails && pathname === '/graphql') {
      const details = batch.kept.map(({ loan }) => ({
        id: loan.id, status: loan.status, loan_amount: loan.loan_amount,
        funded_amount: loan.funded_amount, basket_amount: loan.basket_amount,
        planned_expiration_date: loan.planned_expiration_date,
        description: loan.description, kl_repayments: loan.kl_repayments,
      }))
      return route.fulfill({ json: { data: { loans: details } } })
    }
    if (pathname === '/api/partners') return route.fulfill({ json: partners })
    if (pathname === '/api/since/1') return route.fulfill({ json: [] })
    if (pathname === '/api/options') return route.fulfill({ json: {} })
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://localhost/search')
  await page.locator('.kl-layout-options input:checked').waitFor()
  await page.waitForFunction(() => localStorage.getItem('kl_saved_matches_v1') !== null)
}
