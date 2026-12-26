import { expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { loadApp } from './loadSearchBuild'

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps a confirmed count visible as descriptions arrive and Show all moves the card', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const width of [1440, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 820 }, locale: 'en-US' })
      await page.addInitScript(() => {
        localStorage.setItem('all_criteria', JSON.stringify({
          expiring_soon: { loan: { sector: 'Agriculture' }, partner: {}, portfolio: {} },
          popular: { loan: { use: 'computer' }, partner: {}, portfolio: {} },
        }))
      })
      let sendKeywords!: () => void
      const keywordsReady = new Promise<void>(resolve => { sendKeywords = resolve })
      await loadApp(page, { keywordsReady })
      const rows = page.locator('.kl-search-idle .kl-home-row-count')
      await rows.first().filter({ hasText: /^1 loan$/ }).waitFor()
      expect(await rows.allTextContents()).toEqual(['1 loan', '… loans'])

      // Record each render. A check after the recount alone misses the flash.
      const changes = await page.evaluateHandle(() => {
        const seen: string[] = []
        new MutationObserver(() => {
          const row = [...document.querySelectorAll('.kl-home-row')].find(el => el.textContent?.includes('Expiring Soon'))
          const text = row?.querySelector('.kl-home-row-count')?.textContent
          if (text && text !== seen.at(-1)) seen.push(text)
        }).observe(document.body, { subtree: true, childList: true, characterData: true })
        return seen
      })
      sendKeywords()
      await rows.last().filter({ hasText: /^1 loan$/ }).waitFor()
      await page.locator('.kl-search-start button').click()
      await page.locator('.kl-home .kl-home-row-count').first().filter({ hasText: /^1 loan$/ }).waitFor()
      expect(await changes.jsonValue()).toEqual(['1 loan'])
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30_000)
