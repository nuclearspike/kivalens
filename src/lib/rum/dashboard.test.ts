// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { dashboardHtml, dashboardJs } from '../../../cloudflare/rum/src/dashboard'

const snapshot = {
  window: { from: '2026-12-14', to: '2026-12-15' },
  totals: { browsers: 4, searches: 5 }, daily: [], depth: [], events: [], pages: [], criteria: [],
  months: [], countries: [], devices: [], langs: [], landing: [],
  layouts: {
    browsers: 4, choices: { all: 1, default: 1, custom: 2 },
    fields: { sector: 1, tags: 2 }, added: { tags: 2 }, hidden: { sector: 1 },
    bases: { simple: 2 }, byBase: { simple: { fields: { sector: 1, tags: 2 }, added: { tags: 2 }, hidden: { sector: 1 } } },
  },
}

describe('the owner dashboard', () => {
  it('removes the report on Forget key and refuses a late response for the previous key', async () => {
    const doc = new DOMParser().parseFromString(dashboardHtml, 'text/html')
    const byId = (id: string) => doc.getElementById(id)!
    const request = vi.fn(async () => Response.json(snapshot))
    localStorage.setItem('kl_stats_key', 'local-test')
    const start = new Function('document', 'window', 'fetch', 'localStorage', dashboardJs())
    start(doc, new EventTarget(), request, localStorage)
    doc.dispatchEvent(new Event('DOMContentLoaded'))
    await vi.waitFor(() => expect(byId('report').textContent).toContain('2 of 4 browsers use My layout.'))
    expect(doc.querySelector('.layout-fields')?.textContent).toContain('Tag2 (100%)')
    let finish!: (r: Response) => void
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    doc.querySelector<HTMLButtonElement>('[data-period="7d"]')!.click()
    byId('forget').click()
    expect(localStorage.getItem('kl_stats_key')).toBeNull()
    expect(byId('report').childElementCount).toBe(0)
    finish(Response.json(snapshot))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(byId('report').hidden).toBe(true)
    expect(byId('report').childElementCount).toBe(0)
    expect(byId('keyform').hidden).toBe(false)
    localStorage.removeItem('kl_stats_view')
  })
})
