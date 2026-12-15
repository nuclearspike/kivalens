import { createContext, useContext, useMemo, useState } from 'react'
import { reasonOf, reportProblem } from './reportProblem'

// The search summary can request an otherwise hidden default, e.g. Sort.
// Once the link places focus, the normal focus rule takes over.
export const RequestedCriterion = createContext<string | undefined>(undefined)

export type CriteriaGroup = 'loan' | 'partner' | 'portfolio'
export interface LayoutPreference {
  order: string[]
  hidden: string[]
}
// Each list names the fields shown up front, in order. Other fields remain
// available through More criteria. SearchRows always shows active filters.
const presets = {
  simple: {
    loan: ['country_code', 'sector', 'repaid_in', 'loan_amount', 'sort'],
    partner: ['direct', 'partners', 'region'],
    portfolio: ['exclude_portfolio_loans', 'pb_country', 'pb_partner'],
  },
  repayment: {
    loan: ['repaid_in', 'repayment_interval', 'currency_exchange_loss_liability', 'sort', 'still_needed', 'loan_amount', 'country_code'],
    partner: ['direct', 'partner_risk_rating', 'partner_default', 'partner_arrears', 'loans_at_risk_rate', 'currency_exchange_loss_rate', 'partners'],
    portfolio: ['exclude_portfolio_loans', 'pb_partner', 'pb_country', 'pb_region'],
  },
  purpose: {
    loan: ['use', 'sector', 'activity', 'themes', 'tags', 'country_code', 'borrower_count', 'percent_female', 'sort'],
    partner: ['direct', 'social_performance', 'partners', 'region', 'charges_fees_and_interest'],
    portfolio: ['exclude_portfolio_loans', 'pb_sector', 'pb_activity', 'pb_gender', 'pb_country'],
  },
} satisfies Record<string, Record<CriteriaGroup, string[]>>

type Preset = keyof typeof presets
// A custom layout can start with a preset. Tabs the lender has not edited
// still use that preset, including any conditionally available fields.
export type Layout = Partial<Record<CriteriaGroup, LayoutPreference>> & { base?: Preset }
export type LayoutChoice = 'all' | Preset | 'custom'
export interface LayoutSettings {
  choice: LayoutChoice
  custom?: Layout
}
export const LAYOUT_KEY = 'kl_criteria_layout_v1'
const DEFAULT_LAYOUT: LayoutPreference = { order: [], hidden: [] }

export function tabLayout(layout: Layout, group: CriteriaGroup, fields: { key: string }[]): LayoutPreference {
  const override = layout[group]
  if (override) return override
  if (!layout.base) return DEFAULT_LAYOUT
  const order = presets[layout.base][group]
  return { order, hidden: fields.map(f => f.key).filter(key => !order.includes(key)) }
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

function isPreset(value: unknown): value is Preset {
  return typeof value === 'string' && Object.hasOwn(presets, value)
}

function keys(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('Invalid criteria layout')
  return [...new Set(value.filter((key): key is string => typeof key === 'string'))]
}

// Only field names belong here. Search values, URLs, feeds and history are independent.
function readLayout(): LayoutSettings {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    if (!raw) return { choice: 'all' }
    const saved = JSON.parse(raw)
    const layout: Layout = {}
    for (const group of ['loan', 'partner', 'portfolio'] as const) {
      const tab = saved[group]
      if (tab) layout[group] = { order: keys(tab.order), hidden: keys(tab.hidden) }
    }
    // Older layouts stored just the tabs. Selecting a preset keeps them intact.
    const custom = Object.keys(layout).length ? layout : undefined
    if (custom && isPreset(saved.base)) custom.base = saved.base
    const choice = saved.choice === 'all' || isPreset(saved.choice) ? saved.choice : custom ? 'custom' : 'all'
    return { choice, custom }
  } catch (error) {
    reportProblem('Read criteria layout: ' + reasonOf(error))
    return { choice: 'all' }
  }
}

function saveLayout({ choice, custom }: LayoutSettings): boolean {
  try {
    if (choice === 'all' && !custom) localStorage.removeItem(LAYOUT_KEY)
    else localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...custom, choice }))
    return true
  } catch (error) {
    reportProblem('Save criteria layout: ' + reasonOf(error))
    return false
  }
}

export interface LayoutController {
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
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  const saved = useMemo<Layout>(() => {
    if (settings.choice === 'custom') return settings.custom ?? {}
    return settings.choice === 'all' ? {} : { base: settings.choice }
  }, [settings])

  return shared ?? {
    settings, saved, editing: !!trigger,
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
