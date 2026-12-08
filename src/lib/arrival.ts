import { useSyncExternalStore } from 'react'
import type { Criteria } from '../types'
import { criteriaToSearch } from '../../server/criteriaUrl.mjs'
import { listEntries, partnerCountryMode, resolvePartnerMode, resultsCap } from '../../server/loanFilter.mjs'

/**
 * How the search on screen got there, for the Search page's start panel
 * (src/lib/searchStages.ts). In memory for this page load only.
 *
 * A search that arrived in the address (a shared link or a bookmark) replaces the
 * one the browser had (src/lib/useCriteriaInUrl.ts). That is noted with the search
 * it replaced, so the panel can offer to keep the new one or go back. An address
 * that names the search the browser already had (a reload) is not an arrival.
 */

export interface LinkArrival {
  /** The search the address brought. */
  arrived: Criteria
  /** The search the browser had before, which the address replaced. */
  previous: Criteria
}

let linkArrival: LinkArrival | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/**
 * What the filter applies from the fields an address does not carry (ENGINE_ONLY_FIELDS): a cap
 * on results, and the partner-country list, which applies only in MFI Only and only with a
 * country in it, under its mode as the partner tester reads it (partnerCountryMode), whatever
 * the order or repetition of its entries.
 */
function engineOnly(c: Criteria | null | undefined): string {
  const mfi = !!c && resolvePartnerMode(c) === 'mfi'
  const entries = mfi ? [...new Set(listEntries(c?.partner?.country_code))].sort() : []
  const countries = entries.length > 0 ? [entries, partnerCountryMode(c?.partner?.country_code_all_any_none)] : null
  return JSON.stringify([resultsCap(c?.loan?.limit_results), countries])
}

/**
 * Two searches are the same search when their addresses are (the stored one carries Reset's own
 * settings in full, which an address only writes where they differ) and the filter applies the
 * same from the fields an address does not carry: a cap of 1 result and one of 2 are two searches.
 */
export const sameSearch = (a: Criteria | null | undefined, b: Criteria | null | undefined): boolean =>
  criteriaToSearch(a) === criteriaToSearch(b) && engineOnly(a) === engineOnly(b)

let addressRead = false

/**
 * Whether the address this page load opened on came from outside the lender's own use of
 * KivaLens: a link, a bookmark, a typed address. A reload, Back or Forward, and a tab the browser
 * restores show the lender's own address, even when another KivaLens tab has changed the stored
 * search meanwhile (Paul, 2026-09-30: "i hadn't loaded from a link or bookmark ... I'm assuming I
 * refreshed. so the site is assuming something that's not true"). Only the first address a page
 * load reads can be one: coming back to the Search page later in the same load is the lender's
 * own navigation. Call it once per page load; later calls answer false.
 */
export function addressCameFromOutside(): boolean {
  if (addressRead) return false
  addressRead = true
  const nav = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
    ? (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)
    : undefined
  // A browser that cannot say how the page was reached is taken at its word as a fresh arrival.
  return !nav || nav.type === 'navigate' || nav.type === 'prerender'
}

/** Called when an address's search replaces a different one the browser had. */
export function noteLinkArrival(arrived: Criteria, previous: Criteria): void {
  if (sameSearch(arrived, previous)) return
  linkArrival = { arrived, previous }
  emit()
}

export function clearLinkArrival(): void {
  if (!linkArrival) return
  linkArrival = null
  emit()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function useLinkArrival(): LinkArrival | null {
  return useSyncExternalStore(subscribe, () => linkArrival, () => null)
}

/** Tests only: a fresh page load. */
export function resetArrivalForTests(): void {
  linkArrival = null
  addressRead = false
  emit()
}
