// The release gate runs this against its own dist. All browser requests stay local.
import { expect, it } from 'vitest'
import { chromium, type Page } from 'playwright-core'
import { loadApp, startNewVisitsOnNavigation } from './loadSearchBuild'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

it.runIf(process.env.KL_TEST_BUILD === '1')('marks active filters with a mint inset in light mode and a side line in dark mode without moving the fields', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1660, height: 900 }, colorScheme: 'dark' })
    await loadApp(page)
    // The three rows in Expiring Soon. The URL works even when today's loans do not match.
    await page.goto('http://localhost/search?sort=expiring&still_needed=25..&expiring_in_days=..3')
    const active = page.locator('.kl-criterion-rows [data-active="true"]')
    await active.first().waitFor()
    const measure = () => active.evaluateAll(rows => rows.map(row => {
      const marker = getComputedStyle(row, '::before')
      const box = row.getBoundingClientRect()
      const label = row.querySelector('.kl-field-label')!
      const control = row.querySelector('.kl-field-control')!.getBoundingClientRect()
      const name = label.querySelector('label')!.getBoundingClientRect()
      const caption = label.getBoundingClientRect()
      const left = box.left + parseFloat(marker.left)
      return {
        field: row.getAttribute('data-aikl'),
        fill: getComputedStyle(row).backgroundColor, ink: getComputedStyle(label).color,
        marker: marker.backgroundColor, left, gap: name.left - left - parseFloat(marker.width),
        insetLeft: caption.left - Math.max(0, box.left), insetTop: caption.top - box.top,
        labelGap: Math.max(control.left - caption.right, control.top - caption.bottom),
        top: box.top, bottom: box.bottom, labelLeft: caption.left,
        width: parseFloat(marker.width), overflow: row.scrollWidth - row.clientWidth,
        geometry: [box.left, box.width, box.height, name.left, name.width, control.left, control.width],
      }
    }))
    const clear = 'rgba(0, 0, 0, 0)'
    const mint = 'rgb(235, 247, 240)'
    for (const width of [1660, 360]) {
      if (width === 360) {
        await page.locator('.kl-language-menu button').first().click()
        await page.locator('.kl-language-menu-list [lang="de"]').click()
        await page.locator('html[lang="de"]').waitFor()
        await page.setViewportSize({ width, height: 800 })
        await page.addStyleTag({ content: '.kl-criterion-rows, .kl-field-label label { font-size: 20px !important }' })
      }
      await page.evaluate(() => document.fonts.ready)
      const dark = await measure()
      expect(dark.map(row => row.field)).toEqual(['crit-sort', 'crit-still_needed', 'crit-expiring_in_days'])
      const idle = page.locator('[data-aikl="crit-sector"]')
      const normal = await idle.locator('.kl-field-label').evaluate(el => getComputedStyle(el).color)
      for (const row of dark) {
        expect(row.fill).toBe(clear)
        expect(row.ink).not.toBe(normal)
        expect(row.marker).not.toBe(clear)
        expect(row.left).toBeGreaterThanOrEqual(0)
        expect(row.width).toBeGreaterThanOrEqual(2)
        expect(row.gap).toBeGreaterThanOrEqual(5)
        expect(row.overflow).toBeLessThanOrEqual(1)
      }
      await page.emulateMedia({ colorScheme: 'light' })
      const light = await measure()
      expect(light.map(row => row.geometry)).toEqual(dark.map(row => row.geometry))
      const idleLeft = await idle.locator('.kl-field-label').evaluate(el => el.getBoundingClientRect().left)
      for (const [index, row] of light.entries()) {
        expect.soft(row.fill).toBe(mint)
        expect(row.marker).toBe(clear)
        expect(row.labelLeft).toBe(idleLeft)
        expect.soft(row.insetLeft).toBeGreaterThanOrEqual(4)
        expect.soft(row.insetTop).toBeGreaterThanOrEqual(3)
        expect(row.labelGap).toBeGreaterThanOrEqual(width === 360 ? 3 : 12)
        if (index) expect(row.top - light[index - 1].bottom).toBeGreaterThanOrEqual(2)
      }
      await page.emulateMedia({ colorScheme: 'dark' })
    }
    await page.locator('.kl-layout-shell > .kl-customize').click()
    const edited = page.locator('.kl-layout-list > [data-active="true"]')
    await edited.first().waitFor()
    expect(await edited.count()).toBe(3)
    const grip = edited.first().locator('.kl-layout-grip')
    expect(await grip.evaluate(el => getComputedStyle(el).boxShadow)).toContain('inset')
    await page.emulateMedia({ colorScheme: 'light' })
    expect(await edited.first().evaluate(el => getComputedStyle(el).backgroundColor)).toBe(mint)
    await page.keyboard.press('Escape')
    await page.locator('[data-aikl="reset"]').click()
    await active.first().waitFor({ state: 'detached' })
    expect(await active.count()).toBe(0)
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('opens Countries by count and moves focus and scroll to the first row after each sort', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    await loadApp(page)
    await page.getByRole('radio', { name: 'All criteria' }).check()
    const country = page.locator('[data-aikl="crit-country_code"]').first()
    const input = country.getByRole('combobox')
    const menu = page.locator('.Select__menu-list')
    const first = menu.getByRole('option').first()
    const sort = (name: string) => menu.getByRole('button', { name, exact: true })
    async function checkSortButtons() {
      const rows = await menu.getByRole('button').evaluateAll(measureControlSpacing)
      expect(rows).toHaveLength(2)
      expect(controlSpacingErrors(rows, { stretch: true })).toEqual([])
      expect(rows[0].box.top).toBe(rows[1].box.top)
      expect(rows[0].box.bottom).toBe(rows[1].box.bottom)
    }
    async function atTop(mode: string) {
      expect(await sort(mode).getAttribute('aria-pressed')).toBe('true')
      expect(await menu.evaluate(el => el.scrollTop)).toBe(0)
      // On macOS react-select announces focus via a live region instead of aria-activedescendant.
      expect(await input.evaluate(el => el === document.activeElement)).toBe(true)
      expect(await first.evaluate(el => el.classList.contains('Select__option--is-focused'))).toBe(true)
      expect(await first.evaluate(el => el.getBoundingClientRect().top >= el.closest('.Select__menu-list')!.querySelector('button')!.getBoundingClientRect().bottom)).toBe(true)
    }
    await input.click()
    await atTop('Count')
    await checkSortButtons()
    const counts = await menu.getByRole('option').evaluateAll(options => options.map(option =>
      Number(option.querySelector('.kl-opt-count')?.textContent ?? 0)))
    expect(counts[0]).toBeGreaterThan(0)
    expect(counts).toEqual([...counts].sort((a, b) => b - a))
    const top = await first.locator('.kl-opt-bar > span').first().innerText()
    await sort('ABC').click()
    await atTop('ABC')
    expect(await first.innerText()).toContain('Afghanistan')
    await input.press('End')
    expect(await menu.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await sort('Count').click()
    await atTop('Count')
    await input.press('Enter')
    expect(await country.locator('.Select__multi-value').innerText()).toBe(top)
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await input.click()
    await sort('ABC').click()
    await page.reload()
    await page.locator('.kl-search-idle').waitFor()
    await input.click()
    await atTop('ABC')
    await sort('Count').click()
    await atTop('Count')
    await input.press('Escape')
    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="pt-BR"]').click()
    await page.locator('html[lang="pt-BR"]').waitFor()
    await page.setViewportSize({ width: 360, height: 740 })
    await page.addStyleTag({ content: '.Select__menu-list button { font-size: 20px !important }' })
    await input.click()
    await atTop('Quantidade')
    await checkSortButtons()
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('stacks the More criteria chevron below a full-width label and toggles the extra fields', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 }, colorScheme: 'light' })
    await loadApp(page)
    const toggle = page.locator('.kl-layout-more:visible')
    async function checkToggle(expanded: boolean) {
      await page.evaluate(() => document.fonts.ready)
      expect(await toggle.getAttribute('aria-expanded')).toBe(String(expanded))
      const rows = await toggle.evaluateAll(measureControlSpacing)
      expect(rows).toHaveLength(1)
      expect(controlSpacingErrors(rows, { stretch: true })).toEqual([])
      const geometry = await toggle.evaluate(button => {
        const rect = button.getBoundingClientRect()
        const icon = button.querySelector('svg')!
        const arrow = icon.getBoundingClientRect()
        return {
          widthDiff: Math.abs(rect.width - button.parentElement!.getBoundingClientRect().width),
          offset: Math.abs(arrow.left + arrow.right - rect.left - rect.right),
          gap: arrow.top - button.querySelector('span')!.getBoundingClientRect().bottom,
          reversed: new DOMMatrix(getComputedStyle(icon).transform).d < 0,
          shown: !document.getElementById(button.getAttribute('aria-controls')!)!.hidden,
        }
      })
      expect(geometry.widthDiff).toBeLessThan(1)
      expect(geometry.offset).toBeLessThan(2)
      expect(geometry.gap).toBeGreaterThanOrEqual(6)
      expect(geometry.reversed).toBe(expanded)
      expect(geometry.shown).toBe(expanded)
    }
    await toggle.waitFor()
    await checkToggle(false)
    await toggle.click()
    await checkToggle(true)
    await toggle.press('Space')
    await checkToggle(false)
    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="de"]').click()
    await page.locator('html[lang="de"]').waitFor()
    await page.setViewportSize({ width: 360, height: 800 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.addStyleTag({ content: '.kl-layout-more { font-size: 22px !important }' })
    await checkToggle(false)
    await toggle.press('Enter')
    await checkToggle(true)
    await toggle.click()
    expect(await toggle.evaluate(el => el === document.activeElement)).toBe(true)
  } finally {
    await browser.close()
  }
}, 30000)

async function checkRangeFields(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const fields = page.getByRole('dialog').getByRole('spinbutton')
  const measurements = await fields.evaluateAll(inputs => inputs.map(input => {
    const row = input.parentElement!
    const box = input.getBoundingClientRect()
    const check = row.querySelector('input[type=checkbox]')!.getBoundingClientRect()
    const label = row.querySelector('label')!.getBoundingClientRect()
    const style = getComputedStyle(input)
    return {
      gap: Math.max(box.left - label.right, box.top - label.bottom),
      checkGap: label.left - check.right,
      height: box.height, width: box.width, left: box.left,
      padding: [style.paddingLeft, style.paddingRight, style.paddingTop, style.paddingBottom].map(parseFloat),
      overflow: row.scrollWidth - row.clientWidth,
    }
  }))
  expect(measurements).toHaveLength(2)
  expect(measurements[0].left).toBeCloseTo(measurements[1].left)
  expect(measurements[0].width).toBeCloseTo(measurements[1].width)
  for (const { gap, checkGap, height, width, padding, overflow } of measurements) {
    expect(Math.min(gap, checkGap)).toBeGreaterThanOrEqual(6)
    expect(Math.min(height, width)).toBeGreaterThanOrEqual(44)
    expect(Math.min(...padding)).toBeGreaterThanOrEqual(6)
    expect(Math.max(...padding)).toBeLessThanOrEqual(12)
    expect(overflow).toBe(0)
  }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('edits either gray range field directly in Search and Partners', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', hasTouch: true })
    await loadApp(page)
    const dialog = page.getByRole('dialog')
    const fields = dialog.getByRole('spinbutton')
    const checks = dialog.getByRole('checkbox')
    const range = page.locator('[data-aikl="crit-repaid_in"] .kl-field-slider button')
    await range.click()
    await fields.nth(1).click()
    expect(await checks.nth(0).isChecked()).toBe(true)
    expect(await checks.nth(1).isChecked()).toBe(false)
    await page.keyboard.type('18')
    expect(await fields.nth(1).inputValue()).toBe('18')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await range.click()
    expect(await checks.nth(1).isChecked()).toBe(true)
    await page.keyboard.press('Escape')

    await page.locator('[data-aikl="nav-partners"]').click()
    const profit = page.getByRole('button', { name: 'Set exact Profit (%) minimum and maximum' })
    await profit.click()
    expect(await dialog.getByText('Return on Assets indicator.').isVisible()).toBe(true)
    await checkRangeFields(page)
    await fields.first().click()
    expect(await checks.first().isChecked()).toBe(false)
    expect(await checks.last().isChecked()).toBe(true)
    await page.keyboard.type('-2.5')
    expect(await fields.first().inputValue()).toBe('-2.5')
    await dialog.getByRole('button', { name: 'Apply' }).click()
    await profit.click()
    expect(await fields.first().inputValue()).toBe('-2.5')
    expect(await checks.last().isChecked()).toBe(true)
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="de"]').click()
    await page.setViewportSize({ width: 360, height: 740 })
    await page.getByRole('button', { name: /Gewinn \(%\)/ }).click()
    await page.addStyleTag({ content: '.modal-body, .modal-body input, .modal-body label { font-size: 20px !important }' })
    await checkRangeFields(page)
    await fields.last().tap()
    expect(await checks.last().isChecked()).toBe(false)
    expect(await fields.last().evaluate(input => document.activeElement === input)).toBe(true)
    await page.keyboard.type('12')
    expect(await fields.last().inputValue()).toBe('12')
    await checkRangeFields(page)
  } finally {
    await browser.close()
  }
}, 30000)

async function measureStart(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const panel = page.locator('.kl-search-start')
  const rows = await panel.locator('button').evaluateAll(measureControlSpacing)
  expect(rows).toHaveLength(1)
  expect(controlSpacingErrors(rows)).toEqual([])
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
}

async function checkSavedBadge(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  // The last row in this fixture has the long Pays Back Fast name. Exercise
  // a real three-digit label even though the recorded loan sample is small.
  const metrics = await page.locator('.saved-search-count').last().evaluate(badge => {
    const original = badge.textContent
    badge.textContent = '228'
    const range = document.createRange()
    range.selectNodeContents(badge)
    const box = badge.getBoundingClientRect()
    const text = range.getBoundingClientRect()
    const row = badge.parentElement!
    const result = {
      lines: range.getClientRects().length,
      inset: Math.min(text.left - box.left, box.right - text.right),
      gap: badge.nextElementSibling!.getBoundingClientRect().left - box.right,
      overflow: row.scrollWidth - row.clientWidth,
    }
    badge.textContent = original
    return result
  })
  expect(metrics.lines).toBe(1)
  expect(metrics.inset).toBeGreaterThanOrEqual(5.5)
  expect(metrics.gap).toBeGreaterThanOrEqual(6)
  expect(metrics.overflow).toBe(0)
}

async function measureReadyMade(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const idle = page.locator('.kl-search-idle')
  const gaps = await idle.evaluate(el => {
    const list = el.querySelector('.kl-home-list')!
    const last = list.getBoundingClientRect()
    const showAll = el.querySelector('.kl-search-start button')!.getBoundingClientRect()
    const rows = Array.from(list.children, row => {
      const name = row.querySelector('.kl-home-row-name')!.getBoundingClientRect()
      const label = row.querySelector('.kl-home-row-count')!
      const count = label.getBoundingClientRect()
      const text = document.createRange()
      text.selectNodeContents(label)
      const button = row.querySelector('button')!
      const box = button.getBoundingClientRect()
      const css = getComputedStyle(button)
      return {
        countWidth: count.width,
        countLines: text.getClientRects().length,
        gap: Math.min(...[name, count].map(text => Math.max(box.left - text.right, box.top - text.bottom))),
        target: Math.min(box.width, box.height),
        padding: [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft].map(parseFloat),
        overflow: row.scrollWidth - row.clientWidth,
      }
    })
    return { rows, after: showAll.top - last.bottom, overflow: el.scrollWidth - el.clientWidth }
  })
  expect(gaps.overflow).toBe(0)
  expect(gaps.after).toBeGreaterThanOrEqual(10)
  expect(gaps.rows).toHaveLength(2)
  for (const row of gaps.rows) {
    expect(row.target).toBeGreaterThanOrEqual(44)
    expect(row.countWidth).toBeGreaterThan(0)
    expect(row.countLines).toBe(1)
    expect(row.gap, JSON.stringify(gaps)).toBeGreaterThanOrEqual(6)
    expect(Math.min(...row.padding)).toBeGreaterThanOrEqual(6)
    expect(Math.max(...row.padding)).toBeLessThanOrEqual(14)
    expect(row.overflow).toBe(0)
  }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('offers matching searches above Show all, then beside the loans, and keeps zero rows accessible in Saved', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
    // Stable matches against the recorded catalog regardless of the current date.
    await page.addInitScript(() => {
      localStorage.setItem('all_criteria', JSON.stringify({
        expiring_soon: { loan: { sector: 'Agriculture' }, partner: {}, portfolio: {} },
        popular: { loan: { still_needed_min: 99999999 }, partner: {}, portfolio: {} },
        pays_back_fast_ex_short: { loan: { still_needed_min: 1 }, partner: {}, portfolio: {} },
      }))
    })
    await loadApp(page)
    const idle = page.locator('.kl-search-idle')
    const right = page.locator('.kl-home')
    const heading = page.getByRole('heading', { name: 'Start with a ready-made search' })
    await idle.getByText('1 loan', { exact: true }).waitFor()
    expect(await heading.count()).toBe(1)
    expect(await idle.getByText('Popular').count()).toBe(0)
    await measureReadyMade(page)
    await idle.getByRole('button', { name: 'Open Expiring Soon' }).press('Enter')
    await page.locator('.loan_list_item').first().waitFor()
    expect(await page.locator('.results-col').evaluate(el => el === document.activeElement)).toBe(true)
    expect(await heading.count()).toBe(1)
    expect(await right.locator('[aria-current=true]').filter({ hasText: 'Expiring Soon' }).count()).toBe(1)
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await idle.getByText('1 loan', { exact: true }).waitFor()
    await page.locator('[data-aikl="saved-searches"]').click()
    expect(await page.locator('.kl-saved-switcher-menu').getByText('Popular').count()).toBe(0)
    await checkSavedBadge(page)
    await page.keyboard.press('Escape')
    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="de"]').click()
    await page.locator('html[lang="de"]').waitFor()
    await idle.locator('.kl-home-row').nth(1).waitFor()
    await page.addStyleTag({ content: '.kl-search-idle *, .kl-saved-include-empty { font-size: 20px !important }' })
    for (const width of [800, 360, 320]) {
      await page.setViewportSize({ width, height: 620 })
      await measureReadyMade(page)
      await measureStart(page)
    }
    await page.addStyleTag({ content: '.saved-search-count, .kl-saved-switcher-menu .dropdown-item, .kl-saved-search-name { font-size: 20px !important }' })
    await page.locator('[data-aikl="saved-searches"]').click()
    await checkSavedBadge(page)
    await page.keyboard.press('Escape')
    await idle.locator('.kl-search-start button').click()
    await page.locator('.loan_list_item').first().waitFor()
    expect(await right.locator('.kl-home-row-action').count()).toBe(2)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('[data-aikl="nav-saved"]').click()
    const include = page.locator('.kl-saved-include-empty')
    await include.waitFor()
    expect(await page.locator('.saved-search-count').count()).toBe(2)
    for (const width of [1440, 360]) {
      await page.setViewportSize({ width, height: 740 })
      await checkSavedBadge(page)
      const size = await include.evaluate(label => {
        const input = label.querySelector('input')!.getBoundingClientRect()
        const text = label.querySelector('span')!.getBoundingClientRect()
        const css = getComputedStyle(label)
        return [text.left - input.right, parseFloat(css.paddingLeft), label.clientHeight, label.scrollWidth - label.clientWidth]
      })
      expect(size[0]).toBeGreaterThanOrEqual(6)
      expect(size[1]).toBe(8)
      expect(size[2]).toBeGreaterThanOrEqual(44)
      expect(size[3]).toBe(0)
    }
    await include.click()
    expect(await page.locator('.saved-search-count').allTextContents()).toContain('0')
  } finally {
    await browser.close()
  }
}, 30000)

async function measureOptions(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const rows = await page.locator('.kl-search-options .form-check').evaluateAll(checks => checks.map(row => {
    const box = row.getBoundingClientRect()
    const input = row.querySelector('input')!.getBoundingClientRect()
    const label = row.querySelector('label')!
    const range = document.createRange()
    range.selectNodeContents(label.querySelector('span') ?? label)
    const text = range.getBoundingClientRect()
    const help = label.querySelector('.form-text')?.getBoundingClientRect()
    const next = row.nextElementSibling?.getBoundingClientRect()
    const padding = parseFloat(getComputedStyle(label).paddingTop)
    return {
      gap: text.left - input.right, inset: input.left - box.left, padding,
      id: row.querySelector('input')!.id,
      helpGap: help && help.top - text.bottom,
      nextGap: next && next.top - box.bottom,
      right: box.right - Math.max(text.right, help?.right ?? 0), target: label.getBoundingClientRect().height,
      overflow: label.scrollWidth - label.clientWidth,
    }
  }))
  expect(rows.map(row => row.id)).toEqual(['kl-compare-loans', 'kl-show-all-loans', 'kl-show-rss-tab'])
  for (const row of rows) {
    expect(row.gap).toBeGreaterThanOrEqual(6)
    if (row.id !== 'kl-show-all-loans') expect(row.helpGap).toBeGreaterThanOrEqual(6)
    if (row.nextGap != null) expect(row.nextGap).toBeGreaterThanOrEqual(6)
    expect(row.overflow).toBeLessThanOrEqual(1)
    expect(row.inset).toBeCloseTo(0)
    expect(row.padding).toBeGreaterThanOrEqual(6)
    expect(row.padding).toBeLessThanOrEqual(12)
    expect(row.right).toBeGreaterThanOrEqual(-0.5)
    expect(row.target).toBeGreaterThanOrEqual(44)
  }
}

async function measureComparison(page: Page, count: number) {
  const rows = await page.locator('.kl-compare-bar button').evaluateAll(measureControlSpacing)
  expect(rows).toHaveLength(count)
  // The buttons deliberately share the width of the results column.
  expect(controlSpacingErrors(rows, { stretch: true })).toEqual([])
  const bar = await page.locator('.kl-compare-bar').boundingBox()
  for (const row of rows) {
    expect(row.box.left).toBeGreaterThanOrEqual(bar!.x)
    expect(row.box.right).toBeLessThanOrEqual(bar!.x + bar!.width)
    const peer = rows.find(other => other.box.top === row.box.top && other !== row)
    if (peer) expect(peer.box.bottom).toEqual(row.box.bottom)
  }
  const checks = await page.locator('.kl-choice-toggle').evaluateAll(labels => labels.map(label => {
    const box = label.getBoundingClientRect()
    const input = label.querySelector('input')!.getBoundingClientRect()
    // Basic places Compare below the caption. Detailed places it beside the details.
    const caption = label.parentElement!.querySelector('.kl-result-caption strong')
    const gap = caption
      ? box.top - caption.getBoundingClientRect().bottom
      : box.left - label.parentElement!.querySelector('.details')!.getBoundingClientRect().right
    return [box.width, box.height, gap, input.left - box.left, box.right - input.right]
  }))
  expect(checks).toHaveLength(3)
  for (const [width, height, gap, left, right] of checks) {
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
    expect(gap).toBeGreaterThanOrEqual(6)
    expect(left).toBeCloseTo(right)
  }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('starts with Simple, waits for a filter and remembers the Advanced search choices', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'en-US' })
    await loadApp(page)
    const results = page.locator('.results-col')
    const loans = results.locator('.loan_list_item')
    const compare = page.locator('#kl-compare-loans')
    const showAll = page.locator('#kl-show-all-loans')
    async function navigate(to: 'search' | 'options') {
      const link = page.locator('[data-aikl="nav-' + to + '"]')
      if (!await link.isVisible()) await page.locator('[aria-controls="kl-navbar-nav"]').click()
      await link.click()
      await page.locator(to === 'search' ? '.kl-layout-options' : '#kl-compare-loans').waitFor()
    }
    const search = () => navigate('search')
    const options = () => navigate('options')
    const controls = results.locator('.kl-compare-bar, .kl-choice-toggle')
    const browse = results.getByRole('button', { name: 'Show all loans', exact: true })
    expect(await page.getByRole('radio', { name: 'Simple' }).isChecked()).toBe(true)
    expect(await browse.isVisible()).toBe(true)
    await measureStart(page)
    expect(await results.locator('.loan_list_container, .no-results-help, .loan-count-bar, [data-aikl="bulk-add"]').count()).toBe(0)
    await page.locator('[data-aikl="crit-sector"] input[role="combobox"]').fill('Agriculture')
    await page.locator('.Select__option').filter({ hasText: 'Agriculture' }).first().click()
    await loans.first().waitFor()
    expect(await loans.count()).toBe(1)
    expect(await controls.count()).toBe(0)
    await page.getByRole('button', { name: 'Remove Sector: Agriculture' }).click()
    await loans.first().waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await loans.first().waitFor()
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await loans.first().waitFor({ state: 'detached' })
    expect(await results.locator('.no-results-help, .loan-count-bar').count()).toBe(0)
    await options()
    expect(await compare.isChecked()).toBe(false)
    expect(await showAll.isChecked()).toBe(false)
    await measureOptions(page)
    await search()
    await browse.click()
    await loans.nth(2).waitFor()
    expect(await browse.count()).toBe(0)
    expect(await results.evaluate(el => el.contains(document.activeElement))).toBe(true)
    expect(await controls.count()).toBe(0)
    await options()
    expect(await showAll.isChecked()).toBe(true)
    await compare.check()
    await page.reload()
    expect(await compare.isChecked()).toBe(true)
    expect(await showAll.isChecked()).toBe(true)
    await search()
    const checks = results.getByRole('checkbox')
    await checks.nth(2).waitFor()
    const modes = results.locator('.kl-result-modes button')
    await measureComparison(page, 2)
    await modes.nth(1).click()
    await measureComparison(page, 2)
    await results.getByRole('button', { name: 'Compare all' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
    await checks.nth(0).check()
    await checks.nth(1).check()
    await measureComparison(page, 3)
    await results.getByRole('button', { name: /Compare 2/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
    await results.getByRole('button', { name: 'Clear' }).click()
    expect(await results.locator('input:checked').count()).toBe(0)
    for (const [language, width] of [['de', 360], ['ja', 800]] as const) {
      await page.locator('.kl-language-menu button').first().click()
      await page.locator('.kl-language-menu-list [lang="' + language + '"]').click()
      await page.reload()
      await page.locator('html[lang="' + language + '"]').waitFor()
      await page.setViewportSize({ width, height: 900 })
      await page.addStyleTag({ content: '.kl-compare-bar button, .kl-search-options *, .kl-search-start, .kl-search-start button { font-size: 20px !important }' })
      await checks.nth(2).waitFor()
      await modes.first().click()
      await measureComparison(page, 2)
      await modes.nth(1).click()
      await measureComparison(page, 2)
      await checks.nth(0).check()
      await checks.nth(1).check()
      await measureComparison(page, 3)
      await results.locator('.kl-compare-bar button').last().click()
      await options()
      await compare.waitFor()
      await measureOptions(page)
      await showAll.uncheck()
      await search()
      await measureStart(page)
      await results.locator('.kl-search-start button').click()
      await loans.nth(2).waitFor()
      await page.setViewportSize({ width: 1400, height: 900 })
    }
    await options()
    await compare.uncheck()
    await showAll.uncheck()
    await search()
    await page.locator('.kl-search-start').waitFor()
    expect(await loans.count()).toBe(0)
    expect(await controls.count()).toBe(0)
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps Simple and Basic across visits until the lender chooses another layout', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const first = await browser.newPage({ locale: 'en-US' })
    await loadApp(first)
    await first.reload()
    await first.locator('.kl-layout-options input[value="simple"]:checked').waitFor()
    expect(await first.locator('.loan_list_container').count()).toBe(0)

    // Keep the real first visit's browser data, but start a separate visit two hours later.
    const storageState = await first.context().storageState()
    const visit = storageState.origins[0].localStorage.find(item => item.name === 'kl_visits')!
    const then = Date.now() - 2 * 60 * 60_000
    visit.value = JSON.stringify({ start: then, seen: then, previousEnd: null })
    const page = await browser.newPage({ locale: 'en-US', storageState })
    await loadApp(page)
    const layout = (name: string) => page.getByRole('radio', { name, exact: true })
    expect(await layout('Simple').isChecked()).toBe(true)
    await page.locator('.loan_list_item').nth(2).waitFor()
    const modes = page.getByRole('group', { name: 'Result layout' })
    expect(await modes.getByRole('button', { name: 'Basic' }).getAttribute('aria-pressed')).toBe('true')
    await page.locator('.loan_list_item [data-basic="true"]').first().waitFor()
    await startNewVisitsOnNavigation(page)
    await page.reload()
    await page.locator('.loan_list_item [data-basic="true"]').first().waitFor()
    expect(await layout('Simple').isChecked()).toBe(true)
    await layout('All criteria').check()
    await modes.getByRole('button', { name: 'Detailed' }).click()
    await page.reload()
    await page.locator('.loan_list_item .loan-name').first().waitFor()
    expect(await layout('All criteria').isChecked()).toBe(true)
    expect(await modes.getByRole('button', { name: 'Detailed' }).getAttribute('aria-pressed')).toBe('true')
    await modes.getByRole('button', { name: 'Basic' }).click()
    await page.reload()
    await page.locator('.loan_list_item [data-basic="true"]').first().waitFor()
    expect(await modes.getByRole('button', { name: 'Basic' }).getAttribute('aria-pressed')).toBe('true')
    expect(await page.locator('.kl-choice-toggle, .kl-compare-bar').count()).toBe(0)
    await page.goto('http://localhost/options')
    const all = page.locator('#kl-show-all-loans')
    expect(await all.isChecked()).toBe(true)
    await all.uncheck()
    await page.goto('http://localhost/search')
    await page.locator('.kl-layout-options input:checked').waitFor()
    expect(await layout('All criteria').isChecked()).toBe(true)
    expect(await page.getByRole('button', { name: 'Show all loans', exact: true }).isVisible()).toBe(true)
    expect(await page.locator('.loan_list_container').count()).toBe(0)
    await page.getByRole('button', { name: 'Customize layout' }).click()
    await page.getByRole('button', { name: 'Restore defaults' }).click()
    await page.getByRole('button', { name: 'Save layout' }).click()
    expect(await layout('Simple').isChecked()).toBe(true)
  } finally {
    await browser.close()
  }
}, 30000)
