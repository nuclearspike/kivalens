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

/**
 * How high each bar's row is, in pixels: every chart gives each bar the same height and
 * its label the same column, so the six read as one set whatever number of bars each
 * has, and a chart's height is known before its figures arrive. main.scss holds .kl-bar
 * to it (chartFocus.test.ts).
 */
export const BAR_ROW_PX = 30

/** Kiva's partner id for loans with no field partner (its lookup names it null). */
export const DIRECT_PARTNER_ID = '-1'

export interface BreakdownRow {
  id: string
  /** The slice's name as Kiva sent it, in English (a partner's own name): what a search matches. */
  slice: string
  /** The name shown, in the lender's language. */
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
      slice: String(slice.name ?? slice.id),
      value: slice.value,
      percent: slice.percent,
      name:
        sliceBy === 'partner' && String(slice.id) === DIRECT_PARTNER_ID
          ? names.direct
          : localizeSliceName(sliceBy, String(slice.name ?? slice.id), names.data),
    }))
  return { rows, sliceCount: slices.length }
}

/** What a chart takes up: how many bars, and whether its "Showing the top 12 of N." note shows. */
export interface BreakdownShape {
  rows: number
  cut: boolean
}

export function shapeOf(breakdown: Breakdown): BreakdownShape {
  return { rows: breakdown.rows.length, cut: breakdown.sliceCount > breakdown.rows.length }
}

/**
 * The room a chart holds before its figures have ever been seen in this browser: every bucket
 * Kiva lists where that list is short (3 genders, 10 regions), else a full chart and its note.
 * A lender with fewer loans fills less; the shape seen is remembered for the next visit.
 */
export const FIRST_SHAPES: Record<LendingBreakdown, BreakdownShape> = {
  sector: { rows: BREAKDOWN_ROWS, cut: true },
  country: { rows: BREAKDOWN_ROWS, cut: true },
  activity: { rows: BREAKDOWN_ROWS, cut: true },
  region: { rows: 10, cut: false },
  gender: { rows: 3, cut: false },
  partner: { rows: BREAKDOWN_ROWS, cut: true },
}

// The shapes last seen, whoever the lender was: a size to hold, nothing about the lender.
const SHAPES_KEY = 'kl_your_lending_shapes'

function isShape(value: unknown): value is BreakdownShape {
  const shape = value as BreakdownShape | null
  return !!shape && Number.isInteger(shape.rows) && shape.rows >= 0 && shape.rows <= BREAKDOWN_ROWS && typeof shape.cut === 'boolean'
}

/** The room to hold for a chart on its way. Browser storage that cannot be read gives the first-visit shape. */
export function expectedShape(sliceBy: LendingBreakdown): BreakdownShape {
  try {
    const remembered = (JSON.parse(localStorage.getItem(SHAPES_KEY) ?? '{}') as Record<string, unknown>)[sliceBy]
    if (isShape(remembered)) return remembered
  } catch {
    // Unreadable storage holds nothing: the first-visit shape stands.
  }
  return FIRST_SHAPES[sliceBy]
}

/** Keeps a chart's shape for the next visit. Storage that cannot be written only costs that. */
export function rememberShape(sliceBy: LendingBreakdown, shape: BreakdownShape): void {
  try {
    let shapes: Record<string, unknown> = {}
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(SHAPES_KEY) ?? '{}')
      // Anything else under the key (unreadable, or not an object) is replaced, not kept forever.
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) shapes = stored as Record<string, unknown>
    } catch {
      // Unreadable: start again from this shape.
    }
    localStorage.setItem(SHAPES_KEY, JSON.stringify({ ...shapes, [sliceBy]: shape }))
  } catch {
    // Storage that cannot be written: the next visit holds the first-visit shape.
  }
}
