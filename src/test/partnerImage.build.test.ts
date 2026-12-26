import { expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { loadApp } from './loadSearchBuild'
import { recorded } from './upstream'

it.runIf(process.env.KL_TEST_BUILD === '1')('keeps the partner photo and scroll position through consecutive loan checks', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 560 } })
    const [first, second, third] = recorded('kiva-search-page.json').loans!
    const [other] = recorded('kiva-loan-3283697.json').loans!
    expect([second.partner_id, third.partner_id]).toEqual([first.partner_id, first.partner_id])
    expect(other.partner_id).not.toBe(first.partner_id)

    // Use local photos for the app's partner cards. No browser request leaves the test.
    const partners = [first, other].map(({ partner_id, image }) => ({
      id: Number(partner_id), name: 'Partner ' + partner_id, status: 'active', countries: [],
      start_date: '2010-01-01', image: image as { id: number },
    }))
    await loadApp(page, { loanDetails: true, partners, extraLoans: [other] })
    await page.route('https://www.kiva.org/img/w800/**', route => {
      const same = route.request().url().endsWith('/' + partners[0].image.id + '.jpg')
      return route.fulfill({ path: 'public/images/mfi-game/' + (same ? 'branch' : 'district') + '.jpg' })
    })
    await page.locator('.kl-search-start button').click()
    const drawer = page.locator('.kl-loan-drawer')
    const loan = (id: number) => page.locator('.loan_list_item[href^="/loans/' + id + '"]')
    const header = (id: number) => drawer.locator('.kl-loan-header a[href$="/' + id + '"]')
    const checked = () => drawer.locator('.kl-loan-header .btn-success:enabled').waitFor()
    await loan(first.id).click()
    await checked()
    await drawer.locator('.kl-partner-tab button').click()
    await drawer.getByRole('button', { name: 'Detailed', exact: true }).click()
    const photo = drawer.locator('.PartnerDetail .KivaImage.loaded img')
    await photo.waitFor()
    await photo.evaluate(async el => {
      await (el as HTMLImageElement).decode()
      await Promise.all(el.getAnimations().map(animation => animation.finished))
    })
    const original = await photo.elementHandle()
    const scroll = await drawer.evaluate(el => { el.scrollTop = 100; return el.scrollTop })
    expect(scroll).toBeGreaterThan(0)
    const top = (await photo.boundingBox())!.y
    const changes = await photo.evaluateHandle(el => {
      const seen: string[] = []
      new MutationObserver(records => {
        for (const record of records) seen.push(record.attributeName ?? 'childList')
      }).observe(el.parentElement!, { subtree: true, childList: true, attributes: true })
      return seen
    })

    // Check both the pending and completed states. A cached image can still flash
    // if a fresh img element starts its opacity transition from zero.
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    await page.route('**/graphql*', async route => {
      await pending
      await route.fallback()
    }, { times: 1 })
    for (const next of [second, third]) {
      await loan(next.id).click()
      await header(next.id).waitFor()
      if (next === second) {
        try {
          expect(await drawer.locator('.kl-loan-header .btn-success').isDisabled()).toBe(true)
          expect(await photo.evaluate((el, old) => el === old, original)).toBe(true)
          expect(await drawer.evaluate(el => el.scrollTop)).toBe(scroll)
        } finally {
          finish()
        }
      }
      await checked()
      expect(await photo.evaluate((el, old) => el === old, original)).toBe(true)
      expect(await changes.jsonValue()).toEqual([])
      expect(await drawer.evaluate(el => el.scrollTop)).toBe(scroll)
      expect((await photo.boundingBox())!.y).toBeCloseTo(top, 0)
    }

    await loan(other.id).click()
    await header(other.id).waitFor()
    await checked()
    await expect.poll(() => photo.getAttribute('src')).toContain('/' + partners[1].image.id + '.jpg')
    expect(await drawer.locator('.PartnerDetail h2').textContent()).toContain(partners[1].name)
    expect(await drawer.evaluate(el => el.scrollTop)).toBe(0)

    // Borrower-specific tabs still show the new loan from the top.
    await drawer.locator('.kl-loan-tabs button').nth(1).click()
    await loan(first.id).click()
    await header(first.id).waitFor()
    await checked()
    expect(await drawer.evaluate(el => { el.scrollTop = 100; return el.scrollTop })).toBeGreaterThan(0)
    await loan(second.id).click()
    await header(second.id).waitFor()
    await checked()
    expect(await drawer.evaluate(el => el.scrollTop)).toBe(0)
    await drawer.locator('.kl-loan-tabs button').first().click()
    const borrower = drawer.locator('.fullsizeImage .KivaImage.loaded img')
    expect(await borrower.getAttribute('src')).toContain('/' + (second.image as { id: number }).id + '.jpg')
    await loan(third.id).click()
    await header(third.id).waitFor()
    await checked()
    expect(await borrower.getAttribute('src')).toContain('/' + (third.image as { id: number }).id + '.jpg')
  } finally {
    await browser.close()
  }
}, 30000)
