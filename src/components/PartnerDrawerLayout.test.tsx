// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { drawerKey, readDrawer } from '../lib/drawerLayout'
import * as problems from '../lib/reportProblem'
import { useUtilsStore } from '../stores/utilsStore'
import type { Partner } from '../types'
import PartnerDetail from './PartnerDetail'

const partner: Partner = {
  id: 1, status: 'active', name: 'Example', start_date: '2024-01-01', countries: [],
  currency_exchange_loss_rate: 0, profitability: 2.7, kl_sp: [1, 2, 3],
  social_performance_strengths: [{ id: 1, name: 'First' }, { id: '2', name: 'Second' }, { id: 3, name: 'Third' }],
  atheistScore: {
    secularRating: 4, commentsOnSecularRating: 'Secular note', religiousAffiliation: 'Example affiliation',
    socialRating: 2, commentsOnSocialRating: 'Social note', reviewComments: 'Review',
  },
}
const key = drawerKey('partner')
const view = (p: Partner, inDrawer = true) =>
  <MemoryRouter><PartnerDetail partner={p} inDrawer={inDrawer} /></MemoryRouter>

afterEach(() => {
  cleanup()
  localStorage.removeItem(key)
  vi.restoreAllMocks()
})

it('orders and hides partner fields and entire sections without changing the standalone partner page', () => {
  localStorage.setItem(key, JSON.stringify({ mode: 'custom', custom: {
    sections: { order: ['research', 'social', 'profile'], hidden: ['identity', 'available', 'photo', 'sectors'] },
    research: { order: ['social_comments', 'religious_affiliation'], hidden: ['secular_comments'] },
    social: { order: ['3', '1'], hidden: ['2'] },
    profile: { order: ['currency_ex_loss', 'total_raised'], hidden: ['profitability', 'loans', 'loans_risk_rate'] },
  } }))
  const { container, rerender } = render(view(partner))
  const sections = () => Array.from(container.querySelectorAll('[data-section]'), el => el.getAttribute('data-section'))
  expect(sections()).toEqual(['research', 'social', 'profile'])
  expect(screen.queryByText('Profitability')).toBeNull()
  expect(screen.queryByText('Secular note')).toBeNull()
  expect(screen.getAllByRole('definition').slice(0, 2).map(el => el.textContent)).toEqual(['Social note', 'Example affiliation'])
  expect(screen.getAllByRole('listitem').map(el => el.textContent)).toEqual(['Third', 'First'])
  expect(container.querySelector('[data-section="profile"] dd')).toHaveTextContent('0.000%')
  rerender(view({ ...partner, kl_sp: [], atheistScore: undefined }))
  expect(sections()).toEqual(['profile'])
  rerender(view(partner))
  expect(sections()).toEqual(['research', 'social', 'profile'])
  fireEvent.click(screen.getByRole('button', { name: 'Basic' }))
  expect(sections()).toEqual(['identity', 'profile'])
  expect(screen.queryByText('Total Raised')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
  expect(sections()).toEqual(['research', 'social', 'profile'])
  rerender(view(partner, false))
  expect(screen.queryByRole('button', { name: 'Custom' })).toBeNull()
  expect(screen.getByText('Profitability')).toBeVisible()
  expect(screen.getByText('Secular note')).toBeVisible()
  expect(screen.getAllByRole('listitem').map(el => el.textContent)).toEqual(['First', 'Second', 'Third'])
})

it('keeps a conditional layout available even on a partner with no matching values', () => {
  localStorage.setItem(key, JSON.stringify({ mode: 'custom', custom: {
    sections: { order: [], hidden: ['available', 'identity', 'profile', 'photo', 'sectors', 'social'] },
  } }))
  const { rerender } = render(view({ ...partner, atheistScore: undefined }))
  expect(screen.getByRole('status')).toHaveTextContent('This loan has no data for the details you chose.')
  expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true')
  rerender(view(partner))
  expect(screen.getByText('Secular note')).toBeVisible()
})

it.each([['basic', 'simple'], ['detailed', 'all']] as const)('uses the %s browser default for absent or damaged layouts', (mode, defaultLayout) => {
  vi.spyOn(useUtilsStore, 'getState').mockReturnValue({ ...useUtilsStore.getState(), defaultLayout })
  expect(readDrawer('details')).toEqual({ mode })
  expect(readDrawer('partner')).toEqual({ mode })
  const report = vi.spyOn(problems, 'reportProblem').mockImplementation(() => {})
  localStorage.setItem(key, JSON.stringify({ mode: 'custom', custom: { sections: { hidden: 1 } } }))
  expect(readDrawer('partner')).toEqual({ mode })
  expect(report).toHaveBeenCalledWith('Read loan drawer layout: Invalid drawer field list')
})
