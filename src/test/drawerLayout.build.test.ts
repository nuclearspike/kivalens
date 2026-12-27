import { expect, it } from 'vitest'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { criteriaToSearch } from '../../server/criteriaUrl.mjs'
import { loadApp, startNewVisitsOnNavigation } from './loadSearchBuild'
import { recorded } from './upstream'
import type { SavedSearch } from '../stores/criteriaStore'
import { defaultCard } from '../lib/resultLayout'
import { controlSpacingErrors, measureControlSpacing } from './ui-spacing.mjs'

async function openLoan(page: Page) {
  const [first, second] = recorded('kiva-search-page.json').loans!
  const partner = {
    id: Number(first.partner_id), name: 'Local partner', status: 'active', countries: [],
    image: first.image as { id: number }, start_date: '2010-01-01', currency_exchange_loss_rate: 1.25,
    loans_at_risk_rate: 3, profitability: 4, loans_posted: 207,
    social_performance_strengths: [{ id: 1, name: 'Anti-poverty', description: 'Example strength' }],
  }
  await loadApp(page, { loanDetails: true, partners: [partner] })
  const start = page.locator('.kl-search-start button')
  if (await start.isVisible()) await start.click()
  const loan = (id: number) => page.locator('.loan_list_item[href^="/loans/' + id + '"]')
  await loan(first.id).click()
  const drawer = page.locator('.kl-loan-drawer')
  await drawer.locator('.kl-facts').waitFor()
  return { drawer, current: loan(first.id), next: loan(second.id) }
}

it.runIf(process.env.KL_TEST_BUILD === '1')('preserves implicit Detailed views across upgrades without forcing other views to change', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    // These browsers used each release's defaults without selecting a layout.
    for (const [at, criteria, cards, tabs, firstReturn] of [
      ['2026-12-25T12:00Z', 'all', 'Detailed', 'Detailed', false],
      ['2026-12-26T09:00Z', 'simple', 'Detailed', 'Detailed', false],
      ['2026-12-26T15:00Z', 'simple', 'Basic', 'Detailed', false],
      ['2026-12-26T23:00Z', 'simple', 'Basic', 'Basic', false],
      ['2026-12-25T12:00Z', 'all', 'Detailed', 'Detailed', true],
    ] as const) {
      const original = Date.parse(at)
      // v740 could save Simple on the first return after a Detailed-only release.
      const seen = firstReturn ? Date.parse('2026-12-26T23:15Z') : original
      const storage = [{ name: 'kl_visits', value: JSON.stringify({
        start: seen, seen, previousEnd: firstReturn ? original : null, firstReturn,
      }) }]
      if (firstReturn) storage.push({ name: 'kivalens-utils', value: JSON.stringify({ version: 1, state: { defaultLayout: 'simple' } }) })
      const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 },
        storageState: { cookies: [], origins: [{ origin: 'http://localhost', localStorage: storage }] },
      })
      await page.clock.setFixedTime(new Date('2026-12-27T12:00Z'))
      const { drawer } = await openLoan(page)
      const active = () => drawer.locator('.kl-drawer-modes [aria-pressed="true"]').getAttribute('aria-label')
      const card = () => page.locator('.kl-result-modes [aria-pressed="true"]').getAttribute('aria-label')
      expect(await card(), at).toBe(cards)
      expect(await active(), at).toBe(tabs)
      expect(await page.locator('.kl-layout-options input:checked').inputValue(), at).toBe(criteria)
      if (tabs === 'Detailed') await drawer.locator('.recharts-wrapper').waitFor()
      await drawer.locator('.kl-partner-tab button').click()
      expect(await active(), at).toBe(tabs)
      const profile = drawer.locator('.PartnerDetail .kl-drawer-content')
      expect((await profile.innerText()).includes('Profitability')).toBe(tabs === 'Detailed')
      expect(await page.evaluate(() => ['kl_result_layout_v1', 'kl_drawer_details_v1', 'kl_drawer_partner_v1']
        .map(key => localStorage.getItem(key)))).toEqual([null, null, null])
      if (tabs === 'Detailed') await drawer.getByRole('button', { name: 'Basic', exact: true }).click()
      await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
      await startNewVisitsOnNavigation(page)
      await page.reload()
      await profile.waitFor()
      expect(await active()).toBe('Basic')
      await drawer.locator('.kl-loan-tabs button').nth(1).click()
      expect(await active()).toBe(tabs)
      expect(await card()).toBe(cards)
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)

const otherCard = { name: 'Other', card: { ...defaultCard, height: 260 } }

async function openCustomLoan(browser: Browser, legacy: boolean, searches?: Record<string, SavedSearch>) {
  const card = {
    photo: 'none', columns: 1, height: 224,
    order: ['term', 'name', 'country', 'sector', 'needed', 'activity', 'use', 'amount', 'borrowers'],
    hidden: ['country', 'sector', 'activity', 'use', 'amount', 'borrowers'],
  }
  // The first criteria editor saved tabs without a choice. The first
  // card designer saved one unnamed card. Neither needs a new selection.
  // Cover both an established browser and a first return after Basic became the default.
  const prior = Date.parse(legacy ? '2026-12-26T22:40Z' : '2026-12-26T23:00Z')
  const saved = {
    kl_criteria_layout_v1: {
      choice: legacy ? undefined : 'custom',
      loan: legacy
        ? { order: ['tags', 'sector', 'country_code'], hidden: ['sector'] }
        : { order: ['tags', 'region', 'sector', 'country_code'], hidden: ['sector', 'region'] },
      partner: { order: ['partners', 'direct'], hidden: legacy ? ['partner_risk_rating', 'region'] : ['partner_risk_rating'] },
      portfolio: { order: ['pb_partner', 'pb_country'], hidden: ['pb_region'] },
    },
    kl_result_layout_v1: legacy ? { mode: 'custom', custom: card } : {
      mode: 'custom', selected: 'Daily', layouts: [otherCard, { name: 'Daily', card }],
    },
    kl_drawer_details_v1: { mode: 'custom', custom: {
      sections: { order: ['repayments', 'facts'], hidden: ['progress', 'purpose', 'story'] },
      repayments: { order: ['final', 'interval'], hidden: ['graph', 'back50', 'back75'] },
      facts: { order: ['funded', 'amount', 'tags'], hidden: ['tags', 'borrowers'] },
    } },
    kl_drawer_partner_v1: { mode: 'custom', custom: {
      sections: { order: ['profile', 'identity'], hidden: ['available', 'research', 'social', 'sectors', 'photo'] },
      profile: { order: ['currency_ex_loss', 'start_date'], hidden: ['rating', 'status', 'countries', 'delinquency',
        'loans_risk_rate', 'default_rate_percent', 'total_raised', 'loans', 'portfolio_yield', 'profitability',
        'charges_fees_interest', 'website'] },
    } },
  }
  const layouts = Object.entries(saved).map(([name, data]) => ({ name, value: JSON.stringify(data) }))
  const visit = { name: 'kl_visits', value: JSON.stringify({
    start: prior, seen: prior, previousEnd: legacy ? prior - 7_200_000 : null,
  }) }
  const storage = [visit, ...layouts]
  if (searches) storage.push({ name: 'all_criteria', value: JSON.stringify(searches) })
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 },
    storageState: { cookies: [], origins: [{ origin: 'http://localhost', localStorage: storage }] },
  })
  await page.clock.setFixedTime(new Date('2026-12-27T12:00Z'))
  const records = () => page.evaluate(() => ({
    cards: localStorage.getItem('kl_result_layout_v1'),
    details: localStorage.getItem('kl_drawer_details_v1'),
    partner: localStorage.getItem('kl_drawer_partner_v1'),
  }))
  const stored = () => page.evaluate(keys => keys.map(key => localStorage.getItem(key)), Object.keys(saved))
  return { page, saved, layouts, stored, records, ...await openLoan(page) }
}

async function checkCustomCards(page: Page) {
  expect(await page.locator('.kl-result-modes [aria-pressed="true"]').getAttribute('aria-label')).toBe('Custom')
  expect(await page.locator('.loan_list_item').first().locator('[data-detail]')
    .evaluateAll(rows => rows.map(row => row.getAttribute('data-detail')))).toEqual(['term', 'name', 'needed'])
}

async function checkCustomDrawer(drawer: Locator) {
  const sections = () => drawer.locator('[data-section]').evaluateAll(rows => rows.map(row => row.getAttribute('data-section')))
  const tabMode = () => drawer.locator('.kl-drawer-modes [aria-pressed="true"]').getAttribute('aria-label')
  await drawer.locator('[data-section="repayments"] b').first().waitFor()
  expect(await tabMode()).toBe('Custom')
  expect(await sections()).toEqual(['repayments', 'facts'])
  expect(await drawer.locator('[data-section="repayments"] span').allTextContents()).toEqual(['Final:', 'Interval:'])
  expect(await drawer.locator('.recharts-wrapper').count()).toBe(0)
  const facts = await drawer.locator('.kl-facts .detail-label').allTextContents()
  expect(facts.slice(0, 2)).toEqual(['Funded', 'Amount'])
  expect(facts).not.toContain('Tags')
  await drawer.locator('.kl-partner-tab button').click()
  await drawer.locator('.PartnerDetail dt').first().waitFor()
  expect(await tabMode()).toBe('Custom')
  expect(await sections()).toEqual(['profile', 'identity'])
  expect(await drawer.locator('.PartnerDetail dt').allTextContents()).toEqual(['Currency exchange loss rate', 'Start Date'])
  await drawer.locator('.kl-loan-tabs button').nth(1).click()
}

async function checkCustomViews(page: Page, drawer: Locator, sectorActive = false) {
  expect(await page.locator('.kl-layout-options input:checked').inputValue()).toBe('custom')
  for (const [tab, first, hidden] of [
    // A saved search can reveal a hidden field while its filter is active.
    ['Borrower', sectorActive ? ['tags', 'sector', 'country_code'] : ['tags', 'country_code'],
      sectorActive ? ['region'] : ['region', 'sector']],
    ['Partner', ['partners', 'direct'], ['partner_risk_rating']],
    ['Your Portfolio', ['pb_partner', 'pb_country'], ['pb_region']],
  ] as const) {
    await page.locator('.kl-layout-shell').getByRole('tab', { name: tab, exact: true }).click()
    const fields = await page.locator('.kl-criterion-rows [data-aikl^="crit-"]:visible')
      .evaluateAll(rows => rows.map(row => row.getAttribute('data-aikl')?.slice(5)))
    expect(fields.slice(0, first.length), tab).toEqual(first)
    for (const key of hidden) expect(fields, tab).not.toContain(key)
  }
  await checkCustomCards(page)
  await checkCustomDrawer(drawer)
}

it.runIf(process.env.KL_TEST_BUILD === '1')('a shared search link replaces filters without changing saved layouts', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const searches = { 'Tech loans': { loan: { tags: '#Technology' }, partner: {}, portfolio: {} } }
    const link = 'http://localhost/search' + criteriaToSearch({
      loan: { sector: 'Agriculture', country_code: 'PH' }, partner: {}, portfolio: {},
    })
    for (const legacy of [true, false]) {
      const { page, drawer, current, next, layouts, stored } = await openCustomLoan(browser, legacy, searches)
      const original = layouts.map(layout => layout.value)
      const savedSearches = () => page.evaluate(() => JSON.parse(localStorage.getItem('kivalens-criteria')!).state.savedSearches)
      await page.locator('[data-aikl="saved-searches"]').click()
      await page.locator('.kl-saved-switcher-menu').getByText('Tech loans', { exact: true }).click()
      await expect.poll(() => page.locator('.results-col .loan_list_item').count()).toBe(1)
      await next.waitFor()
      const before = await savedSearches()
      expect(await stored()).toEqual(original)

      const check = async (shared: boolean) => {
        const match = shared ? current : next
        await match.waitFor()
        expect(await page.locator('.results-col .loan_list_item').count()).toBe(1)
        await page.locator('.kl-layout-shell').getByRole('tab', { name: 'Borrower', exact: true }).click()
        const chips = (key: string) => page.locator('[data-aikl="crit-' + key + '"] .Select__multi-value').allTextContents()
        expect(await chips('sector')).toEqual(shared ? ['Agriculture'] : [])
        expect(await chips('country_code')).toEqual(shared ? ['Philippines'] : [])
        expect(await chips('tags')).toEqual(shared ? [] : ['#Technology'])
        expect(await stored()).toEqual(original)
        expect(await savedSearches()).toEqual(before)
        await match.click()
        await checkCustomViews(page, drawer, shared)
        expect(await stored()).toEqual(original)
      }

      await page.goto(link)
      const back = page.getByRole('button', { name: 'Back to the search you had' })
      await back.waitFor()
      await check(true)
      // Cover both choices, then revisit without a query to check the browser's own state.
      if (legacy) {
        await drawer.locator('.kl-loan-close').click()
        await drawer.waitFor({ state: 'hidden' })
        await back.click()
        await check(false)
      }
      await startNewVisitsOnNavigation(page)
      await page.goto('http://localhost/search')
      await check(!legacy)
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('switching saved searches replaces filters without changing saved layouts', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const searches = {
      'Farm loans': { loan: { sector: 'Agriculture' }, partner: {}, portfolio: {} },
      'Tech loans': { loan: { tags: '#Technology' }, partner: {}, portfolio: {} },
    }
    for (const legacy of [true, false]) {
      const { page, drawer, current, next, layouts, stored } = await openCustomLoan(browser, legacy, searches)
      const original = layouts.map(layout => layout.value)
      const switcher = page.locator('[data-aikl="saved-searches"]')
      const select = async (name: keyof typeof searches) => {
        await switcher.click()
        await page.locator('.kl-saved-switcher-menu').getByText(name, { exact: true }).click()
        const match = name === 'Farm loans' ? current : next
        await match.waitFor()
        await expect.poll(() => page.locator('.results-col .loan_list_item').count()).toBe(1)
        expect(await switcher.innerText()).toContain(name)
        expect(await stored()).toEqual(original)
      }
      const check = async (name: keyof typeof searches) => {
        const farm = name === 'Farm loans'
        await checkCustomViews(page, drawer, farm)
        await page.locator('.kl-layout-shell').getByRole('tab', { name: 'Borrower', exact: true }).click()
        const chip = (key: string) => page.locator('[data-aikl="crit-' + key + '"] .Select__multi-value')
        expect(await chip('sector').allTextContents()).toEqual(farm ? ['Agriculture'] : [])
        expect(await chip('tags').allTextContents()).toEqual(farm ? [] : ['#Technology'])
        expect(await stored()).toEqual(original)
      }
      expect(await stored()).toEqual(original)
      await select('Farm loans')
      await check('Farm loans')
      await select('Tech loans')
      await next.click()
      await check('Tech loans')
      await select('Farm loans')
      await current.click()
      await check('Farm loans')

      await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
      await startNewVisitsOnNavigation(page)
      await page.reload()
      await drawer.locator('.kl-facts').waitFor()
      await check('Farm loans')
      await select('Tech loans')
      await check('Tech loans')
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('search Reset clears filters without changing saved layouts', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const legacy of [true, false]) {
      const { page, drawer, current, layouts, stored } = await openCustomLoan(browser, legacy)
      const loans = page.locator('.results-col .loan_list_item')
      const initialCount = await loans.count()
      expect(initialCount).toBeGreaterThan(1)
      const select = async (key: string, value: string) => {
        const field = page.locator('[data-aikl="crit-' + key + '"]')
        await field.getByRole('combobox').fill(value)
        await page.locator('.Select__option').filter({ hasText: value }).first().click()
        await field.locator('.Select__multi-value').waitFor()
      }
      await select('country_code', 'Philippines')
      // A hidden field stays visible while it has an active filter.
      await page.locator('.kl-layout-more').click()
      await select('sector', 'Agriculture')
      await page.locator('.kl-layout-more').click()
      expect(await page.locator('[data-aikl="crit-sector"]').isVisible()).toBe(true)
      await expect.poll(() => loans.count()).toBe(1)
      expect(await current.isVisible()).toBe(true)
      const original = layouts.map(layout => layout.value)
      expect(await stored()).toEqual(original)

      await page.getByRole('button', { name: 'Reset', exact: true }).click()
      const check = async () => {
        await expect.poll(() => loans.count()).toBe(initialCount)
        expect(await page.locator('[data-aikl="crit-country_code"] .Select__multi-value').count()).toBe(0)
        expect(await stored()).toEqual(original)
        await checkCustomViews(page, drawer)
      }
      await check()
      await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
      await startNewVisitsOnNavigation(page)
      await page.reload()
      await drawer.locator('.kl-facts').waitFor()
      await check()
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('restores only criteria and preserves Custom cards, Details and Partner', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const legacy of [true, false]) {
      const { page, drawer, records } = await openCustomLoan(browser, legacy)
      const before = await records()
      const criteria = () => page.evaluate(() => localStorage.getItem('kl_criteria_layout_v1'))
      const original = await criteria()
      const choice = page.locator('.kl-layout-options input:checked')
      const dialog = page.locator('.kl-layout-dialog[open]')
      const restore = async () => {
        await page.locator('.kl-layout-shell > .kl-customize').click()
        const sector = dialog.locator('[data-field="sector"] input')
        expect(await sector.isChecked()).toBe(false)
        await dialog.getByRole('button', { name: 'Restore defaults' }).click()
        expect(await sector.isChecked()).toBe(true)
        expect(await criteria()).toBe(original)
        expect(await records()).toEqual(before)
      }
      await restore()
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      expect(await choice.inputValue()).toBe('custom')
      expect(await criteria()).toBe(original)
      expect(await records()).toEqual(before)
      await checkCustomCards(page)
      await checkCustomDrawer(drawer)

      await restore()
      await dialog.getByRole('button', { name: 'Save layout' }).click()
      const check = async () => {
        expect(await records()).toEqual(before)
        expect(await choice.inputValue()).toBe(legacy ? 'all' : 'simple')
        const rows = page.locator('.kl-criterion-rows')
        await rows.locator('[data-aikl="crit-sector"]').waitFor()
        expect(await rows.locator('[data-aikl="crit-country_code"]').isVisible()).toBe(legacy)
        await checkCustomCards(page)
        await checkCustomDrawer(drawer)
      }
      await check()
      await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
      await startNewVisitsOnNavigation(page)
      await page.reload()
      await drawer.locator('.kl-facts').waitFor()
      await check()
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('restores only the active loan card and preserves Custom Details and Partner', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const legacy of [true, false]) {
      const { page, drawer, records } = await openCustomLoan(browser, legacy)
      const before = await records()
      const designer = page.locator('.kl-card-designer')
      const card = page.locator('.loan_list_item').first()
      const fields = (container: Locator) => container.locator('[data-detail]')
        .evaluateAll(rows => rows.map(row => row.getAttribute('data-detail')))
      const defaults = ['name', 'country', 'sector', 'needed', 'term']
      const restore = async () => {
        await page.locator('.kl-result-modes').getByRole('button', { name: 'Custom', exact: true }).click()
        await designer.getByRole('button', { name: 'Restore defaults' }).click()
        expect(await fields(designer.locator('.kl-card-preview').first())).toEqual(defaults)
        expect(await records()).toEqual(before)
      }
      await restore()
      await designer.getByRole('button', { name: 'Cancel', exact: true }).click()
      expect(await fields(card)).toEqual(['term', 'name', 'needed'])
      expect(await records()).toEqual(before)
      await checkCustomDrawer(drawer)

      await restore()
      await designer.getByRole('button', { name: 'Save layout' }).click()
      const name = legacy ? 'My layout' : 'Daily'
      const reset = { name, card: defaultCard }
      const check = async () => {
        const after = await records()
        expect(after).toMatchObject({ details: before.details, partner: before.partner })
        expect(JSON.parse(after.cards!)).toEqual({
          mode: 'custom', selected: name, layouts: legacy ? [reset] : [otherCard, reset],
        })
        expect(await fields(card)).toEqual(defaults)
        await checkCustomDrawer(drawer)
      }
      await check()
      await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
      await startNewVisitsOnNavigation(page)
      await page.reload()
      await drawer.locator('.kl-facts').waitFor()
      await check()
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('restores only Details and preserves Custom loan cards and Partner', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const legacy of [true, false]) {
      const { page, drawer, records } = await openCustomLoan(browser, legacy)
      const dialog = page.locator('.kl-drawer-dialog[open]')
      const before = await records()
      const firstSection = drawer.locator('[data-section]').first()
      const graph = drawer.locator('.recharts-wrapper')
      await drawer.locator('[data-section="repayments"] b').first().waitFor()
      expect(await firstSection.getAttribute('data-section')).toBe('repayments')

      const restore = async () => {
        await drawer.locator('.kl-drawer-modes').getByRole('button', { name: 'Custom', exact: true }).click()
        await dialog.getByRole('button', { name: 'Restore defaults' }).click()
        expect(await dialog.locator('[data-field="progress"] input').isChecked()).toBe(true)
        expect(await dialog.locator('[data-field="graph"] input').isChecked()).toBe(legacy)
        expect(await records()).toEqual(before)
      }
      await restore()
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      expect(await records()).toEqual(before)
      expect(await firstSection.getAttribute('data-section')).toBe('repayments')
      expect(await graph.count()).toBe(0)

      await restore()
      await dialog.getByRole('button', { name: 'Save layout' }).click()
      const restored = (await records()).details
      expect(restored).not.toBeNull()
      expect(restored).not.toBe(before.details)
      const check = async () => {
        await drawer.locator('[data-section="repayments"] b').first().waitFor()
        expect(await records()).toEqual({ ...before, details: restored })
        expect(await firstSection.getAttribute('data-section')).toBe('progress')
        // Restore the graph only for the browser that started in Detailed.
        if (legacy) await graph.waitFor()
        else expect(await graph.count()).toBe(0)
        await checkCustomCards(page)
        await drawer.locator('.kl-partner-tab button').click()
        await drawer.locator('.PartnerDetail dt').first().waitFor()
        expect(await firstSection.getAttribute('data-section')).toBe('profile')
        expect(await drawer.locator('.PartnerDetail dt').allTextContents()).toEqual(['Currency exchange loss rate', 'Start Date'])
        await drawer.locator('.kl-loan-tabs button').nth(1).click()
      }
      await check()
      await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
      await startNewVisitsOnNavigation(page)
      await page.reload()
      await check()
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps saved Custom layouts, order and hidden items across upgrades, visits and preset changes', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const legacy of [true, false]) {
      const { page, drawer, current, saved, layouts, stored } = await openCustomLoan(browser, legacy)
      const tabMode = () => drawer.locator('.kl-drawer-modes [aria-pressed="true"]').getAttribute('aria-label')
      const check = () => checkCustomViews(page, drawer)
      const reload = async () => {
        await page.reload()
        await drawer.locator('.kl-facts').waitFor()
      }
      await check()
      expect(await stored()).toEqual(layouts.map(layout => layout.value))
      await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
      await startNewVisitsOnNavigation(page)
      await reload()
      await check()
      expect(await stored()).toEqual(layouts.map(layout => layout.value))

      // Use the preset buttons, never the editor's Restore defaults action.
      const choose = async (mode: 'Basic' | 'Detailed' | 'Custom') => {
        const cardButton = page.locator('.kl-result-modes').getByRole('button', { name: mode, exact: true })
        const tab = drawer.locator('.kl-drawer-modes').getByRole('button', { name: mode, exact: true })
        await cardButton.click()
        expect(await cardButton.getAttribute('aria-pressed')).toBe('true')
        await tab.click()
        expect(await tabMode()).toBe(mode)
        await drawer.locator('.kl-partner-tab button').click()
        await tab.click()
        expect(await tabMode()).toBe(mode)
        await drawer.locator('.kl-loan-tabs button').nth(1).click()
        await drawer.locator('.kl-loan-close').click()
        const choice = { Basic: 'simple', Detailed: 'all', Custom: 'custom' }[mode]
        await page.locator('.kl-layout-options input[value="' + choice + '"]').check()
        await current.click()
        await drawer.locator('.kl-facts').waitFor()
      }
      // Across the two formats, return from each preset both immediately and on a later visit.
      const presetAcrossVisits = legacy ? 'Detailed' : 'Basic'
      for (const preset of ['Basic', 'Detailed'] as const) {
        await choose(preset)
        if (preset === presetAcrossVisits) await reload()
        await choose('Custom')
        await check()
        // The first change upgrades the old single-card and criteria formats.
        // Named layouts, including inactive cards and unavailable fields, stay intact.
        if (!legacy) expect((await stored()).map(value => JSON.parse(value!))).toEqual(Object.values(saved))
      }
      await reload()
      await check()
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('starts new lenders in Basic and remembers explicit choices on each tab', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    const { drawer, next } = await openLoan(page)
    const mode = (name: string) => drawer.locator('.kl-drawer-modes').getByRole('button', { name, exact: true })
    const details = drawer.locator('.kl-loan-tabs button').nth(1)
    const partner = drawer.locator('.kl-partner-tab button')
    const graph = drawer.locator('.recharts-wrapper')
    expect(await page.locator('.kl-layout-options input:checked').inputValue()).toBe('simple')
    expect(await page.locator('.kl-result-modes [aria-pressed="true"]').getAttribute('aria-label')).toBe('Basic')
    expect(await mode('Basic').getAttribute('aria-pressed')).toBe('true')
    expect(await graph.count()).toBe(0)
    await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
    await startNewVisitsOnNavigation(page)
    await page.reload()
    await drawer.locator('.kl-facts').waitFor()
    expect(await mode('Basic').getAttribute('aria-pressed')).toBe('true')
    expect(await graph.count()).toBe(0)
    await partner.click()
    expect(await mode('Basic').getAttribute('aria-pressed')).toBe('true')
    await details.click()
    await mode('Custom').click()
    const dialog = page.locator('.kl-drawer-dialog[open]')
    const graphChoice = dialog.locator('[data-field="graph"] input')
    expect(await graphChoice.isChecked()).toBe(false)
    await graphChoice.check()
    await dialog.getByRole('button', { name: 'Restore defaults' }).click()
    expect(await graphChoice.isChecked()).toBe(false)
    await page.keyboard.press('Escape')
    expect(await mode('Basic').getAttribute('aria-pressed')).toBe('true')
    await mode('Detailed').click()
    await graph.waitFor()
    await partner.click()
    expect(await mode('Basic').getAttribute('aria-pressed')).toBe('true')
    expect(await drawer.locator('.PartnerDetail').innerText()).not.toContain('Profitability')
    // Selecting the current default is also a choice for the next visit.
    await mode('Basic').click()
    await next.click()
    expect(await mode('Basic').getAttribute('aria-pressed')).toBe('true')
    await details.click()
    await graph.waitFor()
    await page.reload()
    await graph.waitFor()
    expect(await mode('Detailed').getAttribute('aria-pressed')).toBe('true')

    // A Detailed choice in the drawer must not change the cards or the other tab.
    expect(await page.locator('.kl-result-modes [aria-pressed="true"]').getAttribute('aria-label')).toBe('Basic')
    await partner.click()
    expect(await mode('Basic').getAttribute('aria-pressed')).toBe('true')
    await mode('Detailed').click()
    await page.reload()
    expect(await mode('Detailed').getAttribute('aria-pressed')).toBe('true')
    expect(await drawer.locator('.PartnerDetail').innerText()).toContain('Profitability')
  } finally {
    await browser.close()
  }
}, 30000)

async function selectOnlyExchangeLoss(dialog: Locator) {
  const sections = dialog.locator('[data-group="drawer-sections"]')
  const profile = dialog.locator('[data-group="drawer-profile"]')
  await sections.getByRole('checkbox', { name: 'Select All' }).uncheck()
  expect(await dialog.getByRole('button', { name: 'Save layout' }).isDisabled()).toBe(true)
  await sections.locator('[data-field="profile"] input').check()
  await profile.getByRole('checkbox', { name: 'Select All' }).uncheck()
  await profile.locator('[data-field="currency_ex_loss"] input').check()
}

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps Basic cards, Detailed loan details and a Custom partner independent', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    const { drawer, next } = await openLoan(page)
    const cards = page.locator('.kl-result-modes')
    const modes = drawer.locator('.kl-drawer-modes')
    const details = drawer.locator('.kl-loan-tabs button').nth(1)
    const partner = drawer.locator('.kl-partner-tab button')
    const choose = (group: Locator, name: string) => group.getByRole('button', { name, exact: true }).click()
    const saved = () => page.evaluate(() => ({
      cards: JSON.parse(localStorage.getItem('kl_result_layout_v1')!),
      details: JSON.parse(localStorage.getItem('kl_drawer_details_v1')!),
      partner: JSON.parse(localStorage.getItem('kl_drawer_partner_v1')!),
    }))

    await choose(cards, 'Basic')
    await choose(modes, 'Detailed')
    await partner.click()
    const partnerFields = drawer.locator('.PartnerDetail dt')
    await partnerFields.first().waitFor()
    const defaultFields = await partnerFields.allTextContents()
    expect(defaultFields.length).toBeGreaterThan(1)
    await choose(modes, 'Detailed')
    await choose(modes, 'Custom')
    const dialog = page.locator('.kl-drawer-dialog[open]')
    await selectOnlyExchangeLoss(dialog)
    await dialog.getByRole('button', { name: 'Save layout' }).click()
    const original = await saved()
    expect(original).toMatchObject({ cards: { mode: 'basic' }, details: { mode: 'detailed' }, partner: { mode: 'custom' } })

    const checkViews = async (design = original.partner, fields = ['Currency exchange loss rate']) => {
      expect(await cards.locator('[aria-pressed="true"]').getAttribute('aria-label')).toBe('Basic')
      await page.locator('.loan_list_item [data-basic="true"]').first().waitFor()
      await details.click()
      expect(await modes.locator('[aria-pressed="true"]').getAttribute('aria-label')).toBe('Detailed')
      await drawer.locator('.recharts-wrapper').waitFor()
      await partner.click()
      expect(await modes.locator('[aria-pressed="true"]').getAttribute('aria-label')).toBe('Custom')
      expect(await partnerFields.allTextContents()).toEqual(fields)
      expect(await saved()).toEqual({ ...original, partner: design })
    }
    await checkViews()
    await next.click()
    await checkViews()
    await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
    await startNewVisitsOnNavigation(page)
    await page.reload()
    await checkViews()

    // Each selection must leave the other two records and the saved design intact.
    await choose(cards, 'Detailed')
    expect(await saved()).toEqual({ ...original, cards: { mode: 'detailed' } })
    await choose(cards, 'Basic')
    await choose(modes, 'Basic')
    expect(await saved()).toEqual({ ...original, partner: { ...original.partner, mode: 'basic' } })
    await choose(modes, 'Custom')
    await details.click()
    await choose(modes, 'Basic')
    expect(await saved()).toEqual({ ...original, details: { mode: 'basic' } })
    await choose(modes, 'Detailed')
    await page.reload()
    await checkViews()

    // Restore defaults edits only the Partner draft until the lender saves it.
    const restorePartner = async () => {
      await choose(modes, 'Custom')
      await choose(dialog, 'Restore defaults')
      expect(await dialog.locator('[data-field="identity"] input').isChecked()).toBe(true)
      expect(await saved()).toEqual(original)
    }
    await restorePartner()
    await choose(dialog, 'Cancel')
    await checkViews()

    await restorePartner()
    await choose(dialog, 'Save layout')
    const restored = (await saved()).partner
    expect(restored).not.toEqual(original.partner)
    await checkViews(restored, defaultFields)
    await page.reload()
    await checkViews(restored, defaultFields)
  } finally {
    await browser.close()
  }
}, 30000)

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps each drawer tab’s layout across modes, loans and visits', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    const { drawer, next } = await openLoan(page)
    const modes = drawer.locator('.kl-drawer-modes')
    const mode = (name: string) => modes.getByRole('button', { name, exact: true })
    const dialog = page.locator('dialog[open]')
    const group = (name: string) => dialog.locator('[data-group="drawer-' + name + '"]')
    const box = (key: string, section = 'sections') => group(section).locator('[data-field="' + key + '"] input')
    const save = dialog.getByRole('button', { name: 'Save layout' })
    await mode('Detailed').click()
    await drawer.locator('.recharts-wrapper').waitFor()
    // Check the actual facts and spacing, including the amount fields, now
    // that one renderer owns all labels instead of separate blocks of JSX.
    const facts = await drawer.locator('.kl-facts > div').evaluateAll(rows => rows.map((el, i) => ({
      label: el.querySelector('.detail-label')?.textContent,
      margin: [getComputedStyle(el).marginTop, getComputedStyle(el).marginBottom],
      gap: i ? el.getBoundingClientRect().top - rows[i - 1].getBoundingClientRect().bottom : undefined,
    })))
    expect(facts.length).toBeGreaterThanOrEqual(12)
    for (const { label, margin, gap } of facts) {
      expect(label).toBeTruthy()
      expect(margin).toEqual(['0px', '0px'])
      if (gap !== undefined) expect(gap).toBeCloseTo(6, 0)
    }
    expect(await mode('Detailed').getAttribute('aria-pressed')).toBe('true')
    await mode('Basic').click()
    expect(await drawer.locator('.recharts-wrapper').count()).toBe(0)
    await mode('Detailed').click()
    await mode('Custom').click()
    await box('graph', 'repayments').uncheck()
    await box('repayments').uncheck()
    expect(await group('repayments').count()).toBe(0)
    await box('repayments').check()
    expect(await box('graph', 'repayments').isChecked()).toBe(false)
    await group('sections').locator('[data-field="repayments"] button').press('Home')
    await group('repayments').locator('[data-field="final"] button').press('Home')
    await save.click()
    expect(await mode('Custom').evaluate(el => el === document.activeElement)).toBe(true)
    expect(await drawer.locator('.recharts-wrapper').count()).toBe(0)
    expect(await drawer.locator('[data-section]').first().getAttribute('data-section')).toBe('repayments')
    expect(await drawer.locator('[data-section="repayments"]').innerText()).toMatch(/^Final/)
    await drawer.locator('.kl-partner-tab button').click()
    await mode('Detailed').click()
    expect(await mode('Detailed').getAttribute('aria-pressed')).toBe('true')
    const profile = drawer.locator('.PartnerDetail .kl-drawer-content')
    expect(await profile.innerText()).toContain('Profitability')
    await mode('Custom').click()
    await selectOnlyExchangeLoss(dialog)
    // A failed write leaves the same draft open for another attempt.
    await page.evaluate(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'kl_drawer_partner_v1') {
          Storage.prototype.setItem = write
          throw new DOMException('Storage full', 'QuotaExceededError')
        }
        write.call(this, key, value)
      }
    })
    await save.click()
    await dialog.getByRole('alert').waitFor()
    expect(await box('currency_ex_loss', 'profile').isChecked()).toBe(true)
    await save.click()
    const checkSingle = async () => {
      expect(await profile.locator('dt').allTextContents()).toEqual(['Currency exchange loss rate'])
      expect(await profile.locator('dd').innerText()).toContain('1.25')
      expect(await profile.locator('h2,h3,img,.kl-bars,button').count()).toBe(0)
    }
    await checkSingle()
    await mode('Detailed').click()
    expect(await profile.innerText()).toContain('Profitability')
    await mode('Custom').click()
    await checkSingle()
    await mode('Custom').click()
    await dialog.getByRole('button', { name: 'Restore defaults' }).click()
    await page.keyboard.press('Escape')
    await checkSingle()
    await next.click()
    await checkSingle()
    await page.route('http://localhost/loans/**', route => route.fulfill({ path: 'dist/index.html' }))
    await startNewVisitsOnNavigation(page)
    await page.reload()
    await profile.waitFor()
    await checkSingle()
    await drawer.locator('.kl-loan-tabs button').nth(1).click()
    await drawer.locator('[data-section="repayments"]').waitFor()
    expect(await drawer.locator('.recharts-wrapper').count()).toBe(0)
    await mode('Detailed').click()
    await drawer.locator('.recharts-wrapper').waitFor()
    await mode('Custom').click()
    expect(await drawer.locator('.recharts-wrapper').count()).toBe(0)
  } finally {
    await browser.close()
  }
}, 30000)

async function measureModes(drawer: Locator, labels: string[]) {
  const toolbar = drawer.locator('.kl-drawer-modes')
  const rows = await toolbar.getByRole('button').evaluateAll(measureControlSpacing)
  expect(rows.map(row => row.label)).toEqual(labels)
  const tabs = await drawer.locator('.kl-loan-tabs').evaluate(el => el.getBoundingClientRect().toJSON())
  const content = await drawer.locator('.kl-drawer-content').evaluate(el => el.getBoundingClientRect().toJSON())
  for (const row of rows) {
    row.neighbors.push(tabs, content)
    expect(row.box.top).toBe(rows[0].box.top)
    expect(row.box.bottom).toBe(rows[0].box.bottom)
  }
  expect(controlSpacingErrors(rows, { stretch: true })).toEqual([])
}

async function measureEditor(dialog: Locator) {
  const close = dialog.locator('.kl-drawer-close')
  const closeRows = await close.evaluateAll(measureControlSpacing)
  expect(closeRows).toHaveLength(1)
  const footer = await dialog.locator('.kl-layout-actions').evaluate(el => el.getBoundingClientRect().toJSON())
  closeRows[0].neighbors.push(footer)
  expect(controlSpacingErrors(closeRows)).toEqual([])
  const actions = await dialog.locator('.kl-layout-actions button').evaluateAll(measureControlSpacing)
  expect(actions).toHaveLength(3)
  expect(controlSpacingErrors(actions, { stretch: true })).toEqual([])
  const grips = await dialog.locator('.kl-layout-grip').evaluateAll(measureControlSpacing)
  expect(grips.length).toBeGreaterThan(20)
  expect(controlSpacingErrors(grips)).toEqual([])
  const boxes = await dialog.locator('label').evaluateAll(labels => labels.map(el => {
    const input = el.querySelector('input')!.getBoundingClientRect()
    const text = document.createRange()
    text.selectNodeContents(el.lastChild!)
    const box = el.getBoundingClientRect()
    return { gap: text.getBoundingClientRect().left - input.right, height: box.height, overflow: el.scrollWidth - el.clientWidth }
  }))
  expect(boxes.length).toBeGreaterThan(grips.length)
  for (const box of boxes) {
    expect(box.gap).toBeGreaterThanOrEqual(6)
    expect(box.height).toBeGreaterThanOrEqual(43)
    expect(box.overflow).toBeLessThanOrEqual(1)
  }
  expect(await dialog.evaluate(el => Math.max(...[el, ...el.querySelectorAll('.kl-layout-workspace,.kl-layout-columns,.kl-layout-actions,.kl-layout-editor,.kl-layout-list')]
    .map(node => node.scrollWidth - node.clientWidth)))).toBeLessThanOrEqual(1)
}

it.runIf(process.env.KL_TEST_BUILD === '1')('fits both editors on desktop and a narrow phone with larger German labels', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const compact of [false, true]) {
      const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } })
      const { drawer } = await openLoan(page)
      if (compact) {
        await drawer.getByRole('button', { name: 'Close', exact: true }).click()
        await page.locator('.kl-language-menu button').first().click()
        await page.locator('.kl-language-menu-list [lang="de"]').click()
        await page.locator('html[lang="de"]').waitFor()
        await page.setViewportSize({ width: 320, height: 740 })
        await page.addStyleTag({ content: '.kl-drawer-modes, .kl-drawer-dialog[open] { font-size: 20px }' })
        await page.locator('.loan_list_item').first().click()
      }
      const labels = compact ? ['Einfach', 'Detailliert', 'Eigene'] : ['Basic', 'Detailed', 'Custom']
      const custom = drawer.getByRole('button', { name: labels[2], exact: true })
      const dialog = page.locator('.kl-drawer-dialog[open]')
      for (const tab of [1, 2]) {
        await drawer.locator('.kl-loan-tabs button').nth(tab).click()
        await page.evaluate(() => document.fonts.ready)
        await measureModes(drawer, labels)
        expect(await drawer.locator('.kl-drawer-modes [aria-pressed="true"]').getAttribute('aria-label')).toBe(labels[0])
        await drawer.getByRole('button', { name: labels[1], exact: true }).click()
        await custom.click()
        await measureEditor(dialog)
        const sectionRows = dialog.locator('[data-group="drawer-sections"] li')
        const first = sectionRows.first()
        const key = await first.getAttribute('data-field')
        if (compact) {
          await first.locator('button').click()
          await first.locator('.kl-layout-steps button').last().click()
        } else {
          await first.locator('button').dragTo(sectionRows.nth(1), { targetPosition: { x: 20, y: 38 } })
        }
        expect(await sectionRows.nth(1).getAttribute('data-field')).toBe(key)
        if (tab === 1) {
          await dialog.getByRole('button', { name: compact ? 'Abbrechen' : 'Cancel' }).click()
        } else {
          const close = dialog.getByRole('button', { name: compact ? 'Schließen' : 'Close', exact: true })
          const position = await close.boundingBox()
          await dialog.locator('.kl-layout-workspace').evaluate(el => { el.scrollTop = el.scrollHeight })
          expect(await close.boundingBox()).toEqual(position)
          await close.click()
        }
        expect(await custom.evaluate(el => document.activeElement === el)).toBe(true)
        expect(await drawer.locator('.kl-drawer-modes [aria-pressed="true"]').getAttribute('aria-label')).toBe(labels[1])
      }
      await page.close()
    }
  } finally {
    await browser.close()
  }
}, 30000)
