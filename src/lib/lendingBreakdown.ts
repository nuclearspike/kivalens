import type { BalancerSlice } from '../stores/criteriaStore'
import { localizeSliceName } from './localizeSliceName'

// The Stats tab's "Your Lending" breakdowns, from the lender's portfolio figures that
// Kiva's SuperGraph returns (KivaLoans.loadBalancerData). Each chart counts loans, and
// each loan counts once per chart: the six answers all sum to the lender's loan count.

/** The charts in the order the page lays them out: two rows of three on a wide screen. */
export const LENDING_BREAKDOWNS = ['sector', 'country', 'activity', 'region', 'gender', 'partner'] as const
export type LendingBreakdown = (typeof LENDING_BREAKDOWNS)[number]

/** How many bars a chart draws; the rest are counted in its note. */
export const BREAKDOWN_ROWS = 12

/** Kiva's partner id for loans with no field partner (its lookup names it null). */
export const DIRECT_PARTNER_ID = '-1'

export interface BreakdownRow {
  id: string
  name: string
  value: number
  percent: number
}

export interface Breakdown {
  rows: BreakdownRow[]
  /** How many slices Kiva returned, so a chart can say it shows only the largest. */
  sliceCount: number
}

export interface BreakdownNames {
  /** Kiva data vocabulary (sector, country, region, gender names) in the lender's language. */
  data: (english: string) => string
  /** What the partner chart calls loans with no field partner. */
  direct: string
}

/**
 * The largest slices first, at most BREAKDOWN_ROWS of them, each named in the lender's
 * language. Partner names stay as Kiva gives them, and Kiva's "-1" partner, which has no
 * name, is the lender's Direct loans.
 */
export function lendingBreakdown(sliceBy: string, slices: readonly BalancerSlice[], names: BreakdownNames): Breakdown {
  const rows = [...slices]
    .sort((a, b) => b.value - a.value)
    .slice(0, BREAKDOWN_ROWS)
    .map((slice) => ({
      id: String(slice.id),
      value: slice.value,
      percent: slice.percent,
      name:
        sliceBy === 'partner' && String(slice.id) === DIRECT_PARTNER_ID
          ? names.direct
          : localizeSliceName(sliceBy, String(slice.name ?? slice.id), names.data),
    }))
  return { rows, sliceCount: slices.length }
}
