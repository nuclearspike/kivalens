import { FIELD_GROUP, INERT_FIELDS } from '../../server/criteriaFields.mjs'

export type CriteriaGroup = 'loan' | 'partner' | 'portfolio'
export interface LayoutPreference {
  order: string[]
  hidden: string[]
}
// Each list names the fields shown up front, in order. Other fields remain
// available through More criteria. SearchRows always shows active filters.
export const presets = {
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

export type Preset = keyof typeof presets

export type LayoutBase = 'all' | Preset
export type LayoutUsage =
  | { choice: LayoutBase | 'default' }
  | { choice: 'custom'; base: LayoutBase; fields: string[] }

// Use the same vocabulary on the page and at the collector. Imported-only
// controls count only if the lender actually had them in the layout editor.
export const layoutFields = [...FIELD_GROUP]
  .filter(([key]) => !key.endsWith('_all_any_none') && !INERT_FIELDS.includes(key))
  .map(([key, group]) => ({ key, group, name: key, conditional: false }))
  .concat([
    { key: 'country_code', group: 'partner', name: 'partner_country_code', conditional: true },
    { key: 'limit_results', group: 'loan', name: 'limit_results', conditional: true },
  ])
const allowed = new Set(layoutFields.map(f => f.name))
export function baseFields(base: LayoutBase): string[] {
  return layoutFields.filter(f => !f.conditional && (base === 'all' || presets[base][f.group].includes(f.key))).map(f => f.name)
}

export function isPreset(value: unknown): value is Preset {
  return typeof value === 'string' && Object.hasOwn(presets, value)
}

// Copy only known field names. Do not retain arbitrary keys, duplicates or order.
export function parseLayoutUsage(raw: unknown): LayoutUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const { choice, base, fields } = raw as Record<string, unknown>
  if (choice === 'default' || choice === 'all' || isPreset(choice)) return { choice }
  if (choice !== 'custom' || (base !== 'all' && !isPreset(base))) return
  if (!Array.isArray(fields) || fields.length > allowed.size ||
      !fields.every(key => typeof key === 'string' && allowed.has(key))) return
  return { choice, base, fields: [...new Set<string>(fields)].sort() }
}
