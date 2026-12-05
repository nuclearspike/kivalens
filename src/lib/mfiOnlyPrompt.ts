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
   * MFI loans in the current results that MFI Only also removes: partner filters
   * kept in Both or Direct Only are not applied there, and switching applies them.
   */
  partnerFiltered: number
  /** Loans MFI Only would show: the full search, kept partner filters included. */
  mfi: number
}

type Loan = { id: number; partner_id?: number | null }

/**
 * Counts what switching to MFI Only removes from `current` (the search as it runs)
 * when it would show `mfi` (the same search in MFI Only). Removal is judged loan by
 * loan, not by subtraction: with "Limit results" or "Limit to N per …" on, MFI Only
 * fills the places the removed loans leave, so shown − removed is not what it shows.
 */
export function mfiOnlySwitch(current: readonly Loan[], mfi: readonly Loan[]): MfiOnlySwitch {
  const kept = new Set(mfi.map((loan) => loan.id))
  let direct = 0
  let partnerFiltered = 0
  for (const loan of current) {
    if (loan.partner_id == null) direct += 1
    else if (!kept.has(loan.id)) partnerFiltered += 1
  }
  return { shown: current.length, direct, partnerFiltered, mfi: mfi.length }
}

/**
 * The dialog that offers MFI Only when the lender reaches for a partner filter that
 * cannot apply in Both or Direct Only. It says why, how many Direct loans switching
 * removes from the current results, and what MFI Only would return, so the lender
 * never has to subtract one count from another; then it asks. `counts` is null while
 * the loans are still loading, and then the dialog states no number.
 *
 * "That would leave N" is said only when it is the arithmetic (shown − removed);
 * when a result limit refills the list it says "MFI Only would show N" instead.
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
    const { shown, direct, partnerFiltered, mfi } = counts
    const removed = direct + partnerFiltered
    if (removed === 0 && shown === mfi && mfi > 0) {
      sentences.push(t('mfi_only_no_direct_unchanged'))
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
        removed > 0 && shown - removed === mfi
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
