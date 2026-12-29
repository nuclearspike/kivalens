import { expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { loadApp } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

it.runIf(process.env.KL_TEST_BUILD === '1')('previews Active only without changing the layout, then applies exactly those checks', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    await loadApp(page)
    await page.goto('http://localhost/search?sort=expiring&still_needed=25..&expiring_in_days=..3')
    await page.locator('.kl-layout-shell > .kl-customize').click()
    const editor = page.locator('.kl-layout-dialog[open]')
    const button = editor.getByRole('button', { name: 'Active only' })
    const tip = editor.getByRole('tooltip')
    const checks = () => editor.locator('li[data-field]').evaluateAll(fields => fields.map(field => ({
      key: field.getAttribute('data-field'), active: field.getAttribute('data-active') === 'true',
      checked: field.querySelector('input')!.checked,
    })))
    const saved = () => page.evaluate(() => localStorage.getItem('kl_criteria_layout_v1'))
    const original = await saved()
    await editor.locator('[data-field="sort"] input').uncheck()
    await editor.locator('[data-field="sector"] input').check()
    const before = await checks()
    const active = before.filter(f => f.active)
    expect(active).toHaveLength(3)
    await button.hover()
    await tip.waitFor()
    expect(await button.getAttribute('aria-describedby')).toBe(await tip.getAttribute('id'))
    expect(await tip.innerText()).toContain('Save layout')
    expect(await tip.locator('dd').allTextContents()).toEqual([
      String(active.filter(f => !f.checked).length),
      String(before.filter(f => !f.active && f.checked).length),
      String(active.length),
    ])
    await tip.hover()
    await page.keyboard.press('Escape')
    await tip.waitFor({ state: 'hidden' })
    expect(await editor.isVisible()).toBe(true)
    expect(await checks()).toEqual(before)
    expect(await saved()).toBe(original)

    await button.focus()
    await tip.waitFor()
    await button.press('Enter')
    await tip.waitFor({ state: 'hidden' })
    expect(await checks()).toEqual(before.map(f => ({ ...f, checked: f.active })))
    expect(await button.isDisabled()).toBe(true)
    expect(await saved()).toBe(original)
    await button.hover()
    await tip.waitFor()
    expect(await tip.innerText()).toContain('already')
    await editor.locator('h2').hover()
    await tip.waitFor({ state: 'hidden' })
    await editor.getByRole('button', { name: 'Cancel' }).click()
    expect(await saved()).toBe(original)

    await page.locator('[data-aikl="reset"]').click()
    await page.locator('.kl-layout-shell > .kl-customize').click()
    await button.hover()
    await tip.waitFor()
    expect(await tip.innerText()).toContain('unchecks every box')
    await button.click()
    expect((await checks()).some(f => f.checked)).toBe(false)
    await page.keyboard.press('Escape')
    await editor.waitFor({ state: 'hidden' })
  } finally { await browser.close() }
})

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps the preview inside the dialog without moving its controls', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const [locale, width, height] of [
      ['en-US', 1440, 900], ['fr-FR', 320, 740], ['de-DE', 800, 600], ['ja-JP', 844, 390],
    ] as const) {
      const page = await browser.newPage({ locale, viewport: { width, height }, colorScheme: width < 800 ? 'dark' : 'light' })
      await loadApp(page)
      await page.goto('http://localhost/search?sort=expiring&still_needed=25..&expiring_in_days=..3')
      await page.locator('.kl-layout-shell > .kl-customize').click()
      const dialog = page.locator('.kl-layout-dialog[open]')
      const actions = dialog.locator('.kl-layout-actions button')
      const tip = dialog.getByRole('tooltip')
      if (width <= 800) await page.addStyleTag({ content: '.kl-layout-dialog, .kl-layout-actions button { font-size: 18px !important }' })
      await page.evaluate(() => document.fonts.ready)
      const rows = await actions.evaluateAll(measureControlSpacing)
      expect(rows).toHaveLength(4)
      // The trigger's wrapper is the first grid item. Measure the other actions as its neighbors.
      rows[0].neighbors = rows.slice(1).map(row => row.box)
      expect(controlSpacingErrors(rows, { stretch: width <= 1250 })).toEqual([])
      await actions.first().hover()
      await tip.waitFor()
      const area = await tip.evaluate(el => {
        const box = el.getBoundingClientRect()
        return { x: box.left, y: box.top, right: box.right, bottom: box.bottom, overflow: el.scrollWidth - el.clientWidth }
      })
      expect(area.x).toBeGreaterThanOrEqual(0)
      expect(area.y).toBeGreaterThanOrEqual(0)
      expect(area.right).toBeLessThanOrEqual(width)
      expect(area.bottom).toBeLessThanOrEqual(height)
      expect(area.overflow).toBeLessThanOrEqual(1)
      for (const { box } of rows) {
        expect(area.bottom <= box.top || area.y >= box.bottom || area.right <= box.left).toBe(true)
      }
      expect((await actions.evaluateAll(measureControlSpacing)).map(row => row.box)).toEqual(rows.map(row => row.box))
      await actions.nth(1).hover()
      await tip.waitFor({ state: 'hidden' })
      await page.close()
    }
  } finally { await browser.close() }
})
