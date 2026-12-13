/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Loans, LoanBatch, LoansSearch } from './kiva'
import { recorded } from '../test/upstream'
import { req } from './kivajs/req'
import type { KivaLoan } from '../types'
import { held } from '../test/lateWork'

const stale = () => ({ id: 3237744, name: 'Francisco', status: 'fundraising', loan_amount: 175,
  funded_amount: 100, basket_amount: 0, kl_still_needed: 75,
  description: { languages: ['en'], texts: {} }, kl_repayments: [], kl_processed: new Date(),
}) as unknown as KivaLoan

// Each catalog a case makes runs queue intervals until it is killed.
const made: Loans[] = []
const catalog = () => {
  const loans = new Loans()
  made.push(loans)
  return loans
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const loans of made.splice(0)) loans.kill()
})

describe('overlapping loan reads', () => {
  function example() {
    const answers = recorded('kiva-loan-details-closed.json')
    const open = answers.earlier![0] as unknown as KivaLoan
    const closed = answers.loans!.find(l => l.id === open.id)! as unknown as KivaLoan
    const loan = { ...open, kl_processed: new Date() } as KivaLoan
    const kl = catalog()
    kl.setKivaLoans([loan])
    return { kl, loan, open, closed }
  }

  it.each(['basket', 'selection', 'single', 'batch', 'resync', 'notice', 'reset'])(
    'an older %s reply cannot reopen a loan after a confirmed closure', async (path) => {
      const { kl, loan, open, closed } = example()
      const late = held<KivaLoan[]>()
      const graph = vi.spyOn(req.kl, 'graph')
      if (path === 'basket' || path === 'selection')
        graph.mockReturnValueOnce(late.promise.then(loans => ({ loans })))
      graph.mockResolvedValue({ loans: [closed] })
      vi.spyOn(kl, 'getLoanFromKiva').mockReturnValue(late.promise.then(rows => rows[0]))
      vi.spyOn(LoanBatch.prototype, 'start').mockReturnValue(late.promise)
      vi.spyOn(LoansSearch.prototype, 'start').mockReturnValue(late.promise)
      const first = path === 'single' ? kl.refreshLoan(loan)
        : path === 'batch' ? kl.refreshLoans([loan.id])
        : path === 'resync' ? kl.backgroundResync()
        : path === 'notice' ? kl.newLoanNotice([loan.id])
        : path === 'reset' ? kl.searchKiva()
        : kl.fetchDescrAndRepayments(path === 'basket' ? [loan] : loan)
      await kl.fetchDescrAndRepayments(loan)
      expect(loan.status).toBe('funded')
      const updates: unknown[] = []
      kl.onNotify(m => { if (m.loan_updated || m.new_loans) updates.push(m) })
      late.resolve([{ ...open, kl_processed: new Date() } as KivaLoan])
      await first
      expect(kl.getById(loan.id)).toMatchObject({ status: 'funded', funded_amount: closed.funded_amount, kl_still_needed: 0 })
      expect(updates).toEqual([])
    },
  )

  it('a late closed reply cannot erase a more recent verified open status', async () => {
    const { kl, loan, open, closed } = example()
    const late = held<KivaLoan>()
    vi.spyOn(kl, 'getLoanFromKiva').mockReturnValueOnce(late.promise)
    const first = kl.refreshLoan(loan)
    vi.spyOn(req.kl, 'graph').mockResolvedValue({ loans: [open] })
    await kl.fetchDescrAndRepayments(loan)
    late.resolve(closed)
    await first
    expect(loan.status).toBe('fundraising')
    expect(kl.runningTotals.funded_loans).toBe(0)
  })

  it('a failed newer request does not suppress a valid reply', async () => {
    const { kl, loan, closed } = example()
    const late = held<KivaLoan>()
    vi.spyOn(kl, 'getLoanFromKiva').mockReturnValueOnce(late.promise).mockRejectedValueOnce(new Error('offline'))
    const first = kl.refreshLoan(loan)
    await expect(kl.refreshLoan(loan)).rejects.toThrow('offline')
    late.resolve(closed)
    await first
    expect(loan.status).toBe('funded')
  })

  it('applies the other loan in a late basket reply and skips the obsolete fallback', async () => {
    const { kl, loan, closed } = example()
    const expired = recorded('kiva-loan-details-closed.json').loans!.find(l => l.status === 'expired')! as unknown as KivaLoan
    const other = { ...expired, status: 'fundraising', kl_processed: new Date() } as KivaLoan
    kl.setKivaLoans([other], false)
    const late = held<{ loans: KivaLoan[] }>()
    vi.spyOn(req.kl, 'graph').mockReturnValueOnce(late.promise).mockResolvedValue({ loans: [closed] })
    const fallback = vi.spyOn(kl, 'getLoanFromKiva').mockRejectedValue(new Error('obsolete'))
    const first = kl.fetchDescrAndRepayments([loan, other])
    await kl.fetchDescrAndRepayments(loan)
    late.resolve({ loans: [expired] })
    await first
    expect(fallback).not.toHaveBeenCalled()
    expect(loan.status).toBe('funded')
    expect(other.status).toBe('expired')
  })

  it('a late batch cannot insert a loan again after the page removes it', async () => {
    const { kl, loan, open, closed } = example()
    const late = held<KivaLoan[]>()
    vi.spyOn(LoanBatch.prototype, 'start').mockReturnValue(late.promise)
    const first = kl.refreshLoans([loan.id])
    vi.spyOn(req.kl, 'graph').mockResolvedValue({ loans: [closed] })
    await kl.fetchDescrAndRepayments(loan)
    kl.pruneNonFundraising()
    late.resolve([{ ...open, kl_processed: new Date() } as KivaLoan])
    await first
    expect(kl.getById(loan.id)).toBeUndefined()
  })
})

describe('web borrower selection lifecycle', () => {
  it('checks Kiva when KL drops the selected borrower and updates the current funding status', async () => {
    const subject = catalog()
    const loan = stale()
    subject.indexedLoans[loan.id] = loan
    vi.spyOn(req.kl, 'graph').mockResolvedValue({ loans: [] })
    const fallback = vi.spyOn(subject, 'getLoanFromKiva').mockResolvedValue({ ...loan,
      status: 'funded', funded_amount: 175, description: { languages: ['en'], texts: { en: 'His solar kit.' } },
    })
    await subject.fetchDescrAndRepayments(loan)
    expect(fallback).toHaveBeenCalledWith(3237744)
    expect(loan).toMatchObject({ status: 'funded', funded_amount: 175, kl_still_needed: 0,
      description: { texts: { en: 'His solar kit.' } } })
  })

  it('rejects unverified details without changing fundraising into a fabricated terminal state', async () => {
    const subject = catalog()
    const loan = stale()
    subject.indexedLoans[loan.id] = loan
    vi.spyOn(req.kl, 'graph').mockResolvedValue({ loans: [] })
    vi.spyOn(subject, 'getLoanFromKiva').mockRejectedValue(new Error('offline'))
    const reported: string[] = []
    vi.stubGlobal('reportError', (error: unknown) => { reported.push((error as Error).message) })
    try {
      await expect(subject.fetchDescrAndRepayments(loan)).rejects.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
    expect(loan.status).toBe('fundraising')
    expect(loan.funded_amount).toBe(100)
    // The page shows the loan as not checked; the error collector hears why, once.
    expect(reported).toEqual(['Checking loan details with Kiva failed: offline'])
  })

  it('a catalog killed while it looks a loan up on this site asks Kiva for nothing', async () => {
    const subject = catalog()
    const loan = stale()
    subject.indexedLoans[loan.id] = loan
    const lookup = held<{ loans: never[] }>()
    vi.spyOn(req.kl, 'graph').mockReturnValue(lookup.promise)
    const fromKiva = vi.spyOn(subject, 'getLoanFromKiva')
    const heard: unknown[] = []
    subject.onNotify((message) => { heard.push(message) })
    const checking = subject.fetchDescrAndRepayments(loan)
    subject.kill()
    lookup.resolve({ loans: [] })
    await checking
    expect(fromKiva).not.toHaveBeenCalled()
    // Nothing was checked, so nothing is announced.
    expect(heard).toEqual([])
  })

  it("a catalog killed while it checks several loans with Kiva takes no further loan of them", async () => {
    const subject = catalog()
    const loans = [1, 2, 3, 4, 5].map((n) => ({ ...stale(), id: 3237740 + n }) as KivaLoan)
    for (const loan of loans) subject.indexedLoans[loan.id] = loan
    vi.spyOn(req.kl, 'graph').mockResolvedValue({ loans: [] })
    const answers = loans.map(() => held<never>())
    // An answer nobody asked for is rejected below too; that is not a failure of the case.
    for (const answer of answers) answer.promise.catch(() => {})
    const fromKiva = vi.spyOn(subject, 'getLoanFromKiva').mockImplementation((id: number) => answers[loans.findIndex((l) => l.id === id)].promise)
    const checking = subject.fetchDescrAndRepayments(loans).catch(() => {})
    // Four at a time: the fifth waits for one of them.
    await vi.waitFor(() => expect(fromKiva).toHaveBeenCalledTimes(4))
    subject.kill()
    // Every answer comes back (the fifth is asked for only by a worker that goes on after kill).
    for (const answer of answers) answer.reject(new Error('offline'))
    await checking
    expect(fromKiva).toHaveBeenCalledTimes(4)
  })
})
