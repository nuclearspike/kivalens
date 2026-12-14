// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { useCriteriaStore, useUtilsStore } from '../stores'
import { freshCriteria } from '../lib/freshCriteria'
import { Criteria } from './Criteria'
import Search from './Search'
import * as problems from '../lib/reportProblem'

const original = useCriteriaStore.getState()
const utils = useUtilsStore.getState()
const monthly = { ...freshCriteria(), loan: { repayment_interval: 'Monthly', borrower_count_min: 2 } }
const panel = () => render(<MemoryRouter><Criteria /></MemoryRouter>)
const row = (field: string) => document.querySelector<HTMLElement>('[data-aikl="crit-' + field + '"]')
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const editor = () => screen.getByRole('dialog', { name: 'Customize search criteria' })
const group = (name: string) => within(editor()).getByRole('region', { name })
const check = (name: string, section?: string) =>
  fireEvent.click(within(section ? group(section) : editor()).getByRole('checkbox', { name }))
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
const first = () => document.querySelector('[data-aikl^="crit-"]')?.getAttribute('data-aikl')

// jsdom has the element but lacks the top layer. The browser check also
// exercises native focus containment and dismissal in an actual dialog.
beforeAll(() => {
  const proto = HTMLDialogElement.prototype
  if (typeof proto.showModal === 'function') return
  proto.showModal = function () { this.open = true }
  proto.close = function () { this.open = false }
  return () => {
    Reflect.deleteProperty(proto, 'showModal')
    Reflect.deleteProperty(proto, 'close')
  }
})

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  useUtilsStore.setState({ lenderId: '', aiCriteriaTab: null })
  useCriteriaStore.setState({ lastKnown: freshCriteria(), savedSearches: { Monthly: monthly }, lastSwitch: '' })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useCriteriaStore.setState(original, true)
  useUtilsStore.setState(utils, true)
  localStorage.clear()
})

it('keeps an active hidden criterion visible on a saved search and leaves search data and Reset independent', async () => {
  panel()
  const before = useCriteriaStore.getState()
  click('Customize')
  check('Repayment Interval')
  check('Borrower Count')
  check('Bonus Credit')
  click('Save layout')
  expect(row('repayment_interval')).toBeNull()
  expect(row('bonus_credit_eligibility')).toBeNull()
  expect(row('borrower_count')).toBeNull()
  expect(useCriteriaStore.getState().lastKnown).toEqual(before.lastKnown)
  expect(useCriteriaStore.getState().savedSearches).toEqual(before.savedSearches)
  act(() => useCriteriaStore.getState().loadSearch('Monthly'))
  await waitFor(() => expect(row('repayment_interval')).toHaveAttribute('data-active', 'true'))
  expect(row('borrower_count')).toHaveAttribute('data-active', 'true')
  expect(row('bonus_credit_eligibility')).toBeNull()
  expect(button(/More criteria/)).toHaveTextContent('1')
  click('Reset')
  await waitFor(() => expect(row('repayment_interval')).toBeNull())
  expect(button(/More criteria/)).toHaveTextContent('3')
})

it('only saves a confirmed layout and offers temporary access without a preference change', () => {
  panel()
  click('Customize')
  check('Tags')
  click('Cancel')
  expect(row('tags')).toBeVisible()
  click('Customize')
  check('Tags')
  click('Save layout')
  click(/More criteria/)
  expect(row('tags')).toBeVisible()
  click('Customize')
  check('Bonus Credit')
  click('Save layout')
  expect(row('tags')).toBeNull()
  expect(row('bonus_credit_eligibility')).toBeNull()
  click(/More criteria/)
  click(/Fewer criteria/)
  expect(row('tags')).toBeNull()
  cleanup()
  panel()
  expect(row('tags')).toBeNull()
  click('Customize')
  click('Restore defaults')
  click('Save layout')
  expect(row('tags')).toBeVisible()
})

it('keeps keyboard order and checkbox changes across all three tabs after a reload', () => {
  panel()
  click('Customize')
  expect(within(editor()).queryByRole('tablist')).toBeNull()
  expect(within(editor()).getAllByRole('region')).toHaveLength(3)
  const countries = within(group('Borrower')).getByRole('button', { name: 'Move Countries' })
  fireEvent.keyDown(countries, { key: 'Home' })
  fireEvent.keyDown(countries, { key: 'ArrowUp' })
  check('Region', 'Partner')
  check('Countries', 'Your Portfolio')
  expect(within(group('Borrower')).getByRole('checkbox', { name: 'Countries' })).toBeChecked()
  click('Save layout')
  expect(first()).toBe('crit-country_code')
  expect(screen.queryByRole('dialog')).toBeNull()
  cleanup()
  panel()
  expect(first()).toBe('crit-country_code')
  tab('Partner')
  expect(row('region')).toBeNull()
  tab('Your Portfolio')
  expect(row('pb_country')).toBeNull()
})

it('keeps the layout draft for a retry when browser storage fails', () => {
  panel()
  click('Customize')
  check('Tags')
  const report = vi.spyOn(problems, 'reportProblem').mockImplementation(() => {})
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('Storage full') })
  click('Save layout')
  expect(report).toHaveBeenCalledWith('Save criteria layout: Storage full')
  expect(screen.getByRole('alert')).toBeVisible()
  expect(screen.getByRole('checkbox', { name: 'Tags' })).not.toBeChecked()
  write.mockRestore()
  click('Save layout')
  cleanup()
  panel()
  expect(row('tags')).toBeNull()
})

it('keeps a hidden criterion in view until focus leaves after the lender clears its value', async () => {
  panel()
  click('Customize')
  check('Repayment Interval')
  click('Save layout')
  act(() => useCriteriaStore.getState().setCriteria(monthly))
  const selector = '[data-aikl="crit-repayment_interval"] input'
  await waitFor(() => expect(document.querySelector(selector)).toBeInTheDocument())
  act(() => document.querySelector<HTMLInputElement>(selector)?.focus())
  act(() => useCriteriaStore.getState().setCriteria(freshCriteria()))
  await waitFor(() => expect(row('repayment_interval')).toHaveAttribute('data-active', 'false'))
  act(() => button('Customize').focus())
  expect(row('repayment_interval')).toBeNull()
})

it('opens a hidden default sort from the search summary without a permanent layout change', async () => {
  render(<MemoryRouter><Search /></MemoryRouter>)
  click('Customize')
  check('Sort')
  click('Save layout')
  expect(row('sort')).toBeNull()
  click(/Sorted by final repayment date/)
  await waitFor(() => expect(row('sort')).toContainElement(document.activeElement as HTMLElement))
  act(() => button('Customize').focus())
  expect(row('sort')).toBeNull()
})

it('shows hidden criteria for a loaded search and distinguishes held values from active filters', async () => {
  panel()
  tab('Your Portfolio')
  click('Customize')
  check('Region')
  check('MFI or Direct')
  check('Exclude My Loans')
  click('Save layout')
  expect(row('exclude_portfolio_loans')).toBeNull()
  const saved = { ...freshCriteria(), partner: { direct: 'mfi', region: 'Africa' }, portfolio: { exclude_portfolio_loans: 'false' } }
  act(() => useCriteriaStore.getState().setCriteria(saved))
  await waitFor(() => expect(row('exclude_portfolio_loans')).toBeVisible())
  tab('Partner')
  expect(row('direct')).toHaveAttribute('data-active', 'true')
  expect(row('region')).toHaveAttribute('data-active', 'true')
  act(() => useCriteriaStore.getState().setCriteria({ ...saved, partner: { direct: 'both', region: 'Africa' } }))
  await waitFor(() => expect(row('region')).toHaveAttribute('data-active', 'false'))
  expect(row('region')).toBeVisible()
})

it('cancels changes in all three lists and returns to the same search tab', () => {
  panel()
  tab('Partner')
  click('Customize')
  check('Tags')
  check('Region')
  check('Countries', 'Your Portfolio')
  fireEvent.keyDown(editor(), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('tab', { name: 'Partner' })).toHaveAttribute('aria-selected', 'true')
  expect(row('region')).toBeVisible()
  click('Customize')
  expect(within(editor()).queryAllByRole('checkbox', { checked: false })).toHaveLength(0)
})

it('ignores drops in other lists, even when pointer capture sends the drop to the original handle', () => {
  panel()
  click('Customize')
  const lists = within(editor()).getAllByRole('list')
  const order = () => lists.map(list => Array.from(list.children, row => row.getAttribute('data-field')))
  const initial = order()
  const handle = within(group('Borrower')).getByRole('button', { name: 'Move Tags' })
  const target = within(group('Partner')).getByRole('checkbox', { name: 'Region' })
  Object.defineProperty(handle, 'setPointerCapture', { configurable: true, value: vi.fn() })
  const hit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
  const point = { isPrimary: true, pointerId: 1, button: 0 }
  try {
    const topRow = lists[0].children[0]
    vi.spyOn(topRow, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 450, 32))
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number) => x > 450 ? target : topRow })
    fireEvent.pointerDown(handle, { ...point, clientX: 20, clientY: 240 })
    fireEvent.pointerMove(handle, { ...point, clientX: 520, clientY: 50 })
    expect(editor().querySelector('[data-drop]')).toBeNull()
    fireEvent.pointerUp(handle, { ...point, clientX: 520, clientY: 50 })
    expect(order()).toEqual(initial)
    // Crossing the boundary on release can happen before the next animation frame.
    fireEvent.pointerDown(handle, { ...point, clientX: 20, clientY: 240 })
    fireEvent.pointerMove(handle, { ...point, clientX: 20, clientY: 50 })
    expect(topRow).toHaveAttribute('data-drop', 'before')
    fireEvent.pointerUp(handle, { ...point, clientX: 520, clientY: 50 })
    expect(order()).toEqual(initial)

    fireEvent.pointerDown(handle, { ...point, clientX: 20, clientY: 240 })
    fireEvent.pointerMove(handle, { ...point, clientX: 20, clientY: 50 })
    fireEvent.pointerUp(handle, { ...point, clientX: 20, clientY: 50 })
    expect(order()[0][0]).toBe('tags')
    expect(order().slice(1)).toEqual(initial.slice(1))
  } finally {
    if (hit) Object.defineProperty(document, 'elementFromPoint', hit)
    else Reflect.deleteProperty(document, 'elementFromPoint')
  }
})

it('does not pull focus back when the lender moves straight to another section', async () => {
  panel()
  click('Customize')
  const borrower = within(group('Borrower')).getByRole('button', { name: 'Move Tags' })
  const partner = within(group('Partner')).getByRole('button', { name: 'Move Region' })
  act(() => borrower.focus())
  fireEvent.keyDown(borrower, { key: 'Home' })
  act(() => partner.focus())
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
  expect(partner).toHaveFocus()
  fireEvent.keyDown(partner, { key: 'Home' })
  expect(within(group('Partner')).getAllByRole('button')[0]).toBe(partner)
  expect(within(group('Borrower')).getAllByRole('button')[0]).toBe(borrower)
})
