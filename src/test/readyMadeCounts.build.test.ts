import { expect, it } from 'vitest'
import { chromium, type Locator } from 'playwright-core'
import { criteriaFromParams } from '../../server/criteriaUrl.mjs'
import { loadApp } from './loadSearchBuild'

// The same ready-made searches move from the center to the side after Show all.
async function checkNames(panel: Locator) {
  const names = await panel.locator('.kl-home-row-name').evaluateAll(elements => elements.map(name => {
    const row = name.parentElement!
    const count = row.querySelector('.kl-home-row-count')!
    const button = row.querySelector('button')!
    const style = getComputedStyle(name)
    const size = parseFloat(style.fontSize)
    return {
      size, weight: Number(style.fontWeight),
      difference: size - Math.max(parseFloat(getComputedStyle(count).fontSize), parseFloat(getComputedStyle(button).fontSize)),
      overflow: Math.max(name.scrollWidth - name.clientWidth, row.scrollWidth - row.clientWidth),
    }
  }))
  expect(names).toHaveLength(2)
  for (const name of names) {
    expect(name.size).toBeGreaterThanOrEqual(16)
    expect(name.weight).toBeGreaterThanOrEqual(600)
    expect(name.difference).toBeGreaterThanOrEqual(3)
    expect(name.overflow).toBeLessThanOrEqual(1)
  }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps a confirmed count visible as descriptions arrive and Show all moves the card', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const width of [1440, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 820 }, locale: 'en-US' })
      await page.addInitScript(() => {
        localStorage.setItem('all_criteria', JSON.stringify({
          expiring_soon: { loan: { sector: 'Agriculture' }, partner: {}, portfolio: {} },
          pays_back_fast_ex_short: { loan: { use: 'computer' }, partner: {}, portfolio: {} },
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
      const panel = page.getByRole('region', { name: 'Start with a ready-made search' })
      await checkNames(panel)
      await page.locator('.kl-search-start button').click()
      await page.locator('.kl-home .kl-home-row-count').first().filter({ hasText: /^1 loan$/ }).waitFor()
      await checkNames(panel)
      expect(await changes.jsonValue()).toEqual(['1 loan'])
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30_000)

it.runIf(process.env.KL_TEST_BUILD === '1')('always offers Pays Back Fast above Show all, including when missing or empty', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const width of [1440, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 820 }, locale: 'en-US' })
      const customized = width === 375
      await page.addInitScript(customized => {
        localStorage.setItem('all_criteria', JSON.stringify({
          popular: { loan: { still_needed_min: 1 }, partner: {}, portfolio: {} },
          ...(customized && {
            pays_back_fast_ex_short: { loan: { still_needed_min: 99999999 }, partner: {}, portfolio: {} },
          }),
        }))
      }, customized)
      await loadApp(page)
      const idle = page.locator('.kl-search-idle')
      expect(await idle.locator('.kl-home-row-name').first().textContent()).toBe('Pays Back Fast')
      const open = idle.getByRole('button', { name: 'Open Pays Back Fast', exact: true })
      const count = idle.locator('.kl-home-row-count').first()
      await count.filter({ hasText: /\d/ }).waitFor()
      if (customized) expect(await count.textContent()).toBe('0 loans')
      await open.click()
      const filters = () => criteriaFromParams(new URL(page.url()).searchParams)?.loan
      await expect.poll(filters).toMatchObject(customized
        ? { still_needed_min: 99999999 }
        : { repaid_in_max: 6, still_needed_min: 25 })
      if (customized) await page.locator('.no-results-help').waitFor()
      await page.getByRole('button', { name: 'Reset', exact: true }).click()
      await open.waitFor()
      expect(await open.count()).toBe(1)
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30_000)
