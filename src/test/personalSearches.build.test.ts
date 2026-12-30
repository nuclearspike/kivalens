import { expect, it } from 'vitest'
import { chromium, type Locator } from 'playwright-core'
import { loadApp, startNewVisitsOnNavigation } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

async function checkRows(card: Locator) {
  // The loan list paints before the saved counts arrive. Zero-match rows
  // then disappear. Measure the final controls and neighbors in the same order.
  await expect.poll(() => card.locator('.kl-home-row').evaluateAll(rows =>
    rows.length > 0 && rows.every(row =>
      row.querySelector('.kl-home-row-name')?.getAttribute('title') !== 'No matches'
      && /\d/.test(row.querySelector('.kl-home-row-count')?.textContent ?? ''),
    ),
  )).toBe(true)
  await card.evaluate(() => document.fonts.ready.then(() => undefined))
  const buttons = card.locator('.kl-home-row-action button:visible')
  expect(await buttons.count()).toBe(await card.locator('.kl-home-row').count())
  const rows = await buttons.evaluateAll(measureControlSpacing)
  const neighbors = await buttons.evaluateAll(buttons => buttons.map(button => {
    const row = button.closest('.kl-home-row')!
    return Array.from(row.querySelectorAll('.kl-home-row-name, .kl-home-row-count'), el => el.getBoundingClientRect().toJSON())
  }))
  rows.forEach((row, i) => { row.neighbors = neighbors[i] })
  expect(controlSpacingErrors(rows)).toEqual([])
  expect(new Set(rows.map(row => row.box.right)).size).toBe(1)
  expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

it.runIf(process.env.KL_TEST_BUILD === '1')('puts personal choices first and remembers frequency across visits, ahead of recency and presets', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
    const long = 'Landwirtschaft und Lebensmittelgeschäfte in ländlichen Gebieten'
    await page.addInitScript(long => {
      if (localStorage.getItem('kivalens-criteria')) return
      localStorage.setItem('kivalens-utils', JSON.stringify({ state: { showAllLoans: false }, version: 1 }))
      const search = (n: number) => ({ loan: { still_needed_min: n }, partner: {}, portfolio: {} })
      // Before open counts exist, two earlier searches used Coops' filter.
      // Each also set a different sector. Farms' filter appeared only once.
      localStorage.setItem('kl_criteria_history', JSON.stringify({
        version: 1,
        entries: [1, 3, 3].map((n, i) => ({
          id: 'past' + i, at: Date.now() - 86_400_000 - i * 1000,
          criteria: { ...search(n), loan: { still_needed_min: n, sector: ['Retail', 'Food', 'Agriculture'][i] } },
        })),
      }))
      localStorage.setItem('all_criteria', JSON.stringify({
        expiring_soon: search(8), popular: search(9), 'No matches': search(99999999),
        Farms: search(1), Markets: search(2), Coops: search(3), [long]: search(4),
        Schools: search(5), Shops: search(6), Housing: search(7),
      }))
    }, long)
    await startNewVisitsOnNavigation(page)
    await loadApp(page)
    const idle = page.locator('.kl-search-idle')
    const personal = idle.getByRole('region', { name: 'Your saved searches' })
    const names = () => personal.locator('.kl-home-row-name').evaluateAll(els => els.map(el => el.getAttribute('title')))
    await idle.locator('.kl-home-row-count').first().filter({ hasText: /\d/ }).waitFor()
    expect(await idle.locator('h3').first().textContent()).toBe('Your saved searches')
    await expect.poll(names).toEqual(['Coops', 'Farms', 'Markets', long, 'Schools', 'Shops'])
    expect(await personal.getByRole('link').textContent()).toBe('All saved searches (8)')
    await checkRows(personal)

    for (const name of ['Shops', 'Shops', 'Markets', 'Popular']) {
      await idle.getByRole('button', { name: 'Open ' + name, exact: true }).click()
      await idle.waitFor({ state: 'detached' })
      await page.locator('.loan_list_item').first().waitFor()
      await expect.poll(() => page.locator('.results-col').evaluate(el => el === document.activeElement)).toBe(true)
      expect(await page.getByRole('region', { name: 'Your saved searches' }).count()).toBe(1)
      await page.getByRole('button', { name: 'Reset', exact: true }).click()
      await personal.waitFor()
    }
    // Open a choice outside the first six from the full menu.
    await page.locator('[data-aikl="saved-searches"]').click()
    await page.locator('.kl-saved-switcher-menu').getByText('Housing', { exact: true }).click()
    await page.locator('.kl-home [aria-current="true"]').filter({ hasText: 'Housing' }).waitFor()
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await personal.waitFor()
    await page.reload()
    await expect.poll(names).toEqual(['Shops', 'Housing', 'Markets', 'Coops', 'Farms', long])
    expect(await idle.locator('.kl-home-row-name').first().textContent()).toContain('Shops')
    expect(await idle.locator('[data-stage="first_visit"] .kl-home-row-name').first().textContent()).toBe('Popular')
    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="de"]').click()
    await page.locator('html[lang="de"]').waitFor()
    await page.addStyleTag({ content: '.kl-search-idle * { font-size: 20px !important }' })
    for (const width of [800, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await checkRows(idle.locator('.kl-home-list[data-stage="saved"]'))
    }

    // Returning lenders who keep the automatic Show all default see the same
    // choices in the side panel without displacing the loans.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(() => localStorage.removeItem('kivalens-utils'))
    await page.reload()
    await page.locator('.loan_list_item').first().waitFor()
    const side = page.locator('.kl-home')
    const saved = side.locator('.kl-home-card').nth(1)
    expect(await saved.locator('[data-stage="saved"]').count()).toBe(1)
    await checkRows(saved)
    expect(await side.locator('.kl-home-row-name').first().getAttribute('title')).toBe('Shops')
  } finally {
    await browser.close()
  }
}, 30_000)
