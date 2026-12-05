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
  balancerPending?: (sliceBy: string, include: string) => boolean
}

/**
 * The counts for the dialog: the search as it runs, and the same search in MFI Only
 * with `alsoPortfolio` applied (what a yes also turns on, such as balance by partner
 * from Direct Only). Null while either search still waits for data that can change
 * it (a balancer's list from the lender's portfolio, the lender's own loans for
 * "exclude", loan descriptions for a text search): a count made then is not what the
 * search gives. Filtering first asks for a balancer list not yet read, as
 * countSavedSearch does.
 */
export function countMfiOnlySwitch(
  kl: LoanSource,
  current: Criteria,
  pendingDependencies: string[],
  alsoPortfolio?: Criteria['portfolio'],
): MfiOnlySwitch | null {
  const mfiCriteria: Criteria = {
    loan: { ...current.loan },
    partner: { ...current.partner, direct: 'mfi' },
    portfolio: { ...current.portfolio, ...alsoPortfolio },
  }
  const shown = kl.filter(current, false)
  const mfi = kl.filter(mfiCriteria, false)
  const limitTo = current.loan.limit_to as { enabled?: boolean } | undefined
  const passing =
    current.loan.limit_results || limitTo?.enabled
      ? kl.filter({ ...mfiCriteria, loan: { ...mfiCriteria.loan, limit_results: null, limit_to: undefined } }, false)
      : mfi
  const searches = [current, mfiCriteria]
  if (searches.some((c) => balancersInUse(c).some(([slice, include]: [string, string]) => kl.balancerPending?.(slice, include)))) return null
  if (searches.some((c) => getPendingFilterReasons(c, pendingDependencies).length > 0)) return null
  return mfiOnlySwitch(shown, mfi, passing)
}

/**
 * The dialog that offers MFI Only when the lender reaches for a partner filter that
 * cannot apply in Both or Direct Only. It says why, how many Direct loans switching
 * removes from the current results, and what MFI Only would return, so the lender
 * never has to subtract one count from another; then it asks. `counts` is null while
 * the counts cannot be settled, and then the dialog states no number.
 *
 * "That would leave N" is said only when MFI Only shows exactly the current results
 * less the removed loans; when a result limit refills or reorders the list it says
 * "MFI Only would show N" instead.
 */
export function mfiOnlyPrompt(
  mode: 'both' | 'direct',
  counts: MfiOnlySwitch | null,
  t: Translate,
  locale: string,
  number: (value: number) => string,
): MfiOnlyPrompt {
  // Each key is written out in full, singular beside plural, so the language check
  // (scripts/check-i18n.mjs) sees every key this dialog uses.
  const one = (count: number) => pluralCategory(locale, count) === 'one'
  const sentences: string[] = []
  if (counts) {
    const { direct, partnerFiltered, mfi, unchanged, leaves } = counts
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
      sentences.push(
        removed > 0 && leaves
          ? t(one(mfi) ? 'mfi_only_would_leave_one' : 'mfi_only_would_leave', { count: number(mfi) })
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
