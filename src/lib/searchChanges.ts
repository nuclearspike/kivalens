import type { Criteria } from '../types'
import { shouldRunSearch } from './freshCriteria'
import { activeCriteria, type ActiveCrit } from './criteriaActive'
import { LOAN_SLIDERS, PARTNER_SLIDERS, withDataMax } from './sliderConfig'

export interface Change {
  id: string
  criteria: Criteria
  count: number
}

export function withoutLine(c: Criteria, id: string): Criteria | undefined {
  if (id === 'loan.sort') {
    const loan = { ...c.loan }
    delete loan.sort
    return { ...c, loan }
  }
  if (id === 'portfolio.include') {
    return { ...c, portfolio: { ...c.portfolio, exclude_portfolio_loans: 'true' } }
  }
  // A setting kept while disabled can still be cleared. Resolve the field
  // in MFI mode but apply the removal to the original search, mode intact.
  const field = activeCriteria(c).find(a => a.id === id)
    ?? activeCriteria({ ...c, partner: { ...c.partner, direct: 'mfi' } }).find(a => a.id === id)
  return field?.without(c)
}

// Changing just one bound is monotone in the number of matches (also after
// group and result limits). Find the first selectable value that helps.
// Yield after each filter pass so the page can interrupt a long search.
function* closest(
  c: Criteria, field: ActiveCrit, side: 'min' | 'max', current: number,
  maxima: Record<string, number>, count: (criteria: Criteria) => number,
): Generator<null, (Change & { steps: number }) | null> {
  const bound = field.range?.[side]
  if (bound == null) return null
  const [group, key] = field.id.split('.') as ['loan' | 'partner', string]
  const base = (group === 'loan' ? LOAN_SLIDERS : PARTNER_SLIDERS)[key]
  if (!base) return null
  const { min, max, step = 1 } = withDataMax(base, maxima[key])
  const direction = side === 'min' ? -1 : 1
  const edge = side === 'min' ? min : max
  const distance = direction * (edge - bound) / step
  let low = 1
  let high = Math.ceil(distance - 1e-8)
  if (high < 1 || !Number.isSafeInteger(high)) return null
  let best = null
  // Probe the adjacent stop first. Exponential steps avoid a long scan when
  // the slider covers hundreds of stops.
  let steps = 1
  while (low <= high) {
    const value = Number((edge - direction * (Math.ceil(distance - 1e-8) - steps) * step).toFixed(8))
    const next = { ...c, [group]: { ...c[group], [key + '_' + side]: value } }
    const total = count(next)
    yield null
    if (total > current) {
      best = { id: field.id, criteria: next, count: total, steps }
      high = steps - 1
    } else low = steps + 1
    steps = best ? Math.floor((low + high) / 2) : Math.min(high, steps * 2)
  }
  return best
}

export function* searchChanges(
  c: Criteria, ids: string[], current: number, maxima: Record<string, number>,
  count: (criteria: Criteria) => number, suggest: boolean, showAll = false,
): Generator<null | { change: Change; kind: 'remove' | 'adjust' }> {
  const active = activeCriteria(c)
  const ranges: ActiveCrit[] = []
  for (const id of ids) {
    const criteria = withoutLine(c, id)
    if (!criteria) continue
    // Removing the last filter leaves the list idle. Do not promise a
    // full catalog, but still look for a less restrictive range.
    const total = shouldRunSearch(criteria, showAll) ? count(criteria) : undefined
    if (total !== undefined) yield { kind: 'remove', change: { id, criteria, count: total } }
    const field = active.find(a => a.id === id)
    if (suggest && (total === undefined || total > current) && field?.range) ranges.push(field)
  }
  for (const field of ranges) {
    const lower = yield* closest(c, field, 'min', current, maxima, count)
    const upper = yield* closest(c, field, 'max', current, maxima, count)
    const change = !lower || (upper && upper.steps < lower.steps) ? upper : lower
    if (change) yield { kind: 'adjust', change }
  }
}
