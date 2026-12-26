import { expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { defaultCard } from '../lib/resultLayout'
import { loadApp } from './loadSearchBuild'

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps the original card, saves a copy and switches named layouts without changing the search', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 }, hasTouch: true })
    const page = await context.newPage()
    await page.addInitScript(card => {
      localStorage.setItem('kivalens-utils', JSON.stringify({ version: 1, state: { showAllLoans: true } }))
      if (!localStorage.getItem('kl_result_layout_v1')) {
        localStorage.setItem('kl_result_layout_v1', JSON.stringify({ mode: 'custom', custom: card }))
      }
    }, { ...defaultCard, height: 224, photo: 'none' })
    await loadApp(page)
    const first = page.locator('.loan_list_item').first()
    const custom = page.getByRole('button', { name: 'Custom', exact: true })
    const toggle = page.getByRole('button', { name: 'Saved layouts', exact: true })
    const menu = page.getByRole('menu', { name: 'Saved layouts' })
    const designer = page.locator('.kl-card-designer')
    const input = designer.getByRole('textbox', { name: 'Layout name' })
    const save = designer.getByRole('button', { name: 'Save layout' })
    const item = (name: string) => menu.getByRole('menuitemradio', { name, exact: true })
    await first.waitFor()
    await page.waitForURL(url => url.search.length > 0)
    const url = page.url()
    const height = async () => (await first.boundingBox())!.height
    expect(await height()).toBe(224)
    expect(await toggle.count()).toBe(1)
    await toggle.press('Enter')
    await item('My layout').waitFor()
    expect(await item('My layout').getAttribute('aria-checked')).toBe('true')
    await page.keyboard.press('Escape')
    await expect.poll(() => toggle.evaluate(el => el === document.activeElement)).toBe(true)

    await custom.click()
    expect(await input.inputValue()).toBe('My layout')
    await input.fill('Daily')
    await save.click()
    await custom.click()
    const insets = await designer.locator('.kl-design-name').evaluate(box => {
      const label = box.querySelector('label')!.getBoundingClientRect()
      const input = box.querySelector<HTMLInputElement>('input[type=text]')!
      const field = input.getBoundingClientRect()
      const copy = box.querySelector('.kl-design-copy')!.getBoundingClientRect()
      return [field.top - label.bottom, copy.top - field.bottom, parseFloat(getComputedStyle(input).paddingLeft),
        field.height - 38, copy.height - 38]
    })
    expect(Math.min(...insets)).toBeGreaterThanOrEqual(6)
    await designer.getByRole('checkbox', { name: 'Save as a new layout' }).check()
    await input.fill('  DAILY ')
    expect(await save.isDisabled()).toBe(true)
    await input.fill('   ')
    expect(await save.isDisabled()).toBe(true)
    await input.fill('  Photos  ')
    await designer.getByRole('slider').press('End')
    await designer.getByRole('combobox', { name: 'Photo' }).selectOption('cover')
    await save.click()
    await designer.waitFor({ state: 'detached' })
    expect(await height()).toBe(480)
    await page.reload()
    await first.waitFor()
    expect(await height()).toBe(480)
    await toggle.click()
    await item('Photos').waitFor()
    await expect.poll(() => item('Photos').evaluate(el => el === document.activeElement)).toBe(true)
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    await menu.waitFor({ state: 'detached' })
    expect(await height()).toBe(224)
    expect(await first.locator('[data-photo="none"]').count()).toBe(1)
    await page.getByRole('button', { name: 'Detailed', exact: true }).click()
    await page.setViewportSize({ width: 320, height: 640 })
    await toggle.tap()
    const menuBox = (await menu.boundingBox())!
    const toggleBox = (await toggle.boundingBox())!
    expect(Math.max(menuBox.y - toggleBox.y - toggleBox.height,
      toggleBox.y - menuBox.y - menuBox.height)).toBeGreaterThanOrEqual(5.5)
    await item('Photos').tap()
    expect(await height()).toBe(480)
    await toggle.tap()
    await menu.getByRole('menuitem', { name: 'New layout' }).tap()
    await input.fill('Small loans with a short repayment period and no photo')
    await save.tap()
    await designer.waitFor({ state: 'detached' })
    await toggle.tap()
    expect(await menu.getByRole('menuitemradio').count()).toBe(3)
    const geometry = await menu.evaluate(el => {
      const box = el.getBoundingClientRect()
      return [box.left, innerWidth - box.right, box.top, innerHeight - box.bottom, el.clientWidth - el.scrollWidth,
        ...Array.from(el.querySelectorAll('button'), b => b.getBoundingClientRect().height - 44)]
    })
    expect(Math.min(...geometry)).toBeGreaterThanOrEqual(0)
    await menu.getByRole('menuitem', { name: /Delete/ }).tap()
    await page.getByRole('button', { name: 'Cancel', exact: true }).tap()
    await toggle.tap()
    expect(await menu.getByRole('menuitemradio').count()).toBe(3)
    await menu.getByRole('menuitem', { name: /Delete/ }).tap()
    await page.getByRole('button', { name: 'Delete', exact: true }).tap()
    await toggle.tap()
    expect(await menu.getByRole('menuitemradio').count()).toBe(2)
    await item('Daily').tap()
    expect(await height()).toBe(224)
    expect(page.url()).toBe(url)

    // A draft in another tab cannot overwrite a newer version under the same name.
    await custom.tap()
    await input.waitFor()
    const other = await page.context().newPage()
    await loadApp(other)
    await other.locator('.kl-result-split > button').click()
    await other.getByRole('slider', { name: 'Card height' }).press('End')
    await other.getByRole('button', { name: 'Save layout' }).click()
    await expect.poll(() => save.isDisabled()).toBe(true)
    await input.fill('From the first tab')
    await save.tap()
    await toggle.tap()
    await item('Daily').tap()
    expect(await height()).toBe(480)
  } finally {
    await browser.close()
  }
}, 35000)
