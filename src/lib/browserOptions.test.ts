// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useLoanStore, useUtilsStore } from '../stores'
import { useCompareStore } from '../stores/compareStore'
import { applyAssistantOptions, readAssistantOptions, useBasketLimits } from './browserOptions'

afterEach(() => {
  vi.restoreAllMocks()
  useUtilsStore.setState(useUtilsStore.getInitialState())
  useCompareStore.getState().clear()
  localStorage.clear()
})

it('rejects an invalid event before any preference or private value changes', () => {
  const before = readAssistantOptions()
  for (const invalid of [{ usageStats: true }, { lenderId: 'wrong' }, { basketPartnerLimit: 0 }, { debugging: 'true' }]) {
    expect(() => applyAssistantOptions({ ...invalid, showRssTab: true })).toThrow('Invalid options')
  }
  expect(readAssistantOptions()).toEqual(before)
  expect(localStorage.getItem('Options')).toBeNull()
})

it('updates open basket warnings and preserves unrelated stored fields', () => {
  localStorage.setItem('Options', JSON.stringify({ basket_partner_limit: 4, importFlag: true }))
  const { result, unmount } = renderHook(useBasketLimits)
  act(() => applyAssistantOptions({ basketCountryLimit: 8, loansFromKiva: true, debugging: true }))
  expect(result.current).toEqual({ partner: 4, country: 8 })
  expect(readAssistantOptions()).toMatchObject({ basketPartnerLimit: 4, basketCountryLimit: 8, loansFromKiva: true, debugging: true })
  expect(JSON.parse(localStorage.getItem('Options')!)).toHaveProperty('importFlag', true)
  unmount()
})

it('runs the same actions as the Options switches', () => {
  const filter = vi.spyOn(useLoanStore.getState(), 'filterLoans').mockImplementation(() => {})
  applyAssistantOptions({ showAllLoans: true, compareLoans: true })
  expect(filter).toHaveBeenCalled()
  expect(useUtilsStore.getState()).toMatchObject({ showAllLoans: true, showAllLoansChosen: true, compareLoans: true })
  useCompareStore.getState().toggle(1, { loan: {}, partner: {}, portfolio: {} })
  useUtilsStore.setState({ askKlOpen: true })
  applyAssistantOptions({ compareLoans: false, showAssistant: false })
  expect(useCompareStore.getState().selected.size).toBe(0)
  expect(useUtilsStore.getState()).toMatchObject({ askKlOpen: false, aiWidgetDisabled: true })
  expect(readAssistantOptions()).toMatchObject({ showAssistant: false, compareLoans: false, showAllLoans: true })
})
