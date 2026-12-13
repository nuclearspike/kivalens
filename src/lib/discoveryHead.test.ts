// @vitest-environment jsdom
import { test, expect, vi } from 'vitest'
import { createElement } from 'react'
import { render, act } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { usePageMeta } from './usePageMeta'
vi.mock('../stores', () => ({
  useLoanStore: (select: (state: { getLoan: () => undefined; loanCount: number }) => unknown) =>
    select({ getLoan: () => undefined, loanCount: 0 }),
}))
vi.mock('../api/kiva', () => ({ getKivaLoans: () => null }))
vi.mock('../i18n', () => ({ useI18n: () => ({ t: (key: string) => key, locale: 'en' }) }))
import { pageMeta, applyPageMeta } from '../../server/pageMeta.mjs'
import { syncDiscoveryHead } from './discoveryHead'

test('the app navigation hook keeps its discovery links in step with the actual route', () => {
  let navigate: ReturnType<typeof useNavigate>
  function Head() { usePageMeta(); navigate = useNavigate(); return null }
  document.head.innerHTML = applyPageMeta('<title>test</title>', pageMeta({ pathname: '/about' }))
  const view = render(createElement(MemoryRouter, { initialEntries: ['/about'] }, createElement(Head)))
  const href = () => document.head.querySelector('link[type="text/markdown"]')?.getAttribute('href')
  expect(href()).toBe('https://www.kivalens.org/about.md')
  act(() => navigate('/partners'))
  expect(href()).toBe('https://www.kivalens.org/partners.md')
  act(() => navigate('/basket'))
  expect(href()).toBeUndefined()
  act(() => navigate('/About/Advanced'))
  expect(href()).toBe('https://www.kivalens.org/about/advanced.md')
  expect(document.getElementById('kivalens-discovery')).toBeNull()
  act(() => navigate('/Basket'))
  expect(href()).toBeUndefined()
  expect(document.getElementById('kivalens-discovery')).toBeNull()
  act(() => navigate('/About/'))
  expect(href()).toBe('https://www.kivalens.org/about.md')
  expect(document.querySelectorAll('#kivalens-discovery')).toHaveLength(1)
  view.unmount()
})

test('browser navigation updates and removes the actual server-rendered discovery tags', () => {
  document.head.innerHTML = applyPageMeta('<title>test</title>', pageMeta({ pathname: '/about' }))
  const alternate = () => document.head.querySelector('link[type="text/markdown"]')?.getAttribute('href')
  expect(alternate()).toBe('https://www.kivalens.org/about.md')
  syncDiscoveryHead(pageMeta({ pathname: '/partners' }), document)
  expect(alternate()).toBe('https://www.kivalens.org/partners.md')
  expect(document.getElementById('kivalens-discovery')).toBeNull()
  syncDiscoveryHead(pageMeta({ pathname: '/basket' }), document)
  expect(alternate()).toBeUndefined()
  syncDiscoveryHead(pageMeta({ pathname: '/about' }), document)
  syncDiscoveryHead(pageMeta({ pathname: '/about' }), document)
  expect(alternate()).toBe('https://www.kivalens.org/about.md')
  expect(document.querySelectorAll('link[type="text/markdown"]')).toHaveLength(1)
  expect(document.querySelectorAll('#kivalens-discovery')).toHaveLength(1)
  expect(document.querySelectorAll('link[rel="describedby"]')).toHaveLength(1)
})
