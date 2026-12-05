// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import Stats from './Stats'
import { useLoanStore, useUtilsStore } from '../stores'
import en from '../i18n/locales/en'
import type { KivaLoan } from '../types'

/** The figures listed under one of the Kiva Lending headings, as shown. */
function figuresUnder(heading: string): string[] {
  const list = screen.getByRole('heading', { name: heading }).nextElementSibling!
  return [...list.querySelectorAll('dd')].map((dd) => dd.textContent ?? '')
}

describe('Kiva Lending on the Stats tab', () => {
  beforeEach(() => {
    // No lender ID: Your Lending is its pitch and asks Kiva for nothing.
    useUtilsStore.setState({ lenderId: '' })
  })
  afterEach(cleanup)

  it('holds each fundraising figure’s line with a placeholder until the loans are in, never a $0 that is not true', () => {
    useLoanStore.setState({ downloading: true, loans: [] })
    render(<Stats />)
    expect(figuresUnder(en.fundraising_loans)).toEqual(['…', '…', '…', '…', '…'])

    const loan = { id: 1, status: 'fundraising', loan_amount: 1000, funded_amount: 400, basket_amount: 50, kl_still_needed: 550, kl_percent_funded: 40 } as unknown as KivaLoan
    act(() => useLoanStore.setState({ downloading: false, loans: [loan] }))
    expect(figuresUnder(en.fundraising_loans)).toEqual(['$1,000', '$400', '$50', '$550', '40%'])
  })
})
