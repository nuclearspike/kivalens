import { useEffect, useRef, useState } from 'react'
import { binIndex, type BinSpec, type RangeTotal } from '../../server/loanFilter.mjs'
import { barCentre } from '../lib/rangeHistogram'
import { hintRangeText, hintSpanText, type RangeHint } from '../lib/rangeHints'
import { pluralCategory } from '../lib/pluralCategory'
import { useI18n } from '../i18n'
import { useHistogramHover } from './useHistogramHover'

// How long the two-line tip stays after a handle is let go (or a key is released),
// so the total it settled on can be read. A pointer drag shows it throughout; a
// keyboard step would otherwise flash it for a single frame.
const LINGER_MS = 1400

export interface RangeReadoutOptions {
  /** What matches, per bar: the heights drawn. */
  bins?: readonly number[]
  /** With result caps: per bar, what choosing that bar alone would return (rangeDistributions' shown). */
  shownBins?: readonly number[]
  spec: BinSpec
  min: number
  max: number
  step: number
  /** The handles' live values. */
  lo: number
  hi: number
  hint?: RangeHint
  /** What the counts are counts of: picks "… loans" or "… partners". */
  unit: 'loans' | 'partners'
  /** Exact total for a candidate range (null = no limit at that end); omit to show the first line only. */
  totalFor?: (min: number | null, max: number | null) => RangeTotal | number | null
  /** The search's result caps in words (resultCapsText): said under a count they reduce. */
  capsText?: string | null
}

/**
 * The hint above a range slider's histogram.
 *
 * Pointing at a bar: one line, that bar's values and count ("3 stars: 212 loans").
 * Moving a handle: the tip follows the handle. Line one is the bar the handle is
 * on; line two is what the whole range would return ("3.5–5 stars: 4,032 loans"),
 * so the effect of the move is known before it is let go.
 *
 * Every number is what choosing would return. When the search's result caps keep
 * fewer loans than match ("Limit to 1 per Country"), a line reads "14 of 212 loans"
 * and a note under the lines names the caps; the bars stay heights of what matches.
 */
export function useRangeReadout({ bins, shownBins, spec, min, max, step, lo, hi, hint, unit, totalFor, capsText }: RangeReadoutOptions) {
  const { t, number, currency, percent, locale } = useI18n()
  const { hoverBin, trackProps } = useHistogramHover(bins, spec)
  // Which handle is moving, and what its range would return: worked out in the
  // slider's change event, not while rendering.
  const [moving, setMoving] = useState<{ handle: 'min' | 'max'; total: RangeTotal | null } | null>(null)
  const linger = useRef(0)
  useEffect(() => () => window.clearTimeout(linger.current), [])

  const formatters = { t, number, currency, percent, pluralOf: (n: number) => pluralCategory(locale, n) }
  // A count the caps reduce reads "14 of 212 loans"; `capped` notes that one did.
  let capped = false
  const counted = (range: string, total: RangeTotal) => {
    const { shown: count, matching } = total
    if (count < matching) {
      capped = true
      return t('range_count_loans_capped', { range, count: number(count), matching: number(matching) })
    }
    const one = pluralCategory(locale, count) === 'one'
    const values = { range, count: number(count) }
    if (unit === 'partners') return one ? t('range_count_partners_one', values) : t('range_count_partners', values)
    return one ? t('range_count_loans_one', values) : t('range_count_loans', values)
  }
  // Per-bar counts through the caps are read only while the caps can be named: for a
  // paint after the lender removes a cap, the bars may still be the capped search's.
  const barTotal = (bin: number): RangeTotal => {
    const matching = bins?.[bin] ?? 0
    return { shown: (capsText ? shownBins?.[bin] : undefined) ?? matching, matching }
  }

  /** Call with the slider's new [min, max] on every change, before passing it on. */
  const noteChange = (next: readonly number[]) => {
    window.clearTimeout(linger.current)
    const handle = next[0] !== lo ? 'min' : next[1] !== hi ? 'max' : moving?.handle
    if (!handle) return
    const total = totalFor?.(next[0] <= min ? null : next[0], next[1] >= max ? null : next[1]) ?? null
    setMoving({ handle, total: typeof total === 'number' ? { shown: total, matching: total } : total })
  }
  const sliderProps = {
    onBeforeChange: () => window.clearTimeout(linger.current),
    onChangeComplete: () => {
      window.clearTimeout(linger.current)
      linger.current = window.setTimeout(() => setMoving(null), LINGER_MS)
    },
  }

  let tip: { at: number; lines: string[]; note: string | null } | null = null
  if (bins && moving) {
    const bin = binIndex(moving.handle === 'min' ? lo : hi, spec)
    if (bin >= 0 && bin < bins.length) {
      const lines = [counted(hintRangeText(spec, bin, step, hint, formatters), barTotal(bin))]
      if (moving.total != null) lines.push(counted(hintSpanText(lo, hi, { min, max, step }, hint, formatters), moving.total))
      tip = { at: barCentre(spec, bin), lines, note: null }
    }
  } else if (bins && hoverBin !== null) {
    tip = { at: barCentre(spec, hoverBin), lines: [counted(hintRangeText(spec, hoverBin, step, hint, formatters), barTotal(hoverBin))], note: null }
  }
  // A capped count never stands without the caps that reduced it.
  if (tip && capped) tip.note = capsText ?? null

  // The highlighted bar is the one the tip speaks about.
  const activeBin = bins && moving ? binIndex(moving.handle === 'min' ? lo : hi, spec) : hoverBin
  return { tip, activeBin: activeBin != null && activeBin >= 0 ? activeBin : null, trackProps, noteChange, sliderProps }
}
