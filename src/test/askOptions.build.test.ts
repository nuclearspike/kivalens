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
  let next: { name: string; args: object }
  await page.route('**/api/chat', async route => {
    const body = route.request().postDataJSON()
    const events: unknown[] = []
    await execTool(next.name, next.args, { state: { ready: true }, options: body.options, criteria: body.criteria },
      (event: unknown) => events.push(event))
    events.push({ type: 'token', text: next.name === 'switch_criteria_tab'
      ? 'An RSS reader shows new loans that match your search. Choose filters in Search. On the RSS tab, select Copy URL. Paste that address into your reader.'
      : 'Options updated.' }, { type: 'done' })
    await route.fulfill({ contentType: 'text/event-stream', body: events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') })
  })
  return async (question: string, name: string, args: object) => {
    next = { name, args }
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
