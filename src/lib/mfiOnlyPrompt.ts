import type { Criteria } from '../types'
import { balancersInUse } from '../../server/loanFilter.mjs'
import { getPendingFilterReasons } from './filterReadiness'
import { pluralCategory } from './pluralCategory'

type Translate = (key: string, params?: Record<string, string | number>) => string

export interface MfiOnlyPrompt {
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
}

/** What switching to MFI Only does to the results the lender sees. */
export interface MfiOnlySwitch {
  /** Loans in the current results. */
  shown: number
  /** Direct loans in the current results: MFI Only removes every one. */
  direct: number
  /**
   * MFI loans in the current results that MFI Only's partner tests reject: partner
   * filters kept in Both or Direct Only are not applied there, and switching applies them.
   */
  partnerFiltered: number
  /** Loans MFI Only would show: the full search, kept partner filters included. */
  mfi: number
  /** MFI Only shows exactly the current results, in the same order. */
  unchanged: boolean
  /** MFI Only shows exactly the current results less the removed loans, with none from outside them. */
  leaves: boolean
}

type Loan = { id: number; partner_id?: number | null }

/**
 * Counts what switching to MFI Only removes from `current` (the search as it runs),
 * given `mfi` (the same search in MFI Only) and `passing` (that search with its
 * result limits lifted: every loan MFI Only's tests accept). Judged loan by loan:
 * an MFI loan counts as removed by partner filters only when the partner tests
 * reject it. It does not count an MFI loan that merely drops out of a limited list:
 * with "Limit results" or "Limit to N per …" on, MFI Only refills the places the
 * removed loans leave and can reorder ties, which is not a partner filter's doing.
 */
export function mfiOnlySwitch(current: readonly Loan[], mfi: readonly Loan[], passing: readonly Loan[] = mfi): MfiOnlySwitch {
  const accepted = new Set(passing.map((loan) => loan.id))
  let direct = 0
  let partnerFiltered = 0
  for (const loan of current) {
    if (loan.partner_id == null) direct += 1
    else if (!accepted.has(loan.id)) partnerFiltered += 1
  }
  const shownIds = new Set(current.map((loan) => loan.id))
  return {
    shown: current.length,
    direct,
    partnerFiltered,
    mfi: mfi.length,
    unchanged: current.length === mfi.length && current.every((loan, i) => loan.id === mfi[i].id),
    leaves: mfi.length === current.length - direct - partnerFiltered && mfi.every((loan) => shownIds.has(loan.id)),
  }
}

interface LoanSource {
  filter: (criteria: Partial<Criteria>, cacheResults?: boolean) => Loan[]
  /** Loans.balancerSettled: a stale list being read again is not settled. */
  balancerSettled?: (sliceBy: string, include: string) => boolean
  /** Loans.balancerExpiresAt: when a held list goes stale. */
  balancerExpiresAt?: (sliceBy: string, include: string) => number | null
  /** Loans.balancerRefused: Kiva would not return the slice when last asked. */
  balancerRefused?: (sliceBy: string, include: string) => boolean
}

/** The search yes would run: `current` in MFI Only, with what the yes also turns on. */
export function mfiOnlySearch(current: Criteria, alsoPortfolio?: Criteria['portfolio']): Criteria {
  return applyMfiOnly(current, alsoPortfolio)
}

/**
 * What yes does to the search as it stands: MFI Only, and each balancer in
 * `alsoPortfolio` that is not already on. One already on stays as it is: it was set
 * after the dialog opened (by the lender or an assistant), and the dialog's starting
 * settings must not replace it.
 */
export function applyMfiOnly(current: Criteria, alsoPortfolio?: Criteria['portfolio']): Criteria {
  const portfolio: Record<string, unknown> = { ...current.portfolio }
  for (const [key, value] of Object.entries(alsoPortfolio ?? {})) {
    if (!(portfolio[key] as { enabled?: boolean } | undefined)?.enabled) portfolio[key] = value
  }
  return { ...current, partner: { ...current.partner, direct: 'mfi' }, portfolio: portfolio as Criteria['portfolio'] }
}

/**
 * Whether switching to MFI Only makes a balancer apply whose list Kiva refused when last
 * asked: one yes turns on (alsoPortfolio), or balance by partner kept from an earlier
 * MFI search, which applies only in MFI Only. The dialog would count it as not applying,
 * but once it applies its Portfolio tab row reads it again, and if Kiva answers then,
 * yes shows other results: no count can be stated.
 */
export function activatesRefusedBalancer(kl: LoanSource, current: Criteria, alsoPortfolio?: Criteria['portfolio']): boolean {
  const applying = new Set((balancersInUse(current) as [string, string][]).map(([slice, include]) => `${slice}|${include}`))
  return (balancersInUse(mfiOnlySearch(current, alsoPortfolio)) as [string, string][]).some(
    ([slice, include]) => !applying.has(`${slice}|${include}`) && (kl.balancerRefused?.(slice, include) ?? false),
  )
}

/** The portfolio lists the search as it runs and the MFI Only search count with. */
function balancersCounted(current: Criteria, alsoPortfolio?: Criteria['portfolio']): [string, string][] {
  return [current, mfiOnlySearch(current, alsoPortfolio)].flatMap((search) => balancersInUse(search) as [string, string][])
}

/** Whether every portfolio list the two searches count with is as Kiva has it now (Loans.balancerSettled). */
export function balancersSettled(kl: LoanSource, current: Criteria, alsoPortfolio?: Criteria['portfolio']): boolean {
  return balancersCounted(current, alsoPortfolio).every(([slice, include]) => kl.balancerSettled?.(slice, include) ?? true)
}

/**
 * When the next portfolio list either search counts with goes stale, after `now`, so an
 * open dialog can count again then (a stale list is not settled, see
 * Loans.balancerSettled). A list already stale is left out: either it is being read
 * again, and its arrival counts again, or Kiva would not return it and it stands as it
 * is. Null when none goes stale later.
 */
export function nextBalancerExpiry(
  kl: LoanSource,
  current: Criteria,
  alsoPortfolio?: Criteria['portfolio'],
  now = Date.now(),
): number | null {
  let next: number | null = null
  for (const [slice, include] of balancersCounted(current, alsoPortfolio)) {
    const at = kl.balancerExpiresAt?.(slice, include) ?? null
    if (at != null && at > now && (next == null || at < next)) next = at
  }
  return next
}

/**
 * The counts for the dialog: the search as it runs, and the same search in MFI Only
 * with `alsoPortfolio` applied (what a yes also turns on, such as balance by partner
 * from Direct Only). Null while either search still waits for data that can change
 * it (a balancer list either search applies, never read or stale and being read
 * again; the lender's own loans for "exclude"; loan descriptions for a text search):
 * a count made then is not what the search gives once the lender says yes. Filtering
 * first asks for a balancer list not yet read or stale, as countSavedSearch does.
 * Balancers are judged by the ones these searches apply (balancersInUse), not
 * by getPendingFilterReasons, whose portfolio-balancing reason also counts a Portfolio-tab
 * row's own wait, whichever search it belongs to.
 */
export function countMfiOnlySwitch(
  kl: LoanSource,
  current: Criteria,
  pendingDependencies: string[],
  alsoPortfolio?: Criteria['portfolio'],
): MfiOnlySwitch | null {
  const mfiCriteria = mfiOnlySearch(current, alsoPortfolio)
  const shown = kl.filter(current, false)
  const mfi = kl.filter(mfiCriteria, false)
  const limitTo = current.loan.limit_to as { enabled?: boolean } | undefined
  const passing =
    current.loan.limit_results || limitTo?.enabled
      ? kl.filter({ ...mfiCriteria, loan: { ...mfiCriteria.loan, limit_results: null, limit_to: undefined } }, false)
      : mfi
  const searches = [current, mfiCriteria]
  if (!balancersSettled(kl, current, alsoPortfolio)) return null
  if (searches.some((c) => getPendingFilterReasons(c, pendingDependencies).some((reason) => reason !== 'portfolio-balancing'))) return null
  return mfiOnlySwitch(shown, mfi, passing)
}

/**
 * The dialog that offers MFI Only when the lender reaches for a partner filter that
 * cannot apply in Both or Direct Only. It says why, how many Direct loans switching
 * removes from the current results, and what MFI Only would return, so the lender
 * never has to subtract one count from another; then it asks. `counts` is null while
 * the counts cannot be settled: the dialog then says it is counting and states no
 * number, and the caller replaces the message once they settle. With `counting` false
 * (no count is coming: the catalog failed, or the switch would read a refused list again) it
 * states no number and asks.
 *
 * "That would leave N" is said only when MFI Only shows exactly the current results
 * less the removed loans; "would show N MFI loans instead" when every current loan is
 * removed; and "MFI Only would show N" when a result limit refills part of the list.
 */
export function mfiOnlyPrompt(
  mode: 'both' | 'direct',
  counts: MfiOnlySwitch | null,
  t: Translate,
  locale: string,
  number: (value: number) => string,
  /** False when no count is coming (the catalog failed to load): the dialog then states none and asks. */
  counting = true,
): MfiOnlyPrompt {
  // Each key is written out in full, singular beside plural, so the language check
  // (scripts/check-i18n.mjs) sees every key this dialog uses.
  const one = (count: number) => pluralCategory(locale, count) === 'one'
  const sentences: string[] = []
  if (!counts) {
    if (counting) sentences.push(t('mfi_only_counting'))
  } else {
    const { shown, direct, partnerFiltered, mfi, unchanged, leaves } = counts
    const removed = direct + partnerFiltered
    if (unchanged && mfi > 0) {
      sentences.push(t(one(mfi) ? 'mfi_only_no_direct_unchanged_one' : 'mfi_only_no_direct_unchanged', { count: number(mfi) }))
    } else {
      sentences.push(
        direct > 0
          ? t(one(direct) ? 'mfi_only_would_remove_direct_one' : 'mfi_only_would_remove_direct', { count: number(direct) })
          : t('mfi_only_no_direct_to_remove'),
      )
      if (partnerFiltered > 0) {
        sentences.push(
          t(one(partnerFiltered) ? 'mfi_only_partner_filters_remove_one' : 'mfi_only_partner_filters_remove', {
            count: number(partnerFiltered),
          }),
        )
      }
      // Whatever MFI Only shows, said as what is left of the current results, as other
      // loans in place of all of them, or (a limit refilling part of the list) as a total.
      sentences.push(
        removed > 0 && leaves
          ? t(one(mfi) ? 'mfi_only_would_leave_one' : 'mfi_only_would_leave', { count: number(mfi) })
          : removed > 0 && removed === shown
            ? t(one(mfi) ? 'mfi_only_would_show_instead_one' : 'mfi_only_would_show_instead', { count: number(mfi) })
            : t(one(mfi) ? 'mfi_only_would_show_one' : 'mfi_only_would_show', { count: number(mfi) }),
      )
    }
  }
  sentences.push(t('switch_to_mfi_only_question'))

  return {
    title: t('mfi_only_filters_title'),
    message: `${t(mode === 'direct' ? 'mfi_only_filters_body_direct' : 'mfi_only_filters_body_both')}\n\n${sentences.join(' ')}`,
    confirmLabel: t('only_search_mfis'),
    cancelLabel: t(mode === 'direct' ? 'keep_direct_only' : 'keep_mfi_and_direct'),
  }
}
