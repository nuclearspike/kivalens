import { expect, it } from 'vitest'
import { chromium, type Locator } from 'playwright-core'
import { loadApp } from './loadSearchBuild'
import { recorded } from './upstream'

async function checkMenu(menu: Locator) {
  const layout = await menu.evaluate(el => {
    const options = [...el.querySelectorAll<HTMLElement>('.Select__option')]
    const note = el.querySelector('.kl-opt-detail')!.getBoundingClientRect()
    const bar = el.querySelector('.kl-opt-detail')!.previousElementSibling!.getBoundingClientRect()
    return {
      overflow: Math.max(...options.map(row => row.scrollWidth - row.clientWidth)),
      padding: Math.min(...options.flatMap(row => {
        const style = getComputedStyle(row)
        return [style.paddingLeft, style.paddingTop, style.paddingRight, style.paddingBottom].map(parseFloat)
      })),
      gap: Math.min(...options.map(row => {
        const label = row.querySelector('.kl-opt-bar > span')!.getBoundingClientRect()
        return row.querySelector('.kl-opt-count')!.getBoundingClientRect().left - label.right
      })),
      detailGap: note.top - bar.bottom,
      fits: note.left >= 0 && note.right <= innerWidth,
    }
  })
  expect(layout.overflow).toBeLessThanOrEqual(1)
  expect(layout.padding).toBeGreaterThanOrEqual(4)
  expect(layout.gap).toBeGreaterThanOrEqual(6)
  expect(layout.detailGap).toBeGreaterThanOrEqual(4)
  expect(layout.fits).toBe(true)
}

it.runIf(process.env.KL_TEST_BUILD === '1')('explains the gap in the MFI / Direct menu and predicts each result list', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    const [first] = recorded('kiva-search-page.json').loans!
    const [other] = recorded('kiva-loan-3283697.json').loans!
    const partners = [first, other].map(({ partner_id }) => ({
      id: Number(partner_id), name: 'Partner ' + partner_id, status: 'active', countries: [], start_date: '2010-01-01',
    }))
    await loadApp(page, { partners, extraLoans: [other] })
    const partner = page.getByRole('tab', { name: 'Partner', exact: true })
    const open = () => page.locator('[data-aikl="crit-direct"]').getByRole('combobox').click()
    const menu = page.locator('.kl-filter-menu .Select__menu')
    const option = (name: string) => menu.getByRole('option', { name: new RegExp('^' + name) })
    const listSize = (count: number) => page.waitForFunction(n => document.querySelectorAll('.loan_list_item').length === n, count)

    // A search with no partner filters: every recorded loan has a field partner.
    await page.locator('.kl-search-start button').click()
    await listSize(4)
    await partner.click()
    await open()
    expect(await menu.locator('.kl-opt-count').allTextContents()).toEqual(['4', '4', '0'])
    expect(await menu.locator('.kl-opt-detail').count()).toBe(0)
    await page.keyboard.press('Escape')

    // Restore an MFI search with a single partner, then switch to Both.
    await page.evaluate(id => {
      const saved = JSON.parse(localStorage.getItem('kivalens-criteria')!)
      saved.state.lastKnown.partner = { direct: 'mfi', partners: String(id) }
      localStorage.setItem('kivalens-criteria', JSON.stringify(saved))
    }, other.partner_id)
    await page.reload()
    await listSize(1)
    await partner.click()
    await open()
    await option('Both').click()
    await listSize(4)
    await open()
    expect(await option('MFI Only').innerText()).toContain('Partner filters exclude 3 of 4.')
    expect(await menu.locator('.kl-opt-count').allTextContents()).toEqual(['4', '1', '0'])
    await checkMenu(menu)
    await menu.getByRole('button', { name: 'ABC' }).click()
    expect(await option('Direct Only').locator('.kl-opt-count').innerText()).toBe('0')
    await option('Direct Only').click()
    await listSize(0)
    await open()
    await option('MFI Only').click()
    await listSize(1)
    expect(await page.locator('.loan_list_item').first().getAttribute('href')).toContain('/loans/' + other.id)

    await page.locator('.kl-language-menu button').first().click()
    await page.locator('.kl-language-menu-list [lang="de"]').click()
    await page.locator('html[lang="de"]').waitFor()
    await page.setViewportSize({ width: 320, height: 720 })
    await page.addStyleTag({ content: '.kl-filter-menu { --kl-filter-font: 20px }' })
    await open()
    const note = menu.locator('.kl-opt-detail')
    expect(await note.innerText()).toContain('Die Partnerfilter schließen 3 von 4 aus.')
    expect(await note.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(20)
    await checkMenu(menu)
    await page.keyboard.press('Escape')
    await listSize(1)
  } finally {
    await browser.close()
  }
}, 30000)
