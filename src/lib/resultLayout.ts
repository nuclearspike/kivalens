import type { LayoutPreference } from './layoutFields'
import { reasonOf, reportProblem } from './reportProblem'

export const detailLabels = {
  name: 'name', country: 'mix_label_country', sector: 'mix_label_sector',
  needed: 'still_needed', term: 'repaid_months', activity: 'mix_label_activity',
  use: 'layout_purpose', amount: 'loan_amount_dollar', borrowers: 'borrower_count',
} as const
export type Detail = keyof typeof detailLabels
type DefaultResultMode = 'basic' | 'detailed'
export type ResultMode = DefaultResultMode | 'custom'
export interface CardTemplate extends LayoutPreference {
  photo: 'left' | 'top' | 'cover' | 'none'
  columns: 1 | 2
  height: number
}
export interface ResultLayout {
  mode: ResultMode
  custom?: CardTemplate
}

const key = 'kl_result_layout_v1'
export const defaultCard: CardTemplate = {
  photo: 'left', columns: 1, height: 172,
  order: Object.keys(detailLabels), hidden: ['activity', 'use', 'amount', 'borrowers'],
}
export const maxCardHeight = 480

export function visibleDetails(card: CardTemplate) {
  return card.order.filter(field => !card.hidden.includes(field)) as Detail[]
}

// Reserve a line per detail and two for the name and purpose. A new field must
// never vanish below the card. Remember the preferred height if it fits again.
export function minimumHeight(card: CardTemplate, compare = false) {
  const text = visibleDetails(card).reduce((sum, field) =>
    sum + (field === 'name' || field === 'use' ? 44 : 24), 16)
  const extra = card.photo === 'top' ? 96 : card.photo === 'cover' ? 64 : compare && card.photo === 'none' ? 40 : 0
  return Math.max(88, text + extra)
}

export function cardHeight(card: CardTemplate, compare = false) {
  return Math.max(card.height, minimumHeight(card, compare))
}

export function parseResultLayout(raw: string | null, defaultMode: DefaultResultMode = 'basic'): ResultLayout {
  if (!raw) return { mode: defaultMode }
  const { mode, custom } = JSON.parse(raw)
  if (mode !== 'basic' && mode !== 'detailed' && mode !== 'custom') throw new Error('Invalid result layout')
  if (!custom && mode !== 'custom') return { mode }
  if (!custom || !Array.isArray(custom.order) || !Array.isArray(custom.hidden) ||
      !['left', 'top', 'cover', 'none'].includes(custom.photo) || ![1, 2].includes(custom.columns) ||
      !Number.isInteger(custom.height) || custom.height < 88 || custom.height > maxCardHeight) {
    throw new Error('Invalid card template')
  }
  const known = (field: string) => defaultCard.order.includes(field)
  const order = [...new Set<string>([...custom.order.filter(known), ...defaultCard.order])]
  const hidden = order.filter(field => custom.hidden.includes(field))
  if (hidden.length === order.length) throw new Error('Empty card template')
  return { mode, custom: { order, hidden, photo: custom.photo, height: custom.height, columns: custom.columns } }
}

export function readResultLayout(defaultMode: DefaultResultMode): ResultLayout {
  try {
    return parseResultLayout(localStorage.getItem(key), defaultMode)
  } catch (error) {
    reportProblem('Read result layout: ' + reasonOf(error))
    return { mode: defaultMode }
  }
}

export function saveResultLayout(layout: ResultLayout) {
  try {
    localStorage.setItem(key, JSON.stringify(layout))
    return true
  } catch (error) {
    reportProblem('Save result layout: ' + reasonOf(error))
    return false
  }
}
