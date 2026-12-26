export interface AssistantOptions {
  theme: 'system' | 'light' | 'dark'
  showCriteriaGraphs: boolean
  compareLoans: boolean
  showAllLoans: boolean
  showRssTab: boolean
  basketPartnerLimit: number
  basketCountryLimit: number
  loansFromKiva: boolean
  debugging: boolean
  showAssistant: boolean
}

export const optionFields: Record<keyof AssistantOptions, object>
export function isOptionPatch(input: unknown): input is Partial<AssistantOptions>
