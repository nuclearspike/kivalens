// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cloneElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { drawerKey } from '../lib/drawerLayout'
import { getKivaLoans, Loans } from '../api/kiva'
import { ResultProcessors } from '../api/kivajs/ResultProcessors'
import { req } from '../api/kivajs/req'
import { compressLoan, createState, handleApi, processLoan } from '../../server/klCore.mjs'
import type { NotifyMessage } from '../api/kiva'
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
function servedByKivaLens(serverZone: string, raw = kivaLoan()): KivaLoan {
  const served = inZone(serverZone, () => processLoan(raw).loan)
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
  // The repayment chart and percentage milestones are in Detailed.
  fireEvent.click(screen.getByRole('button', { name: 'Detailed' }))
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

const made: Loans[] = []

/** Loan 3283697 as if Kiva had scheduled all of it in one payment on 1 April (derived from the recorded answer). */
const onePayment = () => {
  const raw = kivaLoan() as { loan_amount: number; terms: { scheduled_payments: unknown[] } }
  raw.terms.scheduled_payments = [{ due_date: '2027-04-01T07:00:00Z', amount: raw.loan_amount }]
  return raw as ReturnType<typeof kivaLoan>
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const loans of made.splice(0)) loans.kill()
  process.env.TZ = savedZone
  kl.indexedLoans = saved.loans
  kl.fetchDescrAndRepayments = saved.fetchRepay
  useLoanStore.setState({ loans: [], filteredLoans: [], basket: [] })
  localStorage.removeItem('loan_active_tab')
  localStorage.removeItem(drawerKey('details'))
  Element.prototype.scrollIntoView = savedScroll
})

describe("a loan's repayment months, for a lender in the Americas", () => {
  it('the chart and the lines above it name the months Kiva schedules, when the server runs in UTC (as on Heroku)', async () => {
    const loan = servedByKivaLens('UTC')
    process.env.TZ = 'America/Denver'
    showLoan(loan)

    await waitFor(() => expect(chartMonths()).toEqual(['Feb 2027', 'Mar 2027', 'Apr 2027']), { timeout: 4000 })
    expect(lineAfter('55% back:')).toBe('Feb 2027')
    expect(lineAfter('81% back:')).toBe('Mar 2027')
    expect(lineAfter('Final:')).toBe('Apr 2027')
    // December to April: four months, as the chart counts them.
    expect(lineAfter('Final Repayment In')).toBe('4 months')
  })

  it('a loan the browser read from Kiva itself shows the same months west of Pacific (Hawaii)', async () => {
    const loan = inZone('Pacific/Honolulu', () => ResultProcessors.processLoan(kivaLoan())) as KivaLoan
    process.env.TZ = 'Pacific/Honolulu'
    showLoan(loan)

    await waitFor(() => expect(chartMonths()).toEqual(['Feb 2027', 'Mar 2027', 'Apr 2027']), { timeout: 4000 })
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

  it('a loan repaid in one payment says "100% back" once, and its basket forecast "1 month"', () => {
    const loan = servedByKivaLens('UTC', onePayment())
    process.env.TZ = 'America/Denver'
    showLoan(loan)
    expect(screen.getAllByText('100% back:')).toHaveLength(1)
    expect(lineAfter('100% back:')).toBe('Apr 2027')
    expect(lineAfter('Final:')).toBe('Apr 2027')
    cleanup()

    showBasket(loan)
    expect(screen.getByRole('heading', { name: /^Repayments:/ })).toHaveTextContent('Repayments: 1 month')
  })

  it('the basket’s repayment forecast names the same months', async () => {
    const loan = servedByKivaLens('UTC')
    process.env.TZ = 'America/Denver'
    showBasket(loan)

    await waitFor(() => expect(chartMonths()).toEqual(['Feb 2027', 'Mar 2027', 'Apr 2027']), { timeout: 4000 })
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

/** The page's catalog holding loan 3283697 as an earlier reading of its schedule had it. */
function heldAsBefore(): KivaLoan {
  return {
    ...servedByKivaLens('UTC'), kl_repayments: [],
    kls_final_repayment: new Date('2027-03-01T08:00:00Z'), kls_repaid_in: 3,
    kls_half_back: new Date(Date.UTC(2027, 0, 1)), kls_half_back_actual: 60,
    kls_75_back: new Date(Date.UTC(2027, 1, 1)), kls_75_back_actual: 90,
  } as KivaLoan
}

/** Kiva's recorded answer for the loan with its schedule replaced (a derived answer, not one Kiva sent). */
function withSchedule(payments: unknown[]) {
  const raw = kivaLoan() as { terms: { scheduled_payments: unknown[] } }
  raw.terms.scheduled_payments = payments
  return raw as ReturnType<typeof kivaLoan>
}

/** What /graphql answers, from the server's real handler, when Kiva answers with `raw`. */
async function graphqlAnswer(raw: ReturnType<typeof kivaLoan>) {
  process.env.TZ = 'UTC'
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ loans: [raw] })))
  const response = await handleApi(createState(), new Request('http://www.kivalens.org/graphql', {
    method: 'POST', body: '{loans(ids:[3283697],refresh:true){id}}',
  }))
  const { data } = await response!.json()
  vi.unstubAllGlobals()
  process.env.TZ = 'America/Denver'
  return data
}

/** Kiva's own loan call and processing, without the wait for a partner list a bare catalog never loads. */
const askKivaDirectly = () => vi.spyOn(Loans.prototype, 'getLoanFromKiva')
  .mockImplementation(async (id: number) => (req.kiva as { api: { loan: (id: number) => Promise<KivaLoan> } }).api.loan(id))

/** The loan page's refresh of `loan`, with the catalog in `subject` holding it. */
async function refresh(loan: KivaLoan) {
  const subject = new Loans()
  made.push(subject)
  subject.indexedLoans[loan.id] = loan
  await subject.fetchDescrAndRepayments(loan)
  return subject
}

describe('a loan whose details the loan page refreshes', () => {
  it('loses a 75% month its fresh schedule never reaches, when the page asks Kiva itself', async () => {
    // Only the February payments: 55.35% of the loan.
    const february = (kivaLoan() as { terms: { scheduled_payments: Array<{ due_date: string }> } })
      .terms.scheduled_payments.filter((p) => p.due_date.startsWith('2027-02'))
    const loan = heldAsBefore()
    vi.spyOn(req.kl, 'graph').mockResolvedValue({ loans: [] }) // this site has no answer: the page asks Kiva
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ loans: [withSchedule(february)] })))
    askKivaDirectly()
    await refresh(loan)

    expect(loan.kl_repayments!.map((m) => m.display)).toEqual(['Feb-2027'])
    expect(loan.kls_half_back).toEqual(new Date(Date.UTC(2027, 1, 1)))
    expect(loan.kls_75_back).toBeNull()
    expect(loan.kls_75_back_actual).toBeNull()
    expect(loan.kls_final_repayment).toEqual(new Date('2027-02-01T08:00:00Z'))
    expect(loan.kls_repaid_in).toBe(2)
  })

  it('the loan page reads its countdown from the months it draws, when the catalog still counts another schedule', async () => {
    // The server answers /graphql from Kiva's recorded answer (April), running in UTC as on Heroku;
    // the page's catalog held the loan as an earlier reading had it: final 1 March, 3 months left.
    const data = await graphqlAnswer(kivaLoan())
    const loan = heldAsBefore()
    vi.spyOn(req.kl, 'graph').mockResolvedValue(data)
    await refresh(loan)
    expect(loan.kl_repayments!.map((m) => m.display)).toEqual(['Feb-2027', 'Mar-2027', 'Apr-2027'])

    showLoan(loan)
    await waitFor(() => expect(chartMonths()).toEqual(['Feb 2027', 'Mar 2027', 'Apr 2027']), { timeout: 4000 })
    expect(lineAfter('55% back:')).toBe('Feb 2027')
    expect(lineAfter('Final:')).toBe('Apr 2027')
    expect(lineAfter('Final Repayment In')).toBe('4 months') // not the catalog's 3
  })

  it.each([['left out', undefined], ['null', null]])('loses its old facts when Kiva answers with scheduled payments %s', async (_how, payments) => {
    const raw = kivaLoan() as { terms: Record<string, unknown> }
    if (payments === undefined) delete raw.terms.scheduled_payments
    else raw.terms.scheduled_payments = payments
    const loan = heldAsBefore()
    vi.spyOn(req.kl, 'graph').mockResolvedValue({ loans: [] })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ loans: [raw] })))
    askKivaDirectly()
    await refresh(loan)

    expect(loan.kl_repayments).toEqual([])
    expect(loan.kls_final_repayment).toBeNull()
    expect(loan.kls_half_back).toBeNull()
    expect(loan.kls_repaid_in).toBeUndefined()
  })

  it('a new month recounts the months left and re-runs the search, and a recount that changes nothing does not', () => {
    const loan = servedByKivaLens('UTC') // December: 4 months to April
    const subject = new Loans()
    made.push(subject)
    subject.loansFromKiva = [loan]
    const heard: NotifyMessage[] = []
    subject.onNotify((msg) => heard.push(msg))
    vi.setSystemTime(new Date('2027-01-02T18:00:00Z'))
    subject.recountMonthsLeft()
    expect(loan.kls_repaid_in).toBe(3)
    expect(heard).toEqual([{ background_updated: 1 }])
    subject.recountMonthsLeft()
    expect(heard).toHaveLength(1)
  })

  it('a refresh of loans straight from Kiva that changes a schedule clears what it no longer has and re-runs the search', async () => {
    const loan = heldAsBefore() // final 1 March, 3 months left
    const subject = new Loans()
    made.push(subject)
    subject.indexedLoans[loan.id] = loan
    const heard: NotifyMessage[] = []
    subject.onNotify((msg) => heard.push(msg))
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ loans: [withSchedule([])] })))
    await subject.refreshLoans([loan.id])

    expect(loan.kls_final_repayment).toBeNull()
    expect(loan.kls_repaid_in).toBeUndefined()
    expect(heard.filter((m) => m.background_updated)).toEqual([{ background_updated: 1 }])
  })

  it('a basket refresh from Kiva that changes a schedule re-runs the search, and one that changes nothing does not', async () => {
    const loan = heldAsBefore() // final 1 March, 3 months left: a "repaid within 3 months" search holds it
    const subject = new Loans()
    made.push(subject)
    subject.indexedLoans[loan.id] = loan
    const heard: NotifyMessage[] = []
    subject.onNotify((msg) => heard.push(msg))
    vi.spyOn(req.kl, 'graph').mockResolvedValue({ loans: [] }) // this site has no answer: the page asks Kiva
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ loans: [kivaLoan()] })))
    askKivaDirectly()
    await subject.fetchDescrAndRepayments([loan])
    expect(loan.kls_repaid_in).toBe(4)
    expect(heard.filter((m) => m.background_updated)).toEqual([{ background_updated: 1 }])

    await subject.fetchDescrAndRepayments([loan])
    expect(heard.filter((m) => m.background_updated)).toHaveLength(1)
  })
})

describe('what the server sends, read by a page loaded before this release', () => {
  it('a refreshed loan’s answer puts no strings in the fields that page holds as Dates', async () => {
    const [answer] = (await graphqlAnswer(kivaLoan())).loans
    const before = heldAsBefore()
    Object.assign(before, answer) // how that page merged an answer
    expect(before.kls_final_repayment).toBeInstanceOf(Date)
    expect(before.kls_half_back).toBeInstanceOf(Date)
  })

  it('leaves a milestone the schedule never reaches out of the catalog pages, rather than null', () => {
    const february = (kivaLoan() as { terms: { scheduled_payments: Array<{ due_date: string }> } })
      .terms.scheduled_payments.filter((p) => p.due_date.startsWith('2027-02'))
    const page = inZone('UTC', () => compressLoan(processLoan(withSchedule(february)).loan)) as Record<string, unknown>
    expect(page).not.toHaveProperty('kls_75_back')
    expect(page).not.toHaveProperty('kls_75_back_actual')
    expect(page.kls_half_back).toEqual(new Date(Date.UTC(2027, 1, 1)))
  })
})
