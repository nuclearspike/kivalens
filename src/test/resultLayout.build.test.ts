import { expect, it } from 'vitest'
import { chromium, type Page } from 'playwright-core'
import { loadApp, startNewVisitsOnNavigation } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

async function checkDesignerActions(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const rows = await page.locator('.kl-card-designer footer button').evaluateAll(measureControlSpacing)
  expect(rows).toHaveLength(3)
  expect(controlSpacingErrors(rows, { stretch: true })).toEqual([])
}

async function checkToolbar(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const buttons = page.locator('.kl-result-modes button')
  // The joined pair has a shared edge. Measure the gap between the three groups,
  // then check the split button's two separate targets and the divider insets.
  const groups = page.locator('.kl-result-modes > button, .kl-result-split')
  const rows = await groups.evaluateAll(measureControlSpacing)
  expect(controlSpacingErrors(rows, { stretch: true })).toEqual([])
  expect(rows).toHaveLength(3)
  const [main, arrow] = await page.locator('.kl-result-split button').evaluateAll(measureControlSpacing)
  expect(main.box.right).toBeCloseTo(arrow.box.left)
  expect(main.box.right - Math.max(...main.content.map(box => box.right))).toBeGreaterThanOrEqual(4)
  expect(Math.min(...arrow.content.map(box => box.left)) - arrow.box.left).toBeGreaterThanOrEqual(4)
  const metrics = await buttons.evaluateAll(buttons => buttons.map(button => {
    const box = button.getBoundingClientRect()
    const css = getComputedStyle(button)
    const row = button.closest('.kl-result-modes')!
    return {
      height: box.height, top: box.top, width: box.width,
      padding: [css.paddingLeft, css.paddingRight, css.paddingTop, css.paddingBottom].map(parseFloat),
      overflow: Math.max(button.scrollWidth - button.clientWidth, row.scrollWidth - row.clientWidth),
      gap: row.nextElementSibling!.getBoundingClientRect().top - box.bottom,
    }
  }))
  expect(metrics).toHaveLength(4)
  const wrapped = metrics[2].top > metrics[0].top
  if (wrapped) expect(metrics[2].top - metrics[0].top - metrics[0].height).toBeGreaterThanOrEqual(6)
  for (const [index, m] of metrics.entries()) {
    expect(m.height).toBeGreaterThanOrEqual(44)
    expect(m.width).toBeGreaterThanOrEqual(44)
    expect(m.height).toBe(metrics[0].height)
    expect(m.top).toBe(metrics[index < 2 ? 0 : 2].top)
    expect(m.overflow).toBeLessThanOrEqual(1)
    expect(Math.min(...m.padding)).toBeGreaterThanOrEqual(4)
    expect(m.gap).toBeGreaterThanOrEqual(6)
  }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('switches result cards, edits a template and keeps the search through loan open and close', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    await loadApp(page, { loanDetails: true })
    await page.locator('.kl-search-start button').click()
    const modes = page.getByRole('group', { name: 'Result layout' })
    const button = (name: string) => modes.getByRole('button', { name, exact: true })
    const loans = page.locator('.loan_list_item')
    await loans.first().waitFor()
    // The initial criteria reach the address after the cards. Compare settled links.
    await page.waitForURL(url => url.search.length > 0)
    const url = page.url()
    const links = () => loans.evaluateAll(items => items.map(el => el.getAttribute('href')))
    const initial = await links()
    expect(initial.length).toBeGreaterThanOrEqual(3)
    expect(await button('Basic').getAttribute('aria-pressed')).toBe('true')
    expect(await loans.first().locator('[data-basic="true"]').count()).toBe(1)
    expect(await page.evaluate(() => localStorage.getItem('kl_result_layout_v1'))).toBeNull()
    await checkToolbar(page)
    await page.reload()
    await loans.first().locator('[data-basic="true"]').waitFor()
    expect(await page.evaluate(() => localStorage.getItem('kl_result_layout_v1'))).toBeNull()
    await button('Basic').click()
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kl_result_layout_v1')!))).toEqual({ mode: 'basic' })
    await button('Detailed').click()
    await loans.first().locator('.loan-name').waitFor()
    await page.reload()
    await loans.first().locator('.loan-name').waitFor()
    expect(await button('Detailed').getAttribute('aria-pressed')).toBe('true')
    await button('Basic').click()
    const [first, second, third] = await loans.evaluateAll(items => items.map(el => el.getBoundingClientRect().toJSON()))
    expect(first.height).toBeCloseTo(first.width, 0)
    expect(first.top).toBe(second.top)
    expect(second.left - first.right).toBeGreaterThanOrEqual(6)
    expect(third.top - first.bottom).toBeGreaterThanOrEqual(6)
    const flag = loans.first().locator('.kl-result-flag')
    expect(await flag.getAttribute('alt')).toBeTruthy()
    await flag.evaluate(el => (el as HTMLImageElement).decode())
    expect(await loans.first().locator('.KivaImage img').getAttribute('src')).toContain('/w480/')
    expect(await links()).toEqual(initial)
    await loans.first().click()
    await page.locator('.kl-loan-drawer').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.kl-loan-drawer').waitFor({ state: 'detached' })
    expect(page.url()).toBe(url)
    expect(await button('Basic').getAttribute('aria-pressed')).toBe('true')

    const dialog = page.locator('.kl-card-designer')
    await button('Custom').click()
    await dialog.waitFor()
    await checkDesignerActions(page)
    const handle = (key: string) => dialog.locator('[data-field="' + key + '"] .kl-layout-grip')
    const preview = dialog.locator('.kl-card-preview').first()
    const order = () => preview.locator('[data-detail]').evaluateAll(els => els.map(el => el.getAttribute('data-detail')))
    const start = (await handle('name').boundingBox())!
    const dest = (await handle('sector').boundingBox())!
    await page.mouse.move(start.x + 12, start.y + 12)
    await page.mouse.down()
    await page.mouse.move(dest.x + 12, dest.y + dest.height - 6, { steps: 6 })
    await page.mouse.up()
    expect((await order()).slice(0, 3)).toEqual(['country', 'sector', 'name'])
    await handle('name').press('Home')
    await handle('country').press('Home')
    expect((await order())[0]).toBe('country')
    await dialog.locator('[data-field="sector"] input').uncheck()
    expect(await order()).not.toContain('sector')
    await dialog.getByRole('combobox', { name: 'Photo' }).selectOption('top')
    const height = dialog.getByRole('slider', { name: 'Card height' })
    await height.press('End')
    // A storage failure keeps the draft open and the original layout active.
    await page.evaluate(() => {
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'kl_result_layout_v1') {
          Storage.prototype.setItem = original
          throw new Error('Storage full')
        }
        original.call(this, key, value)
      }
    })
    const save = dialog.getByRole('button', { name: 'Save layout' })
    await save.click()
    await dialog.getByRole('alert').waitFor()
    expect((await order())[0]).toBe('country')
    expect(await height.inputValue()).toBe('480')
    expect(await button('Basic').getAttribute('aria-pressed')).toBe('true')
    await save.click()
    await dialog.waitFor({ state: 'detached' })
    expect(await links()).toEqual(initial)
    expect(await loans.first().locator('[data-detail]').first().getAttribute('data-detail')).toBe('country')
    expect(await loans.first().locator('[data-detail="sector"]').count()).toBe(0)
    expect((await loans.first().boundingBox())!.height).toBe(480)
    await startNewVisitsOnNavigation(page)
    await page.reload()
    await loans.first().waitFor()
    expect(await button('Custom').getAttribute('aria-pressed')).toBe('true')
    expect((await loans.first().boundingBox())!.height).toBe(480)
    await button('Custom').click()
    await dialog.getByRole('button', { name: 'Restore defaults' }).click()
    await page.keyboard.press('Escape')
    expect((await loans.first().boundingBox())!.height).toBe(480)
    await button('Detailed').click()
    expect((await loans.first().boundingBox())!.height).toBe(82)
    await button('Custom').click()
    expect((await loans.first().boundingBox())!.height).toBe(480)
    expect(page.url()).toBe(url)
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('edits a card by touch and keeps Compare separate from the loan link', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', colorScheme: 'dark', viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })
    await page.addInitScript(() => localStorage.setItem('kivalens-utils', JSON.stringify({
      version: 1, state: { compareLoans: true, showAllLoans: true },
    })))
    await loadApp(page, { loanDetails: true })
    const modes = page.locator('.kl-result-modes button[aria-pressed]')
    const dialog = page.locator('.kl-card-designer')
    const list = page.locator('.loan_list_container')
    const card = list.locator('.loan_list_item').first()
    await card.waitFor()
    await checkToolbar(page)
    await modes.last().tap()
    const session = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: x == null ? [] : [{ x, y: y! }] })
    const edge = dialog.locator('.kl-resize-edge')
    await edge.scrollIntoViewIfNeeded()
    const rect = (await edge.boundingBox())!
    const y = rect.y + rect.height / 2
    await touch('touchStart', 180, y)
    await touch('touchMove', 180, y + 46)
    const range = dialog.getByRole('slider')
    await expect.poll(async () => Number(await range.inputValue())).toBeGreaterThan(200)
    await touch('touchEnd')
    const height = Number(await range.inputValue())
    const handle = (key: string) => dialog.locator('[data-field="' + key + '"] .kl-layout-grip')
    await dialog.locator('.kl-design-body').evaluate(el => { el.scrollTop = el.scrollHeight })
    const origin = (await handle('sector').boundingBox())!
    const target = (await handle('name').boundingBox())!
    const x = origin.x + origin.width / 2
    await touch('touchStart', x, origin.y + 20)
    await touch('touchMove', x, target.y + 7)
    await dialog.locator('[data-field="name"][data-drop="before"]').waitFor()
    await touch('touchEnd')
    await expect.poll(() => dialog.locator('[data-field]').first().getAttribute('data-field')).toBe('sector')
    await dialog.getByRole('checkbox', { name: 'Select All' }).check()
    await dialog.getByRole('checkbox', { name: 'Select All' }).uncheck()
    const save = dialog.getByRole('button', { name: 'Save layout' })
    expect(await save.isDisabled()).toBe(true)
    await dialog.locator('[data-field="name"] input').check()
    await dialog.locator('[data-field="sector"] input').check()
    await dialog.getByRole('combobox', { name: 'Cards per row' }).selectOption('2')
    await dialog.getByRole('combobox', { name: 'Photo' }).selectOption('cover')
    await save.tap()
    await dialog.waitFor({ state: 'detached' })
    expect((await card.boundingBox())!.height).toBe(height)
    expect(await card.locator('[data-detail]').first().getAttribute('data-detail')).toBe('sector')
    const compare = list.getByRole('checkbox').first()
    await compare.tap()
    expect(await compare.isChecked()).toBe(true)
    expect(await page.locator('.kl-loan-drawer').count()).toBe(0)
    await modes.first().tap()
    expect(await compare.isChecked()).toBe(true)
    await card.tap()
    await page.locator('.kl-loan-drawer').waitFor()
    await page.locator('.kl-loan-header').getByRole('button', { name: 'Close' }).tap()
    await page.locator('.kl-loan-drawer').waitFor({ state: 'detached' })
    expect(await modes.first().getAttribute('aria-pressed')).toBe('true')
    await page.setViewportSize({ width: 1100, height: 850 })
    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="pt-BR"]').click()
    await page.locator('html[lang="pt-BR"]').waitFor()
    await page.setViewportSize({ width: 768, height: 850 })
    await checkToolbar(page)
    await page.setViewportSize({ width: 320, height: 680 })
    await page.addStyleTag({ content: '.kl-result-modes button, .kl-card-designer[open] {font-size: 19px}' })
    await checkToolbar(page)
    await modes.last().tap()
    await modes.last().tap()
    await dialog.waitFor()
    await checkDesignerActions(page)
    const fit = await dialog.evaluate(el => {
      const buttons = [...el.querySelectorAll('footer button')].map(b => b.getBoundingClientRect())
      const selects = [...el.querySelectorAll('select')].map(b => b.getBoundingClientRect())
      return {
        overflow: Math.max(...[el, ...el.querySelectorAll('.kl-design-body, footer, footer button, .kl-design-settings, .kl-layout-list')]
          .map(node => node.scrollWidth - node.clientWidth)),
        foot: buttons.map(b => [b.top, b.bottom]), height: selects.map(s => s.height),
        gap: Math.max(selects[1].left - selects[0].right, selects[1].top - selects[0].bottom),
      }
    })
    expect(fit.overflow).toBeLessThanOrEqual(1)
    expect(fit.gap).toBeGreaterThanOrEqual(6)
    expect(fit.height[0]).toBe(fit.height[1])
    expect(fit.foot.every(([a, b]) => a === fit.foot[0][0] && b === fit.foot[0][1] && b <= 680)).toBe(true)
  } finally {
    await browser.close()
  }
}, 35000)
