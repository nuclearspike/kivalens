import { createContext } from 'react'
import { reasonOf, reportProblem } from './reportProblem'

// The search summary can request an otherwise hidden default, e.g. Sort.
// Once the link places focus, the normal focus rule takes over.
export const RequestedCriterion = createContext<string | undefined>(undefined)

export type CriteriaGroup = 'loan' | 'partner' | 'portfolio'
export interface LayoutPreference {
  order: string[]
  hidden: string[]
}
export type Layout = Partial<Record<CriteriaGroup, LayoutPreference>>
export const LAYOUT_KEY = 'kl_criteria_layout_v1'
export const DEFAULT_LAYOUT: LayoutPreference = { order: [], hidden: [] }

function keys(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('Invalid criteria layout')
  return [...new Set(value.filter((key): key is string => typeof key === 'string'))]
}

// Only field names belong here. Search values, URLs, feeds and history are independent.
export function readLayout(): Layout {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    if (!raw) return {}
    const saved = JSON.parse(raw)
    const layout: Layout = {}
    for (const group of ['loan', 'partner', 'portfolio'] as const) {
      const tab = saved[group]
      if (tab) layout[group] = { order: keys(tab.order), hidden: keys(tab.hidden) }
    }
    return layout
  } catch (error) {
    reportProblem('Read criteria layout: ' + reasonOf(error))
    return {}
  }
}

export function saveLayout(layout: Layout): boolean {
  try {
    if (Object.keys(layout).length) localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout))
    else localStorage.removeItem(LAYOUT_KEY)
    return true
  } catch (error) {
    reportProblem('Save criteria layout: ' + reasonOf(error))
    return false
  }
}

// Only real, available controls can render. New fields follow the user's
// order in their original relative order. Conditional fields keep their slot.
export function orderedFields<T extends { key: string }>(fields: T[], order: string[]): T[] {
  if (!order.length) return fields
  const rank = new Map(order.map((key, index) => [key, index]))
  return [...fields].sort((a, b) => (rank.get(a.key) ?? order.length) - (rank.get(b.key) ?? order.length))
}

export function moveField(tab: LayoutPreference, visible: string[], from: number, to: number): LayoutPreference {
  if (from === to || to < 0 || to >= visible.length || from < 0 || from >= visible.length) return tab
  const next = [...visible]
  next.splice(to, 0, ...next.splice(from, 1))
  const present = new Set(visible)
  let i = 0
  const order = [...new Set([...tab.order, ...visible])].map(key => present.has(key) ? next[i++] : key)
  return { ...tab, order }
}
