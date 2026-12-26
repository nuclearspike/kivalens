import { expect, it } from 'vitest'
import { chromium, type Locator, type Page } from 'playwright-core'
import { loadApp } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

async function checkTabs(strip: Locator, count: number) {
  await strip.evaluate(async el => {
    await document.fonts.ready
    // The tab and strip measurements below span several frames. Both need
    // the final coordinates of the drawer, including on a narrow screen.
    const drawer = el.closest('.kl-loan-drawer')
    if (drawer) await Promise.all(drawer.getAnimations().map(a => a.finished))
  })
  const tabs = strip.locator('.nav-link')
  const styles = await tabs.evaluateAll(buttons => buttons.map(button => {
    const css = getComputedStyle(button)
    return {
      selected: button.classList.contains('active'),
      fill: css.backgroundColor, edge: css.borderTopColor, bottom: css.borderBottomColor,
      accent: css.boxShadow, weight: Number(css.fontWeight),
    }
  }))
  expect(styles).toHaveLength(count)
  const selected = styles.filter(s => s.selected)
  expect(selected).toHaveLength(1)
  for (const tab of styles) {
    expect(tab.edge).not.toBe('rgba(0, 0, 0, 0)')
    expect(tab.weight).toBeGreaterThanOrEqual(600)
    if (tab.selected) {
      expect(tab.accent).toContain('inset')
      expect(tab.bottom).toBe(tab.fill)
    } else {
      expect(tab.fill).not.toBe('rgba(0, 0, 0, 0)')
      expect(tab.fill).not.toBe(selected[0].fill)
      expect(tab.bottom).toBe(tab.edge)
    }
  }

  // Each button is the sole child of an li. Its neighbors are the other tabs.
  const rows = await tabs.evaluateAll(measureControlSpacing)
  const bar = (await strip.boundingBox())!
  for (const row of rows) {
    row.neighbors = rows.filter(other => other !== row).map(other => other.box)
    expect(row.box.left).toBeGreaterThanOrEqual(bar.x - 0.5)
    expect(row.box.right).toBeLessThanOrEqual(bar.x + bar.width + 0.5)
    for (const peer of row.neighbors) {
      if (peer.top === row.box.top) expect(row.box.bottom).toBe(peer.bottom)
    }
  }
  expect(controlSpacingErrors(rows, { stretch: true })).toEqual([])
  return rows
}

async function checkCriteria(page: Page, count = 4) {
  const strip = page.locator('.kl-layout-shell > .nav-tabs')
  const rows = await checkTabs(strip, count)
  const panel = (await page.locator('.kl-layout-shell > .tab-content').boundingBox())!
  expect(Math.max(...rows.map(row => row.box.bottom))).toBeCloseTo(panel.y)
  const customize = page.locator('.kl-layout-shell > .kl-customize')
  if (await customize.isVisible()) {
    const actions = await customize.evaluateAll(measureControlSpacing)
    actions[0].neighbors = rows.map(row => row.box)
    expect(controlSpacingErrors(actions)).toEqual([])
  }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('shows distinct tab edges, selection, hover and focus in both themes', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1660, height: 900 }, colorScheme: 'light' })
    await loadApp(page)
    const tabs = page.locator('.kl-layout-shell').getByRole('tab')
    const navigate = async (to: 'options' | 'search' | 'about') => {
      const link = page.locator('[data-aikl="nav-' + to + '"]')
      if (!await link.isVisible()) await page.locator('[aria-controls="kl-navbar-nav"]').click()
      await link.click()
    }
    expect(await tabs.allTextContents()).toEqual(['Borrower', 'Partner', 'Your Portfolio'])
    await checkCriteria(page, 3)
    await navigate('options')
    const rss = page.getByRole('checkbox', { name: 'Show the RSS tab in Search' })
    expect(await rss.isChecked()).toBe(false)
    await rss.check()
    await page.reload()
    expect(await rss.isChecked()).toBe(true)
    await navigate('search')
    await tabs.first().waitFor()
    expect(await tabs.allTextContents()).toEqual(['Borrower', 'Partner', 'Your Portfolio', 'RSS'])
    await checkCriteria(page)
    const fill = (tab: Locator) => tab.evaluate(el => getComputedStyle(el).backgroundColor)
    const unselected = await fill(tabs.nth(1))
    await tabs.nth(1).hover()
    expect(await fill(tabs.nth(1))).not.toBe(unselected)
    expect(await fill(tabs.nth(1))).not.toBe(await fill(tabs.first()))
    await tabs.first().focus()
    await page.keyboard.press('Tab')
    expect(await tabs.nth(1).evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none')).toBe(true)
    await page.keyboard.press('Enter')
    expect(await tabs.nth(1).getAttribute('aria-selected')).toBe('true')
    for (const index of [2, 3, 0]) {
      await tabs.nth(index).click()
      expect(await tabs.nth(index).getAttribute('aria-selected')).toBe('true')
      if (index === 3) {
        expect(await page.getByRole('textbox', { name: 'RSS Link' }).inputValue()).toMatch(/^https:\/\/www\.kivalens\.org\/rss\?/)
      }
      await checkCriteria(page)
    }

    await page.emulateMedia({ colorScheme: 'dark' })
    await checkCriteria(page)
    await page.locator('.kl-search-start button').click()
    await page.locator('.loan_list_item').first().click()
    await page.locator('.kl-loan-tabs').waitFor()
    await checkTabs(page.locator('.kl-loan-tabs'), 3)
    await navigate('about')
    await page.locator('#about-tabs').waitFor()
    await checkTabs(page.locator('#about-tabs'), 3)

    await navigate('search')
    const language = async (code: string) => {
      await page.locator('.kl-language-menu button').first().click()
      await page.locator('.kl-language-menu-list [lang="' + code + '"]').click()
      await page.locator('html[lang="' + code + '"]').waitFor()
      await tabs.first().waitFor()
    }
    await language('fr')
    // The wider French labels used to collide with Customize at this width.
    await page.setViewportSize({ width: 1400, height: 900 })
    await checkCriteria(page)
    await language('de')
    await page.setViewportSize({ width: 360, height: 800 })
    await page.addStyleTag({ content: '[data-aikl="criteria-tabs"], .nav-tabs button, .kl-customize { font-size: 20px !important }' })
    await checkCriteria(page)
    const positions = () => tabs.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()))
    const before = await positions()
    for (const index of [2, 3, 0]) {
      await tabs.nth(index).click()
      await checkCriteria(page)
      expect(await positions()).toEqual(before)
    }

    // Turn RSS off from its own panel and confirm that the original tabs
    // still fit with larger text and the same language after a reload.
    await tabs.nth(3).click()
    await navigate('options')
    await page.locator('#kl-show-rss-tab').uncheck()
    await page.reload()
    expect(await page.locator('#kl-show-rss-tab').isChecked()).toBe(false)
    await navigate('search')
    await tabs.first().waitFor()
    await page.addStyleTag({ content: '[data-aikl="criteria-tabs"], .nav-tabs button, .kl-customize { font-size: 20px !important }' })
    await checkCriteria(page, 3)
    expect(await tabs.first().getAttribute('aria-selected')).toBe('true')
    await page.locator('.loan_list_item').first().click()
    await page.locator('.kl-loan-tabs').waitFor()
    await checkTabs(page.locator('.kl-loan-tabs'), 3)
    await navigate('about')
    await page.locator('#about-tabs').waitFor()
    await checkTabs(page.locator('#about-tabs'), 3)
    await page.locator('#about-tabs .nav-link').nth(1).click()
    await page.locator('a[href="/options#kl-show-rss-tab"]').click()
    await page.waitForFunction(() => document.activeElement?.id === 'kl-show-rss-tab')
    expect(await page.locator('#kl-show-rss-tab').isChecked()).toBe(false)
  } finally {
    await browser.close()
  }
}, 30000)
