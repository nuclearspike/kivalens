import { useEffect, useRef, useState } from 'react'
import { binIndex, rangeBound, type BinSpec, type RangeTotal } from '../../server/loanFilter.mjs'
import { barCentre } from '../lib/rangeHistogram'
import { decimalsOf, hintRangeText, hintSpanText, type RangeHint } from '../lib/rangeHints'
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
  step: number
  minVal: unknown
  maxVal: unknown
  onChange: (min: number | null, max: number | null) => void
  hint?: RangeHint
  /** What the counts are counts of: picks "… loans" or "… partners". */
  unit: 'loans' | 'partners'
  /** Exact total for a candidate range (null = no limit at that end); omit to show the first line only. */
  totalFor?: (min: number | null, max: number | null) => RangeTotal | number | null
  /** The search's result caps in words (resultCapsText): said under a count they reduce. */
  capsText?: string | null
}

/** A handle sits on the nearest stop, even when the exact bound is off the scale or between stops. */
function handlePosition(value: number, min: number, max: number, step: number): number {
  const clamped = Math.max(min, Math.min(max, value))
  const digits = Math.max(decimalsOf(min), decimalsOf(max), decimalsOf(step))
  const rounded = Number((min + Math.round((clamped - min) / step) * step).toFixed(digits))
  return max - clamped <= Math.abs(rounded - clamped) ? max : rounded
}

/**
 * The slider's handles and the hint above its histogram.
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
export function useRangeReadout({ bins, shownBins, capsText, spec, step, minVal, maxVal, hint, unit, totalFor, onChange }: RangeReadoutOptions) {
  const { t, number, currency, percent, locale } = useI18n()
  const { hoverBin, trackProps } = useHistogramHover(bins, spec)
  const { min, max } = spec
  const minBound = rangeBound(minVal)
  const maxBound = rangeBound(maxVal)
  const lo = minBound ?? min
  const hi = maxBound ?? max
  const positions = [handlePosition(lo, min, max, step), handlePosition(hi, min, max, step)].sort((a, b) => a - b)
  const displayMin = minBound === null ? t('min') : String(minBound)
  const displayMax = maxBound === null ? t('max') : String(maxBound)
  const [preview, setPreview] = useState<{
    handle: 'min' | 'max'
    minBound: number | null
    maxBound: number | null
    total: RangeTotal | null
  } | null>(null)
  const moving = preview?.minBound === minBound && preview.maxBound === maxBound ? preview : null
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


  const sliderProps = {
    min, max, step,
    value: positions,
    allowCross: false,
    ariaValueTextFormatterForHandle: [() => displayMin, () => displayMax],
    onChange: (next: number | number[]) => {
      if (!Array.isArray(next) || next.length !== 2) return
      let nextMin = minBound
      let nextMax = maxBound
      let handle: 'min' | 'max'

      // rc-slider returns both positions, including the snapped position of the
      // untouched handle. Only the moved handle can change its exact bound.
      if (next[0] !== positions[0]) {
        handle = 'min'
        nextMin = next[0] === min ? null : Math.min(next[0], maxBound ?? next[0])
      } else if (next[1] !== positions[1]) {
        handle = 'max'
        nextMax = next[1] === max ? null : Math.max(next[1], minBound ?? next[1])
      } else {
        return
      }

      window.clearTimeout(linger.current)
      const total = totalFor?.(nextMin, nextMax) ?? null
      setPreview({ handle, minBound: nextMin, maxBound: nextMax, total: typeof total === 'number' ? { shown: total, matching: total } : total })
      onChange(nextMin, nextMax)
    },
    onBeforeChange: () => window.clearTimeout(linger.current),
    onChangeComplete: () => {
      window.clearTimeout(linger.current)
      linger.current = window.setTimeout(() => setPreview(null), LINGER_MS)
    },
  }

  let tip: { at: number; lines: string[]; note: string | null } | null = null
  const activeBin = bins && moving ? binIndex(positions[moving.handle === 'min' ? 0 : 1], spec) : hoverBin
  if (bins && activeBin !== null && activeBin >= 0 && activeBin < bins.length) {
    const lines = [counted(hintRangeText(spec, activeBin, step, hint, formatters), barTotal(activeBin))]
    if (moving?.total != null) {
      lines.push(counted(hintSpanText(minBound, maxBound, { max, step }, hint, formatters), moving.total))
    }
    tip = { at: barCentre(spec, activeBin), lines, note: null }
  }
  // A capped count never stands without the caps that reduced it.
  if (tip && capped) tip.note = capsText ?? null

  return { tip, activeBin: activeBin != null && activeBin >= 0 ? activeBin : null, trackProps, sliderProps, lo, hi, displayMin, displayMax }
}
