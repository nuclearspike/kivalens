import { createContext, useContext, useMemo, useState } from 'react'
import { reasonOf, reportProblem } from './reportProblem'
import { useUtilsStore } from '../stores/utilsStore'
import { isPreset, layoutFields, presets, type CriteriaGroup, type Preset, type LayoutPreference, type LayoutUsage } from './layoutFields'
export type { CriteriaGroup, LayoutPreference } from './layoutFields'

// The search summary can request an otherwise hidden default, e.g. Sort.
// Once the link places focus, the normal focus rule takes over.
export const RequestedCriterion = createContext<string | undefined>(undefined)

// A custom layout can start with a preset. Tabs the lender has not edited
// still use that preset, including any conditionally available fields.
export type Layout = Partial<Record<CriteriaGroup, LayoutPreference>> & { base?: Preset }
export type LayoutChoice = 'all' | Preset | 'custom'
export interface LayoutSettings {
  choice: LayoutChoice
  custom?: Layout
}
export const LAYOUT_KEY = 'kl_criteria_layout_v1'
export const defaultLayoutChoice = () => useUtilsStore.getState().defaultLayout ?? 'simple'
const DEFAULT_LAYOUT: LayoutPreference = { order: [], hidden: [] }

export function tabLayout(layout: Layout, group: CriteriaGroup, fields: { key: string }[]): LayoutPreference {
  const override = layout[group]
  if (override) return override
  if (!layout.base) return DEFAULT_LAYOUT
  const visible = presets[layout.base][group]
  // A saved country stays beside Region when Simple reveals the active filter.
  const order = layout.base === 'simple' && group === 'loan'
    ? visible.flatMap(key => key === 'region' ? [key, 'country_code'] : [key])
    : visible
  return { order, hidden: fields.map(f => f.key).filter(key => !visible.includes(key)) }
}

// Change only the checkboxes in this selection. Keep order, unavailable fields
// and untouched preset columns intact.
export function setFieldChecks<T extends { key: string }>(
  layout: LayoutPreference, fields: T[], checked: (field: T) => boolean,
): LayoutPreference {
  const hidden = new Set(layout.hidden)
  let changed = false
  for (const field of fields) {
    const show = checked(field)
    const visible = !hidden.has(field.key)
    if (visible === show) continue
    if (show) hidden.delete(field.key)
    else hidden.add(field.key)
    changed = true
  }
  return changed ? { ...layout, hidden: [...hidden] } : layout
}

function keys(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('Invalid criteria layout')
  return [...new Set(value.filter((key): key is string => typeof key === 'string'))]
}

// Only field names belong here. Search values, URLs, feeds and history are independent.
function readLayout(): LayoutSettings {
  try {
    return parseSettings(localStorage.getItem(LAYOUT_KEY))
  } catch (error) {
    reportProblem('Read criteria layout: ' + reasonOf(error))
    return { choice: defaultLayoutChoice() }
  }
}

function parseSettings(raw: string | null): LayoutSettings {
  if (!raw) return { choice: defaultLayoutChoice() }
  const saved = JSON.parse(raw)
  const layout: Layout = {}
  for (const group of ['loan', 'partner', 'portfolio'] as const) {
    const tab = saved[group]
    if (tab) layout[group] = { order: keys(tab.order), hidden: keys(tab.hidden) }
  }
  // Older layouts stored just the tabs. Selecting a preset keeps them intact.
  const custom = Object.keys(layout).length ? layout : undefined
  if (custom && isPreset(saved.base)) custom.base = saved.base
  // Preserve an old layout's Region visibility when it moves between tabs.
  // Copy the preset arrays before any edit. Keep the lender's other fields in order.
  const partner = custom?.partner
  if (custom && partner && (partner.order.includes('region') || partner.hidden.includes('region'))) {
    const loan = tabLayout(custom, 'loan', layoutFields.filter(f => f.group === 'loan'))
    const hidden = new Set(loan.hidden)
    if (partner.hidden.includes('region')) hidden.add('region')
    else hidden.delete('region')
    custom.loan = { order: [...loan.order], hidden: [...hidden] }
    partner.order = partner.order.filter(key => key !== 'region')
    partner.hidden = partner.hidden.filter(key => key !== 'region')
  }
  const order = custom?.loan?.order
  if (order?.includes('country_code') && !order.includes('region')) {
    order.splice(order.indexOf('country_code'), 0, 'region')
  }
  const choice = saved.choice === 'all' || isPreset(saved.choice) ? saved.choice : custom ? 'custom' : defaultLayoutChoice()
  return { choice, custom }
}

// A saved choice, independent of drafts, expanded rows and filters that
// appear temporarily because they have values. A missing choice is distinct
// from a lender who explicitly returned to All criteria.
export function savedLayoutUsage(): LayoutUsage | undefined {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    if (raw === null) return { choice: 'default' }
    const { choice, custom } = parseSettings(raw)
    if (choice !== 'custom') return { choice }
    if (!custom) return
    const fields: string[] = []
    for (const group of ['loan', 'partner', 'portfolio'] as const) {
      const tab = layoutFields.filter(f => f.group === group)
      const { hidden, order } = tabLayout(custom, group, tab)
      for (const f of tab) {
        if (!hidden.includes(f.key) && (!f.conditional || order.includes(f.key))) fields.push(f.name)
      }
    }
    return { choice, base: custom.base ?? 'all', fields: fields.sort() }
  } catch (error) {
    reportProblem('Read saved layout for usage: ' + reasonOf(error))
    return undefined
  }
}

function saveLayout({ choice, custom }: LayoutSettings): boolean {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...custom, choice }))
    return true
  } catch (error) {
    reportProblem('Save criteria layout: ' + reasonOf(error))
    return false
  }
}

// A text preference must not commit a layout choice or collapse expanded filters.
const TEXT_SIZE_KEY = 'kl_filter_text_size'
const filterSizes = ['auto', 'standard', 'large', 'extra-large'] as const
type FilterSize = typeof filterSizes[number]

function filterSize(value: string | null): FilterSize {
  return filterSizes.find(size => size === value) ?? 'auto'
}

function readFilterSize(): FilterSize {
  try {
    return filterSize(localStorage.getItem(TEXT_SIZE_KEY))
  } catch (error) {
    reportProblem('Read filter text size: ' + reasonOf(error))
    return 'auto'
  }
}

export interface LayoutController {
  textSize: FilterSize
  resize: (value: string) => boolean
  settings: LayoutSettings
  saved: Layout
  apply: (settings: LayoutSettings) => boolean
  open: (button: HTMLButtonElement) => void
  close: () => void
  editing: boolean
}

export const LayoutContext = createContext<LayoutController | null>(null)

// Search owns the layout even when the criteria column is collapsed. A
// standalone criteria panel can also own its layout without another store.
export function useSearchLayout(reveal?: () => void): LayoutController {
  const shared = useContext(LayoutContext)
  const [settings, setSettings] = useState(shared?.settings ?? readLayout)
  const [textSize, setTextSize] = useState(shared?.textSize ?? readFilterSize)
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  const saved = useMemo<Layout>(() => {
    if (settings.choice === 'custom') return settings.custom ?? {}
    return settings.choice === 'all' ? {} : { base: settings.choice }
  }, [settings])

  return shared ?? {
    settings, saved, editing: !!trigger, textSize,
    resize(value) {
      const next = filterSize(value)
      setTextSize(next)
      try {
        localStorage.setItem(TEXT_SIZE_KEY, next)
        return true
      } catch (error) {
        reportProblem('Save filter text size: ' + reasonOf(error))
        return false
      }
    },
    open: setTrigger,
    close() {
      setTrigger(null)
      requestAnimationFrame(() => trigger?.focus({ preventScroll: true }))
    },
    apply(next) {
      if (!saveLayout(next)) return false
      setSettings(next)
      reveal?.()
      return true
    },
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
