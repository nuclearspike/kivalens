// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cloneElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { getKivaLoans } from '../api/kiva'
import { ResultProcessors } from '../api/kivajs/ResultProcessors'
import { compressLoan, processLoan } from '../../server/klCore.mjs'
import { useLoanStore } from '../stores'
import { recorded } from '../test/upstream'
import type { KivaLoan } from '../types'
import Basket from './Basket'
import Loan from './Loan'

// jsdom lays nothing out, so a ResponsiveContainer would draw a chart 0 pixels wide
// and leave out its axis. The chart is given a size instead; nothing else changes.
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement<{ width?: number; height?: number }> }) =>
      cloneElement(children, { width: 600, height: 400 }),
  }
})

/**
 * Loan 3283697 as Kiva described it on 2026-12-05 (kiva-loan-3283697.json): 16
 * payments due at midnight Pacific on 1 February, 1 March and 1 April 2027. A
 * lender in Utah saw its chart list January, February and March, under lines
 * that said 55% back in February and the final repayment in April.
 */
const kivaLoan = () => recorded('kiva-loan-3283697.json').loans![0]
/** When the lender looked: 23:30 on 4 December in Utah. */
const LOOKED_AT = new Date('2026-12-05T06:30:00Z')
const savedZone = process.env.TZ
const kl = getKivaLoans()
const saved = { loans: kl.indexedLoans, fetchRepay: kl.fetchDescrAndRepayments }
const savedScroll = Element.prototype.scrollIntoView

/** Runs `work` with this machine's time zone set to `zone`, as a server or a browser there would. */
function inZone<T>(zone: string, work: () => T): T {
  process.env.TZ = zone
  try {
    return work()
  } finally {
    process.env.TZ = savedZone
  }
}

/** What crosses the wire: dates become ISO strings. */
const overTheWire = <T,>(value: T) => JSON.parse(JSON.stringify(value))

/** The loan as the page holds it once the server's batch and its /graphql details have arrived. */
function servedByKivaLens(serverZone: string): KivaLoan {
  const served = inZone(serverZone, () => processLoan(kivaLoan()).loan)
  const [listed] = ResultProcessors.processLoans([overTheWire(compressLoan(served))])
  // fetchDescrAndRepayments merges in what /graphql sends: the server's months.
  return { ...listed, kl_repayments: overTheWire(served.kl_repayments) } as KivaLoan
}

function showLoan(loan: KivaLoan) {
  kl.indexedLoans = { [loan.id]: loan }
  kl.fetchDescrAndRepayments = vi.fn(async () => {}) as typeof kl.fetchDescrAndRepayments
  useLoanStore.setState({ loans: [loan], filteredLoans: [loan], downloading: false })
  localStorage.setItem('loan_active_tab', '2') // the Details tab
  render(
    <I18nProvider>
      <MemoryRouter>
        <Loan loanId={loan.id} />
      </MemoryRouter>
    </I18nProvider>,
  )
}

function showBasket(loan: KivaLoan) {
  kl.indexedLoans = { [loan.id]: loan }
  kl.fetchDescrAndRepayments = vi.fn(async () => {}) as typeof kl.fetchDescrAndRepayments
  Element.prototype.scrollIntoView = vi.fn()
  useLoanStore.setState({ loans: [loan], basket: [{ loan_id: loan.id, amount: 25 }], downloading: false })
  render(
    <I18nProvider>
      <MemoryRouter initialEntries={['/basket']}>
        <Routes>
          <Route path="/basket" element={<Basket />} />
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  )
}

/** The value printed after a label on the Details tab: "Final: Apr 2027". */
function lineAfter(label: string): string {
  const name = screen.getByText(label)
  // A label in its own box ("Final Repayment In") is followed by a box with the value.
  let line = name.closest('div')!
  if (line.textContent!.trim() === label) line = line.parentElement as HTMLDivElement
  return line.textContent!.slice(line.textContent!.indexOf(label) + label.length).trim()
}

/** The month names down the chart's axis, top to bottom. */
function chartMonths(): string[] {
  const labels = [...document.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')]
  expect(labels.length, 'the repayment chart labels its months').toBeGreaterThan(0)
  return labels.map((t) => t.textContent!)
}

beforeEach(() => {
  vi.useFakeTimers({ now: LOOKED_AT, toFake: ['Date'] })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  process.env.TZ = savedZone
  kl.indexedLoans = saved.loans
  kl.fetchDescrAndRepayments = saved.fetchRepay
  useLoanStore.setState({ loans: [], filteredLoans: [], basket: [] })
  localStorage.removeItem('loan_active_tab')
  Element.prototype.scrollIntoView = savedScroll
})

describe("a loan's repayment months, for a lender in the Americas", () => {
  it('the chart and the lines above it name the months Kiva schedules, when the server runs in UTC (as on Heroku)', () => {
    const loan = servedByKivaLens('UTC')
    process.env.TZ = 'America/Denver'
    showLoan(loan)

    expect(chartMonths()).toEqual(['Feb 2027', 'Mar 2027', 'Apr 2027'])
    expect(lineAfter('55% back:')).toBe('Feb 2027')
    expect(lineAfter('81% back:')).toBe('Mar 2027')
    expect(lineAfter('Final:')).toBe('Apr 2027')
    // December to April: four months, as the chart counts them.
    expect(lineAfter('Final Repayment In')).toBe('4 months')
  })

  it('a loan the browser read from Kiva itself shows the same months west of Pacific (Hawaii)', () => {
    const loan = inZone('Pacific/Honolulu', () => ResultProcessors.processLoan(kivaLoan())) as KivaLoan
    process.env.TZ = 'Pacific/Honolulu'
    showLoan(loan)

    expect(chartMonths()).toEqual(['Feb 2027', 'Mar 2027', 'Apr 2027'])
    expect(lineAfter('55% back:')).toBe('Feb 2027')
    expect(lineAfter('81% back:')).toBe('Mar 2027')
    expect(lineAfter('Final:')).toBe('Apr 2027')
    expect(lineAfter('Final Repayment In')).toBe('4 months')
  })

  it('a final repayment next month reads "1 month"', () => {
    vi.setSystemTime(new Date('2027-03-10T18:00:00Z'))
    const loan = servedByKivaLens('UTC')
    process.env.TZ = 'America/Denver'
    showLoan(loan)

    expect(lineAfter('Final Repayment In')).toBe('1 month')
  })

  it('the basket’s repayment forecast names the same months', () => {
    const loan = servedByKivaLens('UTC')
    process.env.TZ = 'America/Denver'
    showBasket(loan)

    expect(chartMonths()).toEqual(['Feb 2027', 'Mar 2027', 'Apr 2027'])
  })
})

describe('the same schedule wherever it is worked out', () => {
  const ZONES = ['UTC', 'America/Denver', 'Pacific/Honolulu', 'Asia/Tokyo', 'Pacific/Kiritimati']
  const LOANS = [kivaLoan(), ...recorded('kiva-loan-details.json').loans!]
  const figures = (loan: Record<string, unknown>) => overTheWire({
    months: loan.kl_repayments,
    half: [loan.kls_half_back, loan.kls_half_back_actual],
    threeQuarters: [loan.kls_75_back, loan.kls_75_back_actual],
    final: loan.kls_final_repayment,
    repaidIn: loan.kls_repaid_in,
  })

  it.each(LOANS.map((l) => [l.id, l] as const))(
    'loan %i: the server in any zone and a browser in any zone agree, month for month',
    (_id, raw) => {
      const expected = inZone('UTC', () => figures(processLoan(structuredClone(raw)).loan))
      for (const zone of ZONES) {
        expect(inZone(zone, () => figures(processLoan(structuredClone(raw)).loan)), `server in ${zone}`).toEqual(expected)
        expect(inZone(zone, () => figures(ResultProcessors.processLoan(structuredClone(raw)))), `browser in ${zone}`).toEqual(expected)
      }
    },
  )
})
