import { expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { loadApp } from './loadSearchBuild'

it.runIf(process.env.KL_TEST_BUILD === '1')('resizes only search filters and their menus, including after a reload', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    await loadApp(page)
    const size = page.getByRole('combobox', { name: 'Filter text size' })
    const country = page.locator('[data-aikl="crit-country_code"]')
    const font = (selector: string) => page.locator(selector).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))
    const label = '[data-aikl="crit-country_code"] label'
    const unaffected = () => Promise.all(['.kl-layout-options strong', '.results-col button', '.kl-home-card h3', '.kl-search-switcher button'].map(font))

    async function checkFit() {
      await page.evaluate(() => document.fonts.ready)
      const metrics = await page.locator('.kl-filter-size select').evaluate(el => {
        const text = el.parentElement!.querySelector('span')!.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        const canvas = document.createElement('canvas').getContext('2d')!
        canvas.font = style.font
        const longest = Math.max(...Array.from(el.querySelectorAll('option'), opt => canvas.measureText(opt.text).width))
        const available = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        return {
          height: box.height, spare: available - longest,
          gap: Math.max(box.left - text.right, box.top - text.bottom),
          padding: [style.paddingLeft, style.paddingTop, style.paddingBottom].map(parseFloat),
          overflow: Math.max(...Array.from(document.querySelectorAll('.kl-layout-choices, .kl-filter-size, .kl-criterion-rows, .kl-field, .kl-field-label, .kl-field-pair'),
            node => node.scrollWidth - node.clientWidth)),
        }
      })
      expect(metrics.height).toBeGreaterThanOrEqual(44)
      expect(Math.min(...metrics.padding)).toBeGreaterThanOrEqual(4)
      expect(metrics.gap).toBeGreaterThanOrEqual(6)
      expect(metrics.spare).toBeGreaterThanOrEqual(-1)
      expect(metrics.overflow).toBeLessThanOrEqual(1)
    }

    expect(await size.inputValue()).toBe('auto')
    const original = await unaffected()
    await checkFit()
    const browserSettings = await page.context().newCDPSession(page)
    await browserSettings.send('Page.setFontSizes', { fontSizes: { standard: 24 } })
    expect(await font(label)).toBe(19.5)
    // Desktop Chrome can report 1 even when OS scaling is emulated. Supply the
    // system factor separately and check that the two preferences do not multiply.
    const scale = await page.addStyleTag({ content: 'body { --kl-filter-scale: 2 !important }' })
    expect(await font(label)).toBe(26)
    expect(await unaffected()).toEqual(original)
    await size.selectOption('standard')
    expect(await font(label)).toBe(13)
    await scale.evaluate(el => el.remove())
    await browserSettings.send('Page.setFontSizes', { fontSizes: { standard: 16 } })
    await size.selectOption('large')
    expect(await font(label)).toBe(16)
    await size.selectOption('extra-large')
    expect(await font(label)).toBe(20)
    expect(await font('.kl-field-note')).toBe(20)
    expect(await font('.kl-aan-toggle')).toBe(20)
    expect(await font('.Select__single-value')).toBe(20)
    expect(await unaffected()).toEqual(original)
    await checkFit()
    await country.getByRole('combobox').click()
    expect(await font('.Select__option')).toBe(20)
    await page.keyboard.press('Escape')
    await page.locator('[data-aikl="crit-repaid_in"] button').first().click()
    expect(await font('.kl-filter-range .form-control')).toBe(20)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.reload()
    expect(await size.inputValue()).toBe('extra-large')
    expect(await font(label)).toBe(20)
    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="de"]').click()
    await page.locator('html[lang="de"]').waitFor()
    await page.setViewportSize({ width: 320, height: 760 })
    await page.addStyleTag({ content: '.kl-filter-size, .kl-filter-size select { font-size: 20px }' })
    await checkFit()
    await page.locator('.kl-layout-options input[value="all"]').check()
    await checkFit()
    await page.locator('.kl-filter-size select').selectOption('auto')
    expect(await font(label)).toBe(13)
  } finally {
    await browser.close()
  }
}, 30000)
