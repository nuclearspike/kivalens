import { expect, it } from 'vitest'
import { chromium, type Page } from 'playwright-core'
import { freshCriteria } from '../lib/freshCriteria'
import { loadApp } from './loadSearchBuild'
import { recorded } from './upstream'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

const names = ['North Market Group', 'Sunrise Group', 'Anna', 'Jo', 'Hilltop Group']

async function openBasket(page: Page) {
  await loadApp(page)
  await page.route('http://localhost/basket', route => route.fulfill({ path: 'dist/index.html' }))
  // Give each basket entry a distinct id outside the current catalog. Let the
  // basket confirm each removal from the recorded funded loan on its own.
  const [funded] = recorded('kiva-loan-details-closed.json').loans!
  expect(funded.status).toBe('funded')
  const loans = names.map((name, i) => ({ id: funded.id + i + 1, name }))
  for (const loan of loans) {
    await page.route('https://api.kivaws.org/v1/loans/' + loan.id + '.json?*', route =>
      route.fulfill({ json: { loans: [{ ...funded, ...loan }] } }))
  }
  const basket = loans.map(loan => ({ loan_id: loan.id, amount: 25 }))
  const sources = [{ criteria: freshCriteria(), loans }]
  await page.evaluate(state => localStorage.setItem('kivalens-basket', JSON.stringify({ state, version: 0 })), { basket, sources })
  await page.goto('http://localhost/basket')
  await page.locator('.kl-replacements').waitFor()
  await page.evaluate(() => document.fonts.ready)
}

it.runIf(process.env.KL_TEST_BUILD === '1')('aligns replacement links beside Dismiss when several basket loans are funded', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const width of [1680, 320, 768]) {
      const compact = width !== 1680
      const page = await browser.newPage({
        locale: compact ? 'nl-NL' : 'en-US', viewport: { width, height: 900 },
      })
      await openBasket(page)
      if (compact) await page.addStyleTag({ content: '.kl-replacements, .btn-group.top-only { font-size: 20px }' })
      const list = page.locator('.kl-replacements')
      const rows = list.locator(':scope > div')
      const links = list.getByRole('button', { name: compact ? 'Een vervanging zoeken' : 'Find a replacement' })
      const dismiss = list.getByRole('button', { name: compact ? 'Sluiten' : 'Dismiss' })
      expect(await rows.locator('strong').allTextContents()).toEqual(names)
      expect(await links.count()).toBe(names.length)
      expect(await dismiss.count()).toBe(names.length)
      // Each line of the label must end at the same edge, regardless of the name.
      const actions = await links.evaluateAll(measureControlSpacing)
      const closes = await dismiss.evaluateAll(measureControlSpacing)
      const icons = await dismiss.evaluateAll(buttons => buttons.map(button => {
        const style = getComputedStyle(button)
        return { size: parseFloat(style.backgroundSize), position: style.backgroundPosition }
      }))
      const edge = await rows.first().evaluate(row => row.getBoundingClientRect().right)
      for (const [i, action] of actions.entries()) {
        const close = closes[i]
        expect(close.box.right).toBeCloseTo(edge)
        if (width === 768) {
          // The tablet's quarter-width column puts Dismiss next to the name.
          expect(action.box.top - close.box.bottom).toBeGreaterThanOrEqual(6)
          expect(action.box.right).toBeCloseTo(edge)
        } else {
          expect(action.box.right).toBeCloseTo(close.box.left - 6)
          expect(action.box.top).toBe(close.box.top)
          expect(action.box.bottom).toBe(close.box.bottom)
        }
        for (const line of action.content) expect(line.right).toBeCloseTo(action.box.right - 4, 0)
        // Include the background icon in the inset check.
        const { size, position } = icons[i]
        expect(position).toBe('50% 50%')
        const left = (close.box.left + close.box.right - size) / 2
        const top = (close.box.top + close.box.bottom - size) / 2
        close.content.push({ left, top, right: left + size, bottom: top + size })
      }
      expect(controlSpacingErrors([...actions, ...closes])).toEqual([])
      expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)

      // The basket buttons in the adjacent column must not paint over the first offer.
      const toolbar = page.locator('.btn-group.top-only button')
      const buttons = await toolbar.evaluateAll(measureControlSpacing)
      expect(buttons).toHaveLength(2)
      expect(buttons[0].box.bottom - buttons[0].box.top).toBe(buttons[1].box.bottom - buttons[1].box.top)
      expect(controlSpacingErrors(buttons, { stretch: true })).toEqual([])

      const dialog = page.getByRole('dialog')
      for (const [i, name] of names.entries()) {
        const link = links.nth(i)
        await link.click()
        await dialog.waitFor()
        expect(await dialog.locator('.modal-title').innerText()).toContain(name)
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'hidden' })
        expect(await link.evaluate(el => el === document.activeElement)).toBe(true)
      }
      await dismiss.nth(2).click()
      expect(await rows.locator('strong').allTextContents()).toEqual(names.filter(name => name !== names[2]))
      await page.close()
    }
  } finally { await browser.close() }
})
