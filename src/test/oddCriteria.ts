// A search can arrive holding values no control writes: an imported or saved search is
// JSON, and JSON.parse gives numbers, arrays, nested arrays and objects whose toString is
// not a function ({"toString": null}), which String() and a template refuse with "Cannot
// convert object to primitive value". These are those values, and every place a search
// holds one, for the tests that hold each reader of a search to taking them without
// throwing (src/lib/criteriaOddValues.test.ts, src/components/criteriaPanelOddValues.test.tsx).
import { BALANCER_FIELDS, ENGINE_ONLY_FIELDS, FIELD_GROUP, RANGE_FIELDS } from '../../server/criteriaFields.mjs'
import type { Criteria } from '../types'

const odd = () => ({ toString: null })

/** Values JSON can hold that no control writes. */
export const ODD_VALUES: Array<[string, () => unknown]> = [
  ['an object whose toString is null', odd],
  ['an empty object', () => ({})],
  ['a list holding such an object', () => [odd(), 'x']],
  ['a nested list', () => [['a', 'b'], odd()]],
  ['a number', () => 5],
  ['a very large number', () => 1e21],
  ['true', () => true],
]

export type Group = 'loan' | 'partner' | 'portfolio'

/** The settings inside a cap per group and inside a balancer. */
export const LIMIT_TO_SETTINGS = ['enabled', 'count', 'limit_by']
export const BALANCER_SETTING_KEYS = ['enabled', 'hideshow', 'ltgt', 'percent', 'allactive', 'values']

/** A search in MFI Only (so partner fields apply) with one value set. */
export function searchWith(group: Group, key: string, v: unknown): Criteria {
  const c = { loan: {}, partner: { direct: 'mfi' }, portfolio: {} } as Record<Group, Record<string, unknown>>
  c[group][key] = v
  return c as unknown as Criteria
}

/**
 * Each place a search holds a value, with its group and key: every registry field, a range's
 * two ends, a list's mode, the engine-only fields, and the settings inside limit_to and a
 * balancer (whose key is the field holding them).
 */
export function slots(): Array<{ slot: string; group: Group; key: string; build: (v: unknown) => Criteria }> {
  const at = (group: Group, key: string) => (v: unknown) => searchWith(group, key, v)
  const out: Array<{ slot: string; group: Group; key: string; build: (v: unknown) => Criteria }> = []
  const add = (slot: string, group: Group, key: string, build = at(group, key)) => out.push({ slot, group, key, build })
  for (const [field, group] of FIELD_GROUP as Map<string, Group>) {
    if (RANGE_FIELDS.has(field)) {
      add(`${group}.${field}_min`, group, `${field}_min`)
      add(`${group}.${field}_max`, group, `${field}_max`)
    } else if (field === 'limit_to') {
      add('loan.limit_to', 'loan', 'limit_to')
      for (const k of LIMIT_TO_SETTINGS) {
        add(`loan.limit_to.${k}`, 'loan', 'limit_to', (v) => at('loan', 'limit_to')({ enabled: true, count: 1, limit_by: 'Country', [k]: v }))
      }
    } else if (BALANCER_FIELDS.includes(field)) {
      add(`portfolio.${field}`, 'portfolio', field)
      for (const k of BALANCER_SETTING_KEYS) {
        add(`portfolio.${field}.${k}`, 'portfolio', field, (v) => at('portfolio', field)({ enabled: true, [k]: v }))
      }
    } else {
      add(`${group}.${field}`, group, field)
    }
  }
  for (const id of ENGINE_ONLY_FIELDS) {
    const [group, key] = id.split('.') as [Group, string]
    add(id, group, key)
  }
  return out
}

/**
 * One search holding `v` in every place at once, for readers too slow to run once per place
 * (rendering the criteria panel): every field and range end (the mode kept MFI Only unless
 * `oddMode`), every setting of limit_to, and every setting of each balancer but enabled.
 */
export function searchOddEverywhere(v: () => unknown, oddMode = false): Criteria {
  const c = { loan: {}, partner: {}, portfolio: {} } as Record<Group, Record<string, unknown>>
  for (const { group, key, slot } of slots()) {
    if (slot.split('.').length === 2) c[group][key] = v()
  }
  c.loan.limit_to = Object.fromEntries(LIMIT_TO_SETTINGS.map((k) => [k, v()]))
  for (const field of BALANCER_FIELDS) {
    c.portfolio[field] = { ...Object.fromEntries(BALANCER_SETTING_KEYS.map((k) => [k, v()])), enabled: true }
  }
  if (!oddMode) c.partner.direct = 'mfi'
  return c as unknown as Criteria
}
