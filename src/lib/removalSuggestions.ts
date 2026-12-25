import type { Criteria } from '../types'
import { shouldRunSearch } from './freshCriteria'
import { activeCriteria, type ActiveCrit } from './criteriaActive'
import { labelOf, valueOf, type DescribeDeps } from './describeCriteria'
import { reasonOf, reportProblem } from './reportProblem'

/** One filter in force, with how many loans the search would find without it. */
export interface RemovalSuggestion extends ActiveCrit {
  /** Missing until the preview succeeds. Zero means a completed search found no loans. */
  count: number | undefined
}

export function suggestionLine<T extends RemovalSuggestion>(it: T, deps: DescribeDeps) {
  return { ...it, label: labelOf(it, deps.t), value: valueOf(it, deps) ?? deps.t('on') }
}

/**
 * Each filter in force, with the count the search would give without it, most
 * results first: the help shown when a search finds nothing (NoResultsHelp) or only
 * a handful (the start panel's few-results card). Counted by the same engine as the
 * results, so a number shown is the number the lender will get.
 */
export function removalSuggestions(
  criteria: Criteria,
  lenderId: string,
  kl: { isReady: () => boolean; filter: (c: Criteria, cacheResults?: boolean) => unknown[] },
  showAll: boolean,
): RemovalSuggestion[] {
  const ready = kl.isReady()
  return activeCriteria(criteria)
    // "Exclude loans I funded" only constrains results when a lender id is set.
    .filter((a) => a.id !== 'portfolio.exclude' || !!lenderId)
    .map((a) => {
      let count: number | undefined
      try {
        const next = a.without(criteria)
        if (ready && shouldRunSearch(next, showAll)) count = kl.filter(next, false).length
      } catch (error) {
        reportProblem('Preview filter removal: ' + reasonOf(error))
      }
      return { ...a, count }
    })
    .sort((x, y) => (y.count ?? -1) - (x.count ?? -1))
}
