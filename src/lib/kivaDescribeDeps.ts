import { getKivaLoans } from '../api/kiva'
import { balancerScope, resolveBalancerValues } from '../../server/loanFilter.mjs'
import type { DescribeDeps, Translate } from './describeCriteria'

/**
 * What describeCriteria needs from this page's Kiva data: a field partner's name, and
 * how many slices a balancer hides or shows for the lender now, counted by the rule
 * the filter applies (resolveBalancerValues). Undefined while their portfolio has not
 * been read (reading it is asked for then, as the filter asks), or with no lender ID.
 */
export function kivaDescribeDeps(
  t: Translate,
  data: (english: string) => string,
  number?: (value: unknown, fraction?: { min: number; max: number }) => string,
): DescribeDeps {
  return {
    t,
    data,
    // A range bound keeps the decimals it was set with (a 0.5-star rating, a 0.125% rate
    // typed exactly); six places drop only the float noise of slider steps (0.30000000000000004).
    number: number ? (value) => number(value, { min: 0, max: 6 }) : undefined,
    aplusApplied: () => !!getKivaLoans()?.atheistListProcessed,
    partnerName: (id) => getKivaLoans()?.getPartner(Number(id))?.name,
    balancerCount: (sliceBy, config) => {
      const slices = getKivaLoans()?.balancerSlices(sliceBy, balancerScope(config))
      return slices ? resolveBalancerValues(config, slices, sliceBy).length : undefined
    },
  }
}
