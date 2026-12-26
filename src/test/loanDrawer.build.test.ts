import { expect, it } from 'vitest'
import { chromium, type Page } from 'playwright-core'
import { loadApp } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

async function checkHeader(page: Page, action: string, close: string) {
  const header = page.locator('.kl-loan-drawer .kl-loan-header')
  await page.evaluate(() => document.fonts.ready)
  const rows = await header.getByRole('button').evaluateAll(measureControlSpacing)
  expect(rows.map(r => r.label)).toEqual([action, close])
  const name = await header.locator('h1').evaluate(el => el.getBoundingClientRect().toJSON())
  const tabs = await page.locator('.kl-loan-tabs').evaluate(el => el.getBoundingClientRect().toJSON())
  const nav = await page.locator('.navbar').evaluate(el => el.getBoundingClientRect().toJSON())
  for (const row of rows) {
    row.neighbors.push(name, tabs)
    expect(row.box.top).toBeGreaterThanOrEqual(nav.bottom + 5.5)
    expect(row.box.right).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(row.box.top).toBe(rows[0].box.top)
    expect(row.box.bottom).toBe(rows[0].box.bottom)
  }
  expect(controlSpacingErrors(rows)).toEqual([])
}

it.runIf(process.env.KL_TEST_BUILD === '1')('closes the loan beside Lend and returns to the same Search layout', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 620 } })
    await loadApp(page, { loanDetails: true })
    await page.locator('.kl-search-start button').click()
    const layout = page.locator('.kl-layout-options')
    await layout.locator('[value="repayment"]').check()
    const first = page.locator('.loan_list_item').first()
    await page.waitForURL(url => url.search.length > 0)
    const address = page.url()
    await page.locator('.kl-home').evaluate(el => { el.parentElement!.scrollTop = 120 })
    const offset = (await layout.boundingBox())!.y
    await first.click()
    await page.locator('.kl-loan-tabs').waitFor()
    const close = page.getByRole('button', { name: 'Close', exact: true })
    expect(await close.count()).toBe(1)
    const drawer = page.locator('.kl-loan-drawer')
    await close.hover()
    expect(await drawer.evaluate(el => getComputedStyle(el).transitionDuration)).not.toBe('0s')
    await checkHeader(page, 'Lend', 'Close')
    expect(await layout.evaluate(el => !!el.closest('[inert]'))).toBe(true)
    // Use the longer view so the drawer scrolls even when Basic fits.
    await drawer.getByRole('button', { name: 'Detailed', exact: true }).click()
    const top = (await close.boundingBox())!.y
    await drawer.evaluate(el => { el.scrollTop = el.scrollHeight })
    expect(await drawer.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    expect((await close.boundingBox())!.y).toBe(top)
    await close.click()
    await drawer.waitFor({ state: 'detached' })
    expect(page.url()).toBe(address)
    expect(await first.evaluate(el => el === document.activeElement)).toBe(true)
    expect((await layout.boundingBox())!.y).toBe(offset)
    expect(await page.locator('.loan_list_item.selected').count()).toBe(0)
    expect(await layout.locator(':checked').inputValue()).toBe('repayment')
    await layout.locator('[value="simple"]').check()
    expect(await layout.locator(':checked').inputValue()).toBe('simple')

    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="de"]').click()
    await page.locator('html[lang="de"]').waitFor()
    await page.setViewportSize({ width: 320, height: 740 })
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await page.addStyleTag({ content: '.kl-loan-header button { font-size: 20px !important }' })
    await first.click()
    const lend = drawer.getByRole('button', { name: 'Verleihen' })
    await lend.click()
    expect(await drawer.evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s')
    await checkHeader(page, 'Aus dem Warenkorb entfernen', 'Schließen')
    await drawer.getByRole('button', { name: 'Aus dem Warenkorb entfernen' }).click()
    await checkHeader(page, 'Verleihen', 'Schließen')
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })
    expect(await layout.locator(':checked').inputValue()).toBe('simple')
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('returns from a shared loan link and respects browser history even without loan details', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' })
    await loadApp(page)
    await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
    // A loan outside the local catalog still needs a way back to the layout.
    await page.goto('http://localhost/loans/1?country_code=PH')
    const drawer = page.locator('.kl-loan-drawer')
    const close = drawer.getByRole('button', { name: 'Close' })
    await close.click()
    await drawer.waitFor({ state: 'detached' })
    expect(await page.locator('.kl-search-home').evaluate(el => document.activeElement === el)).toBe(true)
    expect(new URL(page.url()).pathname).toBe('/search')
    expect(new URL(page.url()).searchParams.get('country_code')).toBe('PH')

    // The local test server has no details endpoint. Lend stays disabled.
    await page.locator('.loan_list_item').first().click()
    await drawer.getByRole('button', { name: 'Retry' }).waitFor()
    expect(await drawer.getByRole('button', { name: 'Lend', exact: true }).isDisabled()).toBe(true)
    await page.goBack()
    await drawer.waitFor({ state: 'detached' })
    await page.goForward()
    await close.click()
    await drawer.waitFor({ state: 'detached' })
    expect(new URL(page.url()).searchParams.get('country_code')).toBe('PH')
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps the loan in view through a phone turn and reveals Search on a tap', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({
      locale: 'en-US', isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 },
    })
    await loadApp(page, { loanDetails: true })
    await page.locator('.kl-search-start button').tap()
    await page.locator('.loan_list_item').first().tap()
    const drawer = page.locator('.kl-loan-drawer')
    const close = drawer.getByRole('button', { name: 'Close' })
    await drawer.locator('.kl-facts').waitFor()
    await drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    async function fitsPhone() {
      const nav = (await page.locator('.navbar').boundingBox())!
      const box = (await drawer.boundingBox())!
      const x = (await close.boundingBox())!
      expect(box.y).toBeCloseTo(nav.y + nav.height)
      expect(box.width).toBe(page.viewportSize()!.width)
      expect(box.y + box.height).toBeCloseTo(page.viewportSize()!.height)
      expect(x.y).toBeGreaterThanOrEqual(box.y + 6)
      expect(x.x + x.width).toBeLessThanOrEqual(box.width)
      expect(await drawer.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
      expect(await page.locator('.notification-bar').isVisible()).toBe(false)
    }
    await fitsPhone()
    await checkHeader(page, 'Lend', 'Close')
    await drawer.getByRole('button', { name: 'Detailed', exact: true }).tap()
    const facts = (await drawer.locator('.kl-facts').boundingBox())!
    const chart = (await drawer.locator('.recharts-wrapper').boundingBox())!
    expect(chart.y).toBeGreaterThan(facts.y + facts.height)
    expect(chart.width).toBeCloseTo(facts.width, 0)
    await drawer.evaluate(el => { el.scrollTop = el.scrollHeight })
    expect(await drawer.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await page.setViewportSize({ width: 844, height: 390 })
    await fitsPhone()
    // Let the chart expand, then measure the first portrait frame before
    // Recharts can replace its landscape dimensions via ResizeObserver.
    const plot = drawer.locator('.recharts-wrapper')
    await expect.poll(async () => (await plot.boundingBox())!.width).toBeGreaterThan(chart.width)
    const turn = await drawer.evaluateHandle(el => {
      const sample = { overflow: -1 }
      window.addEventListener('resize', () => {
        sample.overflow = el.scrollWidth - el.clientWidth
      }, { once: true })
      return sample
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => turn.evaluate(sample => sample.overflow)).toBeGreaterThanOrEqual(0)
    expect(await turn.evaluate(sample => sample.overflow)).toBe(0)
    await fitsPhone()
    expect((await plot.boundingBox())!.width).toBeCloseTo(facts.width, 0)
    await close.tap()
    await drawer.waitFor({ state: 'detached' })
    const layout = page.locator('.kl-layout-options')
    expect(await page.locator('.notification-bar').isVisible()).toBe(false)
    expect((await layout.boundingBox())!.y).toBeLessThan(500)
    await layout.locator('[value="purpose"]').tap()
    expect(await layout.locator(':checked').inputValue()).toBe('purpose')
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('a right swipe closes the phone drawer without taking over taps or vertical scrolling', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({
      locale: 'en-US', isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 },
    })
    await loadApp(page, { loanDetails: true })
    await page.locator('.kl-search-start button').tap()
    const layout = page.locator('.kl-layout-options')
    await layout.locator('[value="repayment"]').tap()
    await page.waitForURL(url => url.search.length > 0)
    const search = page.url()
    const first = page.locator('.loan_list_item').first()
    await first.tap()
    const drawer = page.locator('.kl-loan-drawer')
    await drawer.locator('.kl-facts').waitFor()
    const settle = () => drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    await settle()
    await drawer.getByRole('button', { name: 'Detailed', exact: true }).tap()
    const address = page.url()
    const session = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', x?: number, y = 300) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }] })
    const left = async () => (await drawer.boundingBox())!.x

    // A narrow screen alone should not turn a mouse drag into a swipe.
    await page.mouse.move(50, 300)
    await page.mouse.down()
    await page.mouse.move(210, 300, { steps: 4 })
    await page.mouse.up()
    expect(await left()).toBe(0)
    expect(page.url()).toBe(address)

    // A short drag follows the finger, then returns to the open position.
    await touch('touchStart', 50)
    await touch('touchMove', 90)
    await expect.poll(left).toBeGreaterThan(15)
    await touch('touchEnd')
    await settle()
    expect(await left()).toBe(0)

    await touch('touchStart', 290)
    await touch('touchMove', 90)
    await touch('touchEnd')
    await touch('touchStart', 50)
    await touch('touchMove', 225)
    await touch('touchCancel')
    await settle()
    expect(await left()).toBe(0)
    expect(page.url()).toBe(address)

    // Moving back before release cancels even a long drag.
    await touch('touchStart', 55)
    await touch('touchMove', 220)
    await touch('touchMove', 65)
    await touch('touchEnd')
    await settle()
    expect(await left()).toBe(0)
    expect(page.url()).toBe(address)

    // A second contact cancels a drag so the browser can handle a pinch.
    await touch('touchStart', 50)
    await touch('touchMove', 180)
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: 180, y: 300, id: 0 }, { x: 280, y: 320, id: 1 }],
    })
    await touch('touchEnd')
    await settle()
    expect(await left()).toBe(0)
    expect(page.url()).toBe(address)

    // This diagonal crosses the horizontal threshold while the lender scrolls.
    await touch('touchStart', 60, 610)
    await touch('touchMove', 80, 550)
    await touch('touchMove', 195, 280)
    await touch('touchEnd')
    await expect.poll(() => drawer.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    expect(page.url()).toBe(address)

    await touch('touchStart', 50)
    await touch('touchMove', 120)
    await touch('touchMove', 245)
    // Chrome can acknowledge touchMove while the drawer still shows the first 70 px.
    await expect.poll(left).toBeGreaterThan(150)
    await touch('touchEnd')
    await drawer.waitFor({ state: 'detached' })
    expect(page.url()).toBe(search)
    expect(await layout.locator(':checked').inputValue()).toBe('repayment')
    expect(await page.locator('.kl-search-home').evaluate(el => el === document.activeElement)).toBe(true)
    await layout.locator('[value="simple"]').tap()
    expect(await layout.locator(':checked').inputValue()).toBe('simple')

    // A second loan also closes in landscape with reduced motion.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 844, height: 390 })
    await page.locator('.loan_list_item').nth(1).tap()
    await drawer.locator('.kl-facts').waitFor()
    await touch('touchStart', 70, 200)
    await touch('touchMove', 205, 200)
    await touch('touchEnd')
    await drawer.waitFor({ state: 'detached' })
    expect(await layout.locator(':checked').inputValue()).toBe('simple')
  } finally {
    await browser.close()
  }
}, 30000)
