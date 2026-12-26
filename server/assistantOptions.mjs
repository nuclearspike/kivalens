// One allowlist for the tool schema, the chat request and the browser's event handler.
// A model can change the same preferences as Options, never arbitrary storage keys.
const toggle = { type: 'boolean' }
const limit = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
export const optionFields = {
  theme: { type: 'string', enum: ['system', 'light', 'dark'] },
  showCriteriaGraphs: toggle,
  compareLoans: toggle,
  showAllLoans: { ...toggle, description: 'Show all loans when no filters are selected.' },
  showRssTab: { ...toggle, description: 'Show the RSS tab in Search. For RSS help, call switch_criteria_tab with rss.' },
  basketPartnerLimit: limit,
  basketCountryLimit: limit,
  loansFromKiva: { ...toggle, description: 'Debug option: download loans directly from Kiva on the next page load.' },
  debugging: { ...toggle, description: 'Console debug messages.' },
  showAssistant: { ...toggle, description: 'Hide Ask KivaLens only on a direct request. This closes the chat.' },
}

export function isOptionPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const entries = Object.entries(input)
  return entries.length > 0 && entries.every(([key, value]) => {
    if (!Object.hasOwn(optionFields, key)) return false
    const field = optionFields[key]
    if (field.type === 'integer') return Number.isSafeInteger(value) && value >= field.minimum
    if (field.type === 'string') return field.enum.includes(value)
    return typeof value === 'boolean'
  })
}
