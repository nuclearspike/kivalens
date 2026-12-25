// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { filterLoans } from '../../server/loanFilter.mjs'
import { useCriteriaStore } from '../stores'
import { CriteriaTabs } from './CriteriaTabs'

const catalog = vi.hoisted(() => ({
  isReady: () => true,
  loansFromKiva: [
    { id: 1, status: 'fundraising', loan_amount: 500, funded_amount: 0, kls_use_or_descr_arr: ['BEER', 'ALCOHOL'] },
    { id: 2, status: 'fundraising', loan_amount: 500, funded_amount: 0, kls_use_or_descr_arr: ['BEER'] },
    { id: 3, status: 'fundraising', loan_amount: 500, funded_amount: 0, kls_use_or_descr_arr: ['ALCOHOL'] },
    { id: 4, status: 'fundraising', loan_amount: 500, funded_amount: 0, kls_use_or_descr_arr: ['SEED'] },
  ],
  allDescriptionsLoaded: true,
  filter: vi.fn(),
}))

vi.mock('../api/kiva', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/kiva')>(),
  getKivaLoans: () => catalog,
}))

const originalStore = useCriteriaStore.getState()
afterEach(() => {
  cleanup()
  useCriteriaStore.setState(originalStore)
  vi.useRealTimers()
})

it('shows counts for the pasted draft and commits terms together with the selected mode', () => {
  vi.useFakeTimers()
  catalog.filter.mockImplementation((criteria) => filterLoans(criteria, { loans: catalog.loansFromKiva }))
  const setCriteria = vi.fn()
  useCriteriaStore.setState({
    lastKnown: { loan: {}, partner: {}, portfolio: {} },
    setCriteria,
  })
  render(<CriteriaTabs />)
  fireEvent.click(screen.getByRole('button', { name: /More criteria/ }))

  const use = screen.getByRole('textbox', { name: 'Use or Description' })
  expect(screen.getByRole('button', { name: 'Name all' })).toBeVisible()
  fireEvent.paste(use, { clipboardData: { getData: () => 'beer\nalcohol' } })
  expect(use).toHaveValue('beer alcohol')

  fireEvent.click(screen.getByRole('button', { name: 'Use or Description all' }))
  expect(screen.getByText('All of these').parentElement).toHaveTextContent('1')
  expect(screen.getByText('Any of these').parentElement).toHaveTextContent('3')
  expect(screen.getByText('None of these').parentElement).toHaveTextContent('1')

  fireEvent.click(screen.getByText('Any of these'))
  expect(screen.getByRole('button', { name: 'Use or Description any' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Name all' })).toBeVisible()
  act(() => vi.advanceTimersByTime(750))
  expect(setCriteria).toHaveBeenLastCalledWith(expect.objectContaining({
    loan: { use: 'beer alcohol', use_all_any_none: 'any' },
  }))
})
