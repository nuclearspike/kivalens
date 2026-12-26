import { defaultResultMode, useUtilsStore } from '../stores/utilsStore'
import type { LayoutPreference } from './layoutFields'
import { orderedFields } from './criteriaLayout'
import { reasonOf, reportProblem } from './reportProblem'
import type { ResultMode } from './resultLayout'

export type DrawerTab = 'details' | 'partner'
export type DrawerDesign = Record<string, LayoutPreference>
export interface DrawerSettings {
  mode: ResultMode
  custom?: DrawerDesign
}

interface Section {
  key: string
  fields: { key: string; basic?: boolean }[]
}

export const allVisible: LayoutPreference = { order: [], hidden: [] }

export function visible<T extends { key: string }>(items: T[], preference = allVisible) {
  return orderedFields(items, preference.order).filter(item => !preference.hidden.includes(item.key))
}

// Hiding a whole section leaves its field order and checks untouched. A section
// omitted from Basic starts with all its fields if the lender adds it back.
export function basicDesign(sections: Section[]): DrawerDesign {
  const design: DrawerDesign = { sections: { order: [], hidden: [] } }
  for (const { key, fields } of sections) {
    if (!fields.some(field => field.basic)) design.sections.hidden.push(key)
    else design[key] = { order: [], hidden: fields.filter(field => !field.basic).map(field => field.key) }
  }
  return design
}

export function hasSelection(sections: Section[], design: DrawerDesign) {
  return visible(sections, design.sections).some(s => visible(s.fields, design[s.key]).length > 0)
}

export const drawerKey = (tab: DrawerTab) => 'kl_drawer_' + tab + '_v1'

// Persist only keys. Conditional fields belong to the layout even on a loan
// that has no value for them. Their translated labels and values never do.
function parseDesign(value: unknown): DrawerDesign {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid drawer layout')
  return Object.fromEntries(Object.entries(value).map(([key, pref]) => {
    const keys = (list: unknown) => {
      if (!Array.isArray(list) || list.some(k => typeof k !== 'string')) throw new Error('Invalid drawer field list')
      return [...new Set<string>(list)]
    }
    return [key, { order: keys(pref.order), hidden: keys(pref.hidden) }]
  }))
}

// The drawer and cards began using Basic in different releases.
export function defaultDrawerMode() {
  const state = useUtilsStore.getState()
  return state.defaultLoanViews?.drawer ?? defaultResultMode(state)
}

export function readDrawer(tab: DrawerTab): DrawerSettings {
  try {
    const raw = localStorage.getItem(drawerKey(tab))
    if (!raw) return { mode: defaultDrawerMode() }
    const { mode, custom } = JSON.parse(raw)
    if (mode !== 'basic' && mode !== 'detailed' && mode !== 'custom') throw new Error('Invalid drawer mode')
    return { mode, custom: custom === undefined && mode !== 'custom' ? undefined : parseDesign(custom) }
  } catch (error) {
    reportProblem('Read loan drawer layout: ' + reasonOf(error))
    return { mode: defaultDrawerMode() }
  }
}

export function saveDrawer(tab: DrawerTab, settings: DrawerSettings) {
  try {
    localStorage.setItem(drawerKey(tab), JSON.stringify(settings))
    return true
  } catch (error) {
    reportProblem('Save loan drawer layout: ' + reasonOf(error))
    return false
  }
}
