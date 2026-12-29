// Exercise the built chat, tool executor and browser preferences without a paid model or live clipboard.
import { expect, it } from 'vitest'
import { chromium, type Page } from 'playwright-core'
import { execTool } from '../../server/aiChat.mjs'
import { loadApp } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

async function localChat(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (value: string) => { sessionStorage.setItem('copied', value) },
    } })
  })
  await loadApp(page)
  await page.route('**/api/ai-enabled', route => route.fulfill({ json: { enabled: true } }))
  type Call = { name: string; args: object }
  let calls: Call[]
  await page.route('**/api/chat', async route => {
    const body = route.request().postDataJSON()
    const events: unknown[] = []
    const context = { state: { ready: true }, options: body.options, criteria: body.criteria }
    for (const call of calls) {
      await execTool(call.name, call.args, context, (event: unknown) => events.push(event))
    }
    events.push({ type: 'token', text: calls[0].name === 'switch_criteria_tab'
      ? 'An RSS reader shows new loans that match your search. Choose filters in Search. On the RSS tab, select Copy URL. Paste that address into your reader.'
      : calls[0].name === 'navigate' ? 'Open the Partner tab and select MFI Only to use Religion.' : 'Options updated.' }, { type: 'done' })
    await route.fulfill({ contentType: 'text/event-stream', body: events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') })
  })
  return async (question: string, name: string, args: object, more: Call[] = []) => {
    calls = [{ name, args }, ...more]
    const input = page.locator('.ask-kl-foot input')
    const chip = page.locator('.ask-kl-chip')
    await input.or(chip).waitFor()
    if (await chip.isVisible()) await chip.click()
    await input.fill(question)
    const sent = page.waitForRequest('**/api/chat')
    await input.press('Enter')
    const body = (await sent).postDataJSON()
    await page.locator('.ask-kl-foot button[type="submit"]').waitFor()
    return body.options
  }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('shows the Religion filter from Options without changing the search', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const width of [1440, 375]) {
      const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 820 }, reducedMotion: 'reduce' })
      const ask = await localChat(page)
      await page.evaluate(() => {
        localStorage.setItem('kl_show_criteria', 'false')
        const prefs = JSON.parse(localStorage.getItem('kivalens-criteria')!)
        prefs.state.lastKnown.loan.sector = 'Agriculture'
        prefs.state.lastKnown.partner.direct = 'direct'
        localStorage.setItem('kivalens-criteria', JSON.stringify(prefs))
      })
      await page.goto('http://localhost/options')
      if (width === 375) await page.addStyleTag({ content: 'html {font-size: 125% !important;}' })
      const criteria = () => page.evaluate(() => JSON.parse(localStorage.getItem('kivalens-criteria')!).state.lastKnown)
      const before = await criteria()
      const message = 'Select MFI Only to use the Religion filter.'
      await ask('Where is the Religion filter?', 'navigate', { page: 'search' }, [
        { name: 'switch_criteria_tab', args: { tab: 'partner' } },
        { name: 'point_at', args: { target: 'crit-religion', message } },
      ])
      const hint = page.locator('.ai-callout[data-target="crit-religion"]')
      await hint.waitFor()
      expect(await hint.innerText()).toContain(message)
      const field = page.locator('.tab-pane.active [data-aikl="crit-religion"]')
      await field.waitFor()
      await page.evaluate(() => document.fonts.ready)
      await expect.poll(() => field.evaluate(el => {
        const box = el.getBoundingClientRect()
        const hint = document.querySelector('.ai-callout')!.getBoundingClientRect()
        const chat = document.querySelector('.ask-kl-panel')!.getBoundingClientRect()
        const column = el.closest('.kl-search-criteria-col')!.getBoundingClientRect()
        const bubble = getComputedStyle(document.querySelector('.ai-callout-bubble')!)
        return box.top >= Math.max(0, column.top) && box.bottom <= Math.min(innerHeight, column.bottom) &&
          hint.left >= 0 && hint.right <= innerWidth && hint.top >= 0 && hint.bottom <= innerHeight &&
          [box, hint].every(r => r.bottom <= chat.top || r.right <= chat.left) &&
          parseFloat(bubble.paddingBlockStart) >= 8 && parseFloat(bubble.paddingInlineStart) >= 12 &&
          Math.max(hint.top - box.bottom, box.top - hint.bottom) >= 6
      })).toBe(true)
      if (width === 375) await hint.click()
      else await hint.press('Enter')
      await hint.waitFor({ state: 'detached' })
      expect(await criteria()).toEqual(before)
      expect(await page.evaluate(() => localStorage.getItem('kl_show_criteria'))).toBe('false')
      await page.close()
    }
  } finally { await browser.close() }
}, 30_000)

it.runIf(process.env.KL_TEST_BUILD === '1')('changes Options in place and reveals RSS from a different page with criteria hidden', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    const ask = await localChat(page)
    await page.evaluate(() => {
      localStorage.setItem('kl_show_criteria', 'false')
      localStorage.setItem('Options', JSON.stringify({ unrelated: 'preserved' }))
    })
    await page.goto('http://localhost/options')
    const patch = { theme: 'dark', compareLoans: true, basketPartnerLimit: 7, basketCountryLimit: 9, showCriteriaGraphs: false }
    const original = await ask('Use dark mode, show Compare, change the limits and hide graphs.', 'set_options', patch)
    expect(original).toMatchObject({ theme: 'system', compareLoans: false, showRssTab: false })
    expect(original).not.toHaveProperty('unrelated')
    expect(await page.locator('#kl-appearance').inputValue()).toBe('dark')
    expect(await page.locator('html').getAttribute('data-theme')).toBe('dark')
    expect(await page.locator('#kl-compare-loans').isChecked()).toBe(true)
    expect(await page.locator('#kl-basket-partner-limit').inputValue()).toBe('7')
    expect(await page.locator('#kl-basket-country-limit').inputValue()).toBe('9')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('Options')!))).toMatchObject({ unrelated: 'preserved', hide_criteria_graphs: true })
    const current = await ask('How do I use RSS?', 'switch_criteria_tab', { tab: 'rss' })
    expect(current).toMatchObject({ ...patch, showRssTab: false })
    await page.locator('.ai-callout').waitFor()
    expect(new URL(page.url()).pathname).toBe('/search')
    await checkCopy(page)
    await page.goto('http://localhost/options')
    expect(await page.locator('#kl-show-rss-tab').isChecked()).toBe(true)
    expect(await page.locator('#kl-basket-partner-limit').inputValue()).toBe('7')
    expect((await ask('Hide RSS', 'set_options', { showRssTab: false })).showRssTab).toBe(true)
    expect(await page.locator('#kl-show-rss-tab').isChecked()).toBe(false)
    await page.reload()
    expect(await page.locator('#kl-show-rss-tab').isChecked()).toBe(false)
    expect(await page.locator('#kl-compare-loans').isChecked()).toBe(true)
  } finally { await browser.close() }
})

async function checkCopy(page: Page) {
  const copy = page.locator('button[data-aikl="rss-copy"]')
  const feed = await page.locator('textarea[readonly]').inputValue()
  expect(feed).toMatch(/^https:\/\/www\.kivalens\.org\/rss\?/)
  expect(feed).not.toContain('lender')
  const rows = await copy.evaluateAll(measureControlSpacing)
  expect(controlSpacingErrors(rows)).toEqual([])
  // The guide must expose the button itself even with the chat still open.
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-aikl="rss-copy"]')!
    const box = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })
  await copy.click()
  await page.locator('.ai-callout').waitFor({ state: 'hidden' })
  expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toBe(feed)
  return feed
}

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps the search filters in the feed on a narrow screen with larger text', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'de-DE', viewport: { width: 375, height: 812 }, hasTouch: true })
    const ask = await localChat(page)
    await page.goto('http://localhost/search?expiring_in_days=..3')
    await page.addStyleTag({ content: 'html {font-size: 125% !important;}' })
    await ask('Wie funktioniert RSS?', 'switch_criteria_tab', { tab: 'rss' })
    await page.locator('.ai-callout').waitFor()
    expect(await checkCopy(page)).toContain('expiring_in_days=..3')
  } finally { await browser.close() }
})

it.runIf(process.env.KL_TEST_BUILD === '1')('hides the Ask bar and links to the same saved choice in Options', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const phone of [false, true]) {
      const page = await browser.newPage({
        locale: phone ? 'de-DE' : 'en-US', viewport: phone ? { width: 320, height: 740 } : { width: 1440, height: 900 },
        hasTouch: phone, isMobile: phone, colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce',
      })
      await localChat(page)
      const requests: string[] = []
      page.on('request', request => { if (request.url().endsWith('/api/chat')) requests.push(request.url()) })
      await page.goto('http://localhost/search')
      const launcher = page.locator('.ask-kl-chip')
      const hide = page.locator('.ask-kl').getByRole('button', { name: phone ? 'Ausblenden' : 'Hide', exact: true })
      const popup = page.locator('.ask-kl [role="status"]')
      const option = page.locator('#kl-show-assistant')
      await launcher.waitFor()
      if (phone) await page.addStyleTag({ content: '.ask-kl { font-size: 20px !important }' })
      await page.evaluate(() => document.fonts.ready)
      expect(await hide.isVisible()).toBe(true)
      const [ask, dismiss] = await page.locator('.ask-kl button').evaluateAll(measureControlSpacing)
      // The two halves of the pill share a divider. Include the animated eyes
      // in the label bounds, and check the insets on both sides of that divider.
      ask.content.push(await launcher.locator('.ask-kl-eyes').evaluate(el => el.getBoundingClientRect().toJSON()))
      expect(ask.box.top).toBe(dismiss.box.top)
      expect(ask.box.bottom).toBe(dismiss.box.bottom)
      expect(ask.box.right).toBeCloseTo(dismiss.box.left)
      expect(ask.box.left).toBeGreaterThanOrEqual(6)
      expect(dismiss.box.right).toBeLessThanOrEqual(page.viewportSize()!.width - 6)
      for (const row of [ask, dismiss]) {
        expect(row.box.bottom - row.box.top).toBeGreaterThanOrEqual(44)
        expect(row.box.right - row.box.left).toBeGreaterThanOrEqual(44)
        expect(Math.min(...row.content.map(box => box.left)) - row.box.left).toBeGreaterThanOrEqual(6)
        expect(row.box.right - Math.max(...row.content.map(box => box.right))).toBeGreaterThanOrEqual(6)
        expect(Math.max(...row.padding)).toBeLessThanOrEqual(row.font)
      }
      if (phone) await hide.tap()
      else await hide.press('Enter')
      const link = popup.getByRole('link')
      await link.waitFor()
      expect(await launcher.count()).toBe(0)
      expect(await page.locator('.ask-kl-panel').count()).toBe(0)
      expect(await popup.innerText()).toContain(phone ? 'Einstellungen' : 'Options')
      expect(await link.getAttribute('href')).toBe('/options#ai-assistant')
      const close = popup.getByRole('button')
      expect(controlSpacingErrors(await close.evaluateAll(measureControlSpacing))).toEqual([])
      expect(await popup.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      if (phone) await link.tap()
      else await link.click()
      await option.waitFor()
      await expect.poll(() => page.locator('#ai-assistant').evaluate(el => el === document.activeElement)).toBe(true)
      expect(await option.isChecked()).toBe(false)
      expect(await link.count()).toBe(0)
      await page.reload()
      await option.waitFor()
      expect(await option.isChecked()).toBe(false)
      expect(await launcher.count()).toBe(0)
      expect(await link.count()).toBe(0)
      await option.check()
      await launcher.waitFor()
      await page.reload()
      await launcher.waitFor()
      expect(await option.isChecked()).toBe(true)
      await launcher.click()
      await page.locator('.ask-kl-foot input').waitFor()
      await page.locator('.ask-kl-close').click()
      await launcher.waitFor()
      await hide.click()
      await close.click()
      expect(await launcher.count()).toBe(0)
      expect(await link.count()).toBe(0)
      expect(await option.isChecked()).toBe(false)
      expect(requests).toEqual([])
      await page.close()
    }
  } finally { await browser.close() }
}, 30000)
