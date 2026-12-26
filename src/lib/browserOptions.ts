import { useEffect, useMemo, useState } from 'react'
import { isOptionPatch, type AssistantOptions } from '../../server/assistantOptions.mjs'
import { useLoanStore, useUtilsStore } from '../stores'
import { sanitizeLimits } from './basketMix'
import { lsj } from './localStorage'
import { reasonOf, reportProblem } from './reportProblem'
import { applyThemeChoice, readThemeChoice, saveThemeChoice } from './theme'

// Settings outside utilsStore live in two older storage keys. Share their
// names and live updates between Options, open pages and Ask KivaLens.
type BrowserOptions = Pick<AssistantOptions, 'theme' | 'showCriteriaGraphs' | 'basketPartnerLimit' |
  'basketCountryLimit' | 'debugging' | 'loansFromKiva'>

function readBrowserOptions(): BrowserOptions {
  let saved: Record<string, unknown> = {}
  try {
    saved = lsj.get('Options')
  } catch (error) {
    reportProblem('Read browser options: ' + reasonOf(error))
  }
  const limits = sanitizeLimits(saved)
  return {
    theme: readThemeChoice(),
    showCriteriaGraphs: !saved.hide_criteria_graphs,
    basketPartnerLimit: limits.partner,
    basketCountryLimit: limits.country,
    debugging: saved.debugging === true,
    loansFromKiva: saved.loansFromKiva === true,
  }
}

const listeners = new Set<(patch: Partial<BrowserOptions>) => void>()

export function useBrowserOptions() {
  const [options, setOptions] = useState(readBrowserOptions)
  useEffect(() => {
    const update = (patch: Partial<BrowserOptions>) => setOptions(prev => ({ ...prev, ...patch }))
    listeners.add(update)
    return () => { listeners.delete(update) }
  }, [])
  return options
}

export function useBasketLimits() {
  const { basketPartnerLimit: partner, basketCountryLimit: country } = useBrowserOptions()
  return useMemo(() => ({ partner, country }), [partner, country])
}

export function setBrowserOptions(patch: Partial<BrowserOptions>) {
  const saved: Record<string, unknown> = {}
  if (patch.showCriteriaGraphs !== undefined) saved.hide_criteria_graphs = !patch.showCriteriaGraphs
  if (patch.basketPartnerLimit !== undefined) saved.basket_partner_limit = patch.basketPartnerLimit
  if (patch.basketCountryLimit !== undefined) saved.basket_country_limit = patch.basketCountryLimit
  if (patch.debugging !== undefined) saved.debugging = patch.debugging
  if (patch.loansFromKiva !== undefined) saved.loansFromKiva = patch.loansFromKiva
  // Merge only the changed fields. The lender ID and other legacy fields stay intact.
  if (Object.keys(saved).length) lsj.setMerge('Options', saved)
  if (patch.theme) {
    saveThemeChoice(patch.theme)
    applyThemeChoice(patch.theme)
  }
  for (const update of listeners) update(patch)
  if (patch.showCriteriaGraphs !== undefined) useLoanStore.getState().filterLoans()
}

export function readAssistantOptions(): AssistantOptions {
  const { compareLoans, showAllLoans, showRssTab, aiWidgetDisabled } = useUtilsStore.getState()
  return { ...readBrowserOptions(), compareLoans, showAllLoans, showRssTab, showAssistant: !aiWidgetDisabled }
}

export function applyAssistantOptions(input: unknown) {
  if (!isOptionPatch(input)) throw new Error('Invalid options')
  const { compareLoans, showAllLoans, showRssTab, showAssistant, ...browser } = input
  if (Object.keys(browser).length) setBrowserOptions(browser)
  const utils = useUtilsStore.getState()
  if (compareLoans !== undefined) utils.setCompareLoans(compareLoans)
  if (showAllLoans !== undefined) utils.setShowAllLoans(showAllLoans)
  if (showRssTab !== undefined) utils.setShowRssTab(showRssTab)
  if (showAssistant !== undefined) utils.setAiWidgetDisabled(!showAssistant)
}
