import { expect, it } from 'vitest'
import { chromium, type Page } from 'playwright-core'
import { recorded } from './upstream'
import { loadApp } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

const field = (page: Page, key: string) => page.locator('[data-aikl="crit-' + key + '"]')

async function checkLocationRows(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const region = field(page, 'region')
  const country = field(page, 'country_code')
  expect(await region.evaluate(el => el.nextElementSibling?.getAttribute('data-aikl'))).toBe('crit-country_code')
  for (const row of [region, country]) {
    const toggle = row.locator('.kl-aan-toggle')
    const measures = await toggle.evaluateAll(measureControlSpacing)
    expect(measures).toHaveLength(1)
    const [metric] = measures
    // The caret is a CSS triangle, so a DOM text range excludes it.
    const caretWidth = await toggle.evaluate(button => {
      const caret = getComputedStyle(button, '::after')
      return parseFloat(caret.marginLeft) + parseFloat(caret.borderLeftWidth) + parseFloat(caret.borderRightWidth)
    })
    expect(caretWidth).toBeGreaterThan(0)
    metric.content[0].right += caretWidth
    const { label, select, insets, overflow } = await row.evaluate(el => {
      const label = document.createRange()
      label.selectNodeContents(el.querySelector('label')!)
      const select = el.querySelector('.Select__control')!
      const style = getComputedStyle(el.querySelector('.Select__value-container')!)
      return { label: label.getBoundingClientRect().toJSON(), select: select.getBoundingClientRect().toJSON(),
        insets: [style.paddingLeft, style.paddingRight].map(parseFloat), overflow: el.scrollWidth - el.clientWidth }
    })
    // Search's compact field tokens are a 34px control, 3px stacked label gap and 4px pair gap.
    metric.neighbors = [label, select]
    expect(controlSpacingErrors(measures, { minGap: 3, minTarget: 34 })).toEqual([])
    expect(Math.max(select.left - metric.box.right, select.top - metric.box.bottom)).toBeGreaterThanOrEqual(4)
    if (select.top < metric.box.bottom) {
      expect(select.top).toBeCloseTo(metric.box.top, 0)
      expect(select.bottom).toBeCloseTo(metric.box.bottom, 0)
    }
    expect(select.height).toBeGreaterThanOrEqual(34)
    expect(Math.min(...insets)).toBeGreaterThanOrEqual(4)
    expect(Math.max(...insets)).toBeLessThanOrEqual(16)
    expect(overflow).toBeLessThanOrEqual(1)
  }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('finds a Direct loan by Region, narrows by Countries and returns to Simple', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    const extraLoans = recorded('kiva-loan-3294023.json').loans!
    await loadApp(page, { extraLoans })
    const region = field(page, 'region')
    const country = field(page, 'country_code')
    const results = page.locator('.results-col .loan_list_item')
    const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click()
    const option = (text: string) => page.locator('.Select__option').filter({ hasText: text })
    expect(await page.getByRole('radio', { name: 'Simple' }).isChecked()).toBe(true)
    expect(await country.count()).toBe(0)
    await region.getByRole('combobox').click()
    expect(await option('North America').locator('.kl-opt-count').innerText()).toBe('1')
    expect(await option('Asia').locator('.kl-opt-count').innerText()).toBe('3')
    await option('North America').click()
    await results.first().waitFor()
    expect(await results.count()).toBe(1)
    expect(await results.getAttribute('aria-label')).toContain('Puerto Rico')
    expect(await results.getAttribute('href')).toContain('/loans/' + extraLoans[0].id)
    await tab('Partner')
    expect(await region.count()).toBe(0)
    const mode = field(page, 'direct')
    expect(await mode.locator('.Select__single-value').innerText()).toBe('Both')
    await mode.getByRole('combobox').click()
    expect(await option('Direct Only').locator('.kl-opt-count').innerText()).toBe('1')
    expect(await option('MFI Only').locator('.kl-opt-count').innerText()).toBe('0')
    await option('Direct Only').click()
    await tab('Borrower')
    expect(await region.locator('.Select__multi-value').innerText()).toBe('North America')
    await page.locator('.kl-layout-more').click()
    await country.getByRole('combobox').click()
    await option('Puerto Rico').click()
    await page.locator('.kl-layout-more').click()
    await page.getByRole('button', { name: 'Remove Country: Puerto Rico' }).waitFor()
    expect(await country.isVisible()).toBe(true)
    await checkLocationRows(page)
    expect(await results.count()).toBe(1)
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await page.locator('.kl-search-idle').waitFor()
    expect(await country.count()).toBe(0)
    await page.getByRole('radio', { name: 'All criteria' }).check()
    await checkLocationRows(page)
    await page.locator('.kl-filter-size select').selectOption('extra-large')
    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="de"]').click()
    await page.locator('html[lang="de"]').waitFor()
    await page.setViewportSize({ width: 320, height: 760 })
    await checkLocationRows(page)
  } finally {
    await browser.close()
  }
}, 30000)
