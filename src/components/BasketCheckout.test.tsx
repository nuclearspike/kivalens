// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { I18nProvider } from '../i18n'
import Basket from './Basket'
import { useLoanStore, useUtilsStore } from '../stores'
import { getKivaLoans } from '../api/kiva'
import { lsj } from '../lib/localStorage'
import type { KivaLoan, Partner } from '../types'

vi.mock('./Loan', () => ({ default: ({ loanId }: { loanId: number }) => <div data-testid="loan-panel">{loanId}</div> }))

/**
 * Checkout at Kiva on the basket page: where it goes, what it tells the lender
 * first, and what it notes for their return.
 */

const PARTNERS = [{ id: 40, name: 'Five Star', rating: '5.0', status: 'active' }] as unknown as Partner[]

const loan = (id: number, stillNeeded = 500): KivaLoan =>
  ({
    id,
    name: `Borrower ${id}`,
    status: 'fundraising',
    partner_id: 40,
    sector: 'Retail',
    activity: 'Clothing Sales',
    location: { country: 'Uganda', country_code: 'UG' },
    image: { id: 1 },
    borrowers: [],
    kl_still_needed: stillNeeded,
    kl_repayments: [{ date: new Date(2026, 10, 1), display: 'Nov 2026', amount: 5 }],
  }) as unknown as KivaLoan

const kl = getKivaLoans()
const saved = { loans: kl.indexedLoans, partners: kl.partnersFromKiva, fetchRepay: kl.fetchDescrAndRepayments }

function openBasket(items: Array<[id: number, amount: number]>, loans = items.map(([id]) => loan(id))) {
  kl.indexedLoans = Object.fromEntries(loans.map((l) => [l.id, l]))
  act(() =>
    useLoanStore.setState({
      basket: items.map(([id, amount]) => ({ loan_id: id, amount })),
      loans,
      downloading: false,
      pendingCheckout: null,
    }),
  )
  return render(
    <I18nProvider>
      <MemoryRouter initialEntries={['/basket']}>
        <Routes>
          <Route path="/basket" element={<Basket />} />
          <Route path="/basket/:id" element={<Basket />} />
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  )
}

const checkout = () => screen.getByText('Checkout at Kiva')
const notes = () => document.getElementById('kl-checkout-note')

beforeEach(() => {
  kl.partnersFromKiva = PARTNERS
  kl.fetchDescrAndRepayments = vi.fn(async () => {})
  Element.prototype.scrollIntoView = vi.fn()
  useUtilsStore.setState({ lenderId: '' })
  lsj.set('Options', {})
})

afterEach(() => {
  cleanup()
  kl.indexedLoans = saved.loans
  kl.partnersFromKiva = saved.partners
  kl.fetchDescrAndRepayments = saved.fetchRepay
  useLoanStore.setState({ basket: [], pendingCheckout: null })
  lsj.set('Options', {})
})

describe('Checkout at Kiva', () => {
  it('is a link to the Kiva address that adds these loans, opening in a new tab', () => {
    openBasket([[11, 25], [12, 25]])
    const link = checkout()
    expect(link.tagName).toBe('A')
    expect(link).toHaveAttribute('href', 'https://www.kiva.org/add-loan-bundle?loanIds=11,12&app_id=org.kiva.kivalens')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener')
    // The note it is described by says where it goes and what Kiva adds to the total.
    expect(link).toHaveAttribute('aria-describedby', 'kl-checkout-note')
    expect(notes()).toHaveTextContent('Opens Kiva in a new tab and adds these loans to your basket there, at $25 each.')
    expect(notes()).toHaveTextContent('At Kiva’s checkout you can change a loan’s amount and the donation Kiva suggests.')
  })

  it('keeps an interrupted checkout, resolves only checked loans and protects a later addition', async () => {
    const view = openBasket([[11, 25], [12, 25], [13, 25]], [loan(11), loan(12), loan(13), loan(14)])
    fireEvent.click(checkout())
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    const stored = () => JSON.parse(localStorage.getItem('kivalens-basket')!).state
    expect(stored().pendingCheckout?.ids).toEqual([11, 12, 13])
    expect(checkout()).toBeDisabled()
    view.unmount()
    await act(async () => { await useLoanStore.persist.rehydrate() })
    render(<I18nProvider><MemoryRouter><Basket /></MemoryRouter></I18nProvider>)
    act(() => useLoanStore.getState().addToBasket(14))
    fireEvent.click(screen.getByRole('checkbox', { name: /Borrower 12/ }))
    await act(async () => { await useLoanStore.persist.rehydrate() })
    expect(stored().pendingCheckout.checked).toEqual([12])
    fireEvent.click(screen.getByRole('button', { name: 'Remove selected loans' }))
    expect(stored().pendingCheckout.ids).toEqual([11, 13])
    expect(screen.getByText('You marked as paid')).toBeVisible()
    expect(screen.getByText('You marked as paid').parentElement).toHaveTextContent('Borrower 12')
    expect(stored().basket.map((b: { loan_id: number }) => b.loan_id)).toEqual([11, 13, 14])
    fireEvent.click(screen.getByRole('button', { name: 'Keep in basket' }))
    expect(stored().pendingCheckout).toBeNull()
    expect(checkout().getAttribute('href')).toContain('loanIds=11,13,14')
  })

  it('retires closed and discarded loans from the attempt before the same loan can be added again', () => {
    openBasket([[11, 25], [12, 25]])
    fireEvent.click(checkout())
    act(() => {
      const s = useLoanStore.getState()
      s.closeBasketLoan(11)
      s.removeFromBasket(12)
      s.addToBasket(12)
    })
    expect(useLoanStore.getState().pendingCheckout).toBeNull()
    expect(checkout().getAttribute('href')).toContain('instant-lending/12/')
  })

  it('posts nothing: the page holds no form for Kiva and opens no window itself', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const { container } = openBasket([[11, 25], [12, 25]])
    expect(container.querySelector('form')).toBeNull()
    fireEvent.click(checkout())
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
    const source = readFileSync(path.join(process.cwd(), 'src/components/Basket.tsx'), 'utf8')
    expect(source).not.toMatch(/basket\/set/)
    expect(source).not.toMatch(/window\.open\(/)
    expect(source).not.toMatch(/\.submit\(\)/)
  })

  it('notes what went when the link is pressed, so the return can be reconciled', () => {
    openBasket([[11, 25], [12, 25]])
    expect(useLoanStore.getState().pendingCheckout).toBeNull()
    fireEvent.click(checkout())
    expect(useLoanStore.getState().pendingCheckout?.ids).toEqual([11, 12])
  })

  it('notes it for a middle click too, which opens the link without a click event', () => {
    openBasket([[11, 25], [12, 25]])
    fireEvent(checkout(), new MouseEvent('auxclick', { bubbles: true, button: 2 }))
    expect(useLoanStore.getState().pendingCheckout).toBeNull()
    fireEvent(checkout(), new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    expect(useLoanStore.getState().pendingCheckout?.ids).toEqual([11, 12])
  })

  it('sends one loan by Kiva’s single-loan address, at $25', () => {
    openBasket([[11, 25]])
    expect(checkout()).toHaveAttribute('href', 'https://www.kiva.org/process-instant-lending/11/25?app_id=org.kiva.kivalens')
  })

  // Paul, 2026-10-10: "We need to remove the dollar drop-downs now that kiva only accepts $25
  // as the default. it gives a false signal to the user".
  it('offers no amount to choose anywhere on the page, and lists no amounts to set at Kiva', () => {
    const { container } = openBasket([[11, 25], [12, 25], [13, 25]])
    expect(container.querySelector('.list-group select')).toBeNull()
    expect(container.querySelector('.kl-checkout select')).toBeNull()
    expect(container.querySelector('.kl-checkout-amounts')).toBeNull()
    expect(container.querySelector('.kl-checkout li')).toBeNull()
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Basket: 3 loans $75')
  })

  it('goes through Kiva’s sign-in for a basket over $150, and says so first', () => {
    openBasket([11, 12, 13, 14, 15, 16, 17].map((id) => [id, 25]))
    const url = new URL(checkout().getAttribute('href')!)
    expect(url.origin + url.pathname).toBe('https://www.kiva.org/ui-login')
    expect(url.searchParams.get('doneUrl')).toBe('/add-loan-bundle?loanIds=11,12,13,14,15,16,17&app_id=org.kiva.kivalens')
    expect(notes()).toHaveTextContent('This basket is over $150.')
    expect(notes()).toHaveTextContent('it asks you to sign in first if you aren’t')
  })

  it('stays direct, and says nothing about signing in, at $150 or less', () => {
    openBasket([11, 12, 13, 14, 15, 16].map((id) => [id, 25]))
    expect(checkout()).toHaveAttribute('href', 'https://www.kiva.org/add-loan-bundle?loanIds=11,12,13,14,15,16&app_id=org.kiva.kivalens')
    expect(notes()).not.toHaveTextContent('sign in')
  })

  it('warns that Kiva needs a while only for a basket large enough to look stuck', () => {
    const many = Array.from({ length: 20 }, (_, i) => [100 + i, 25] as [number, number])
    openBasket(many.slice(0, 19))
    expect(notes()).not.toHaveTextContent('one at a time')
    cleanup()
    openBasket(many)
    expect(notes()).toHaveTextContent('Kiva adds the loans one at a time, so allow it about 1 min for this basket.')
    expect(notes()).toHaveTextContent('Keep the Kiva tab open until its checkout shows.')
    expect(notes()).not.toHaveTextContent('at a time from KivaLens')
  })

  it('sends a very large basket a part at a time, and says how many loans stay for the next', () => {
    const many = Array.from({ length: 700 }, (_, i) => [3_000_000 + i, 25] as [number, number])
    openBasket(many)
    const sent = new URL(checkout().getAttribute('href')!).searchParams.get('doneUrl')!.match(/\d{7}/g)!
    expect(sent.length).toBe(400)
    expect(notes()).toHaveTextContent(`Kiva takes ${sent.length} loans at a time from KivaLens. This sends the first ${sent.length}; the rest (${700 - sent.length}) stay in your basket for your next checkout.`)
    expect(notes()).toHaveTextContent(`allow it about ${Math.round((sent.length * 1.5) / 60)} min`)
    // Only the loans that went are noted, so the return removes those and leaves the rest.
    fireEvent.click(checkout())
    expect(useLoanStore.getState().pendingCheckout?.ids).toHaveLength(sent.length)
  })

  it('leaves out a loan that has stopped raising money', () => {
    openBasket([[11, 25], [12, 25], [13, 25]], [loan(11), loan(12, 0), loan(13)])
    expect(checkout()).toHaveAttribute('href', 'https://www.kiva.org/add-loan-bundle?loanIds=11,13&app_id=org.kiva.kivalens')
    fireEvent.click(checkout())
    expect(useLoanStore.getState().pendingCheckout?.ids).toEqual([11, 13])
  })

  it('is disabled with the reason beside it when no loan in the basket is still raising money', () => {
    openBasket([[11, 25], [12, 25]], [loan(11, 0), loan(12, 0)])
    const button = checkout()
    expect(button.tagName).toBe('BUTTON')
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-describedby', 'kl-checkout-note')
    expect(notes()).toHaveTextContent('None of these loans is still raising money, so there is nothing to send to Kiva.')
  })

  it('is disabled and says nothing more when the basket is empty', () => {
    openBasket([])
    expect(checkout()).toBeDisabled()
    expect(checkout()).not.toHaveAttribute('aria-describedby')
    expect(notes()).toBeNull()
  })
})
