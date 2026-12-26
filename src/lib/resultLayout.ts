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
export interface NamedLayout {
  name: string
  card: CardTemplate
}
export interface ResultLayout {
  mode: ResultMode
  layouts: NamedLayout[]
  selected?: string
}

export const resultLayoutKey = 'kl_result_layout_v1'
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

function parseCard(custom: CardTemplate): CardTemplate {
  if (!custom || !Array.isArray(custom.order) || !Array.isArray(custom.hidden) ||
      !['left', 'top', 'cover', 'none'].includes(custom.photo) || ![1, 2].includes(custom.columns) ||
      !Number.isInteger(custom.height) || custom.height < 88 || custom.height > maxCardHeight) {
    throw new Error('Invalid card template')
  }
  const known = (field: string) => defaultCard.order.includes(field)
  const order = [...new Set<string>([...custom.order.filter(known), ...defaultCard.order])]
  const hidden = order.filter(field => custom.hidden.includes(field))
  if (hidden.length === order.length) throw new Error('Empty card template')
  return { order, hidden, photo: custom.photo, height: custom.height, columns: custom.columns }
}

function nameKey(name: string) {
  return name.trim().normalize().toLowerCase()
}

export function nameInUse(layouts: NamedLayout[], name: string, except?: string) {
  return layouts.some(item => item.name !== except && nameKey(item.name) === nameKey(name))
}

export function nextName(layouts: NamedLayout[], base: string) {
  let name = base
  for (let i = 2; nameInUse(layouts, name); i++) name = base + ' ' + i
  return name
}

// A designer or delete confirmation can outlive a change in another tab.
export function hasDesign(layouts: NamedLayout[], design: NamedLayout) {
  const card = layouts.find(item => item.name === design.name)?.card
  const original = design.card
  return !!card && card.photo === original.photo && card.columns === original.columns &&
    card.height === original.height && card.order.join() === original.order.join() &&
    card.hidden.join() === original.hidden.join()
}

export function saveDesign(layouts: NamedLayout[], design: NamedLayout, replace?: string): ResultLayout {
  const name = design.name.trim()
  if (!name || nameInUse(layouts, name, replace)) throw new Error('Invalid layout name')
  const next = { name, card: design.card }
  return {
    mode: 'custom', selected: name,
    layouts: replace ? layouts.map(item => item.name === replace ? next : item) : [...layouts, next],
  }
}

export function deleteDesign(layout: ResultLayout, name: string): ResultLayout {
  const layouts = layout.layouts.filter(item => item.name !== name)
  const selected = layout.selected === name ? layouts[0]?.name : layout.selected
  return { layouts, selected, mode: !selected && layout.mode === 'custom' ? 'detailed' : layout.mode }
}

// The previous release stored a single unnamed template, even in Basic or Detailed.
// Only write the new format after the lender acts on their layouts.
export function parseResultLayout(raw: string | null, defaultMode: DefaultResultMode, firstName: string): ResultLayout {
  if (!raw) return { mode: defaultMode, layouts: [] }
  const { mode, custom, layouts: saved, selected } = JSON.parse(raw)
  if (mode !== 'basic' && mode !== 'detailed' && mode !== 'custom') throw new Error('Invalid result layout')
  if (custom && saved === undefined) {
    return { mode, selected: firstName, layouts: [{ name: firstName, card: parseCard(custom) }] }
  }
  if (saved !== undefined && !Array.isArray(saved)) throw new Error('Invalid layout list')
  const layouts: NamedLayout[] = []
  for (const item of saved ?? []) {
    if (typeof item?.name !== 'string' || !item.name.trim() || nameInUse(layouts, item.name)) {
      throw new Error('Invalid layout name')
    }
    layouts.push({ name: item.name.trim(), card: parseCard(item.card) })
  }
  if (mode === 'custom' && !layouts.length) throw new Error('Missing custom layout')
  return { mode, layouts, selected: layouts.find(item => item.name === selected)?.name ?? layouts[0]?.name }
}

export function readResultLayout(defaultMode: DefaultResultMode, firstName: string): ResultLayout {
  try {
    return parseResultLayout(localStorage.getItem(resultLayoutKey), defaultMode, firstName)
  } catch (error) {
    reportProblem('Read result layout: ' + reasonOf(error))
    return { mode: defaultMode, layouts: [] }
  }
}

export function saveResultLayout(layout: ResultLayout) {
  try {
    localStorage.setItem(resultLayoutKey, JSON.stringify(layout.layouts.length ? layout : { mode: layout.mode }))
    return true
  } catch (error) {
    reportProblem('Save result layout: ' + reasonOf(error))
    return false
  }
}
