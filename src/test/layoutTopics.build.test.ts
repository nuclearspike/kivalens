import { expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { loadApp } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

const built = it.runIf(process.env.KL_TEST_BUILD === '1')

built('previews each topic and distinguishes new checks from existing checks before a lender selects it', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    await loadApp(page)
    await page.locator('.kl-layout-shell > .kl-customize').click()
    const editor = page.locator('.kl-layout-dialog[open]')
    const topics = editor.getByRole('group', { name: 'Select by topic' }).getByRole('button')
    const tip = editor.getByRole('tooltip')
    const saved = () => page.evaluate(() => localStorage.getItem('kl_criteria_layout_v1'))
    const before = await saved()
    const checked = () => editor.locator('li input:checked').count()
    const initial = await checked()
    expect(await topics.allTextContents()).toEqual([
      'Repayment & risk', 'Loan purpose', 'Religion', 'Social impact', 'Borrowers',
      'Location', 'Funding', 'Partner profile', 'Partner finances', 'Result options',
    ])
    for (const button of await topics.all()) {
      await button.hover()
      await tip.waitFor()
      expect(await button.getAttribute('title')).toBeNull()
      expect(await button.getAttribute('aria-describedby')).toBe(await tip.getAttribute('id'))
      expect(await tip.innerText()).toContain('Save layout')
      expect(await tip.locator('dd').first().innerText()).toMatch(/^[1-9]/)
    }
    const risk = topics.filter({ hasText: 'Repayment & risk' })
    await risk.hover()
    await tip.hover()
    expect(await tip.innerText()).toContain('Select all criteria in this group')
    expect(await tip.locator('dt').allTextContents()).toEqual(['Boxes to check', 'Already checked'])
    expect(await tip.locator('dd').allTextContents()).toEqual(['7', '1'])
    expect(await tip.innerText()).toMatch(/Borrower.*Repayment Interval[\s\S]*Partner.*Risk Rating[\s\S]*Already checked[\s\S]*Repaid In/)
    await page.keyboard.press('Escape')
    await tip.waitFor({ state: 'hidden' })
    expect(await editor.isVisible()).toBe(true)
    expect(await checked()).toBe(initial)

    await risk.focus()
    await tip.waitFor()
    await page.keyboard.press('Space')
    await tip.waitFor({ state: 'hidden' })
    expect(await checked()).toBe(initial + 7)
    await risk.hover()
    expect(await tip.innerText()).toContain('Clear all checkboxes in this group')
    expect(await tip.locator('dt').allTextContents()).toEqual(['Boxes to uncheck'])
    expect(await tip.locator('dd').allTextContents()).toEqual(['8'])
    await risk.click()
    expect(await checked()).toBe(initial - 1)
    await page.keyboard.press('Tab')
    await tip.waitFor()
    expect(await tip.innerText()).toContain('Your Portfolio')
    await editor.locator('h2').hover()
    await tip.waitFor({ state: 'hidden' })
    await editor.getByRole('button', { name: 'Cancel' }).click()
    expect(await saved()).toBe(before)
  } finally { await browser.close() }
})

built('keeps topic previews within the dialog at both edges, after wrapping and with larger text', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const [locale, width, height] of [
      ['en-US', 1600, 900], ['de-DE', 800, 600], ['fr-FR', 320, 740], ['ja-JP', 844, 390],
    ] as const) {
      const page = await browser.newPage({ locale, viewport: { width, height }, colorScheme: width < 900 ? 'dark' : 'light' })
      await loadApp(page)
      await page.locator('.kl-layout-shell > .kl-customize').click()
      if (width < 900) await page.addStyleTag({ content: '.kl-layout-dialog { font-size: 18px !important }' })
      await page.evaluate(() => document.fonts.ready)
      const dialog = page.locator('.kl-layout-dialog[open]')
      const buttons = dialog.locator('.kl-layout-topics button')
      const rows = await buttons.evaluateAll(measureControlSpacing)
      expect(rows).toHaveLength(10)
      // These grid cells stretch to fill a row. Desktop topics use a 38px minimum.
      expect(controlSpacingErrors(rows, { minTarget: 38, stretch: true })).toEqual([])
      const heights = rows.map(({ box }) => box.bottom - box.top)
      expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(1)
      const tip = dialog.getByRole('tooltip')
      for (const button of [buttons.first(), buttons.last()]) {
        await button.scrollIntoViewIfNeeded()
        const before = await buttons.evaluateAll(measureControlSpacing)
        await button.hover()
        await tip.waitFor()
        const bounds = await tip.evaluate(el => {
          const { left, top, right, bottom } = el.getBoundingClientRect()
          return { left, top, right, bottom, overflow: el.scrollWidth - el.clientWidth }
        })
        expect(bounds.left).toBeGreaterThanOrEqual(0)
        expect(bounds.top).toBeGreaterThanOrEqual(0)
        expect(bounds.right).toBeLessThanOrEqual(width)
        const actions = (await dialog.locator('.kl-layout-actions').boundingBox())!
        expect(bounds.bottom).toBeLessThanOrEqual(actions.y > 0 ? actions.y : height)
        expect(bounds.overflow).toBeLessThanOrEqual(1)
        const trigger = (await button.boundingBox())!
        expect(bounds.bottom <= trigger.y || bounds.top >= trigger.y + trigger.height).toBe(true)
        expect((await buttons.evaluateAll(measureControlSpacing)).map(r => r.box)).toEqual(before.map(r => r.box))
        if (width === 320) {
          await button.focus()
          await page.keyboard.press('PageDown')
          expect(await tip.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
          await page.keyboard.press('PageUp')
          expect(await tip.evaluate(el => el.scrollTop)).toBe(0)
        }
        await page.keyboard.press('Escape')
        await tip.waitFor({ state: 'hidden' })
      }
      if (width === 320) {
        // Keyboard scrolling can move a different topic under a stationary mouse.
        await buttons.first().focus()
        await dialog.locator('.kl-layout-workspace').evaluate(el => { el.scrollTop = 0 })
        await page.mouse.move(145, 145)
        const last = buttons.last()
        await last.focus()
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        expect(await tip.getAttribute('id')).toBe(await last.getAttribute('aria-describedby'))
        await last.press('Space')
        await tip.waitFor({ state: 'hidden' })
      }
      await page.close()
    }
  } finally { await browser.close() }
})
