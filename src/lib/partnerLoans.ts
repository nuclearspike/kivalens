import type { Criteria, KivaLoan } from '../types'

/**
 * The search a field partner's Show loans starts, before Reset is put under it
 * (startFresh / freshThen): that partner, in MFI Only, and with a sector when the
 * lender chose one bar of the partner's sector chart. MFI Only because partner
 * filters apply only there (Reset's Both would leave the partner inert), and a
 * field partner's loans are MFI loans.
 */
export function partnerLoansSearch(partnerId: number, sector?: string): Criteria {
  return {
    loan: sector ? { sector } : {},
    partner: { direct: 'mfi', partners: String(partnerId) },
    portfolio: {},
  }
}

export interface SectorCount {
  /** The sector as Kiva names it and the search filters on it; '' for a loan without one. */
  sector: string
  count: number
}

/**
 * The loans a partner's search finds, by sector, most first (ties by name, so the
 * order does not change between renders). The sector filter keeps exactly the loans
 * whose sector is the one chosen, so each count is what that sector's search finds.
 */
export function countBySector(loans: readonly KivaLoan[]): SectorCount[] {
  const counts = new Map<string, number>()
  for (const loan of loans) {
    const sector = typeof loan.sector === 'string' ? loan.sector : ''
    counts.set(sector, (counts.get(sector) ?? 0) + 1)
  }
  return [...counts]
    .map(([sector, count]) => ({ sector, count }))
    .sort((a, b) => b.count - a.count || a.sector.localeCompare(b.sector))
}
