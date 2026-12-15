import { useId } from 'react'
import { useI18n } from '../i18n'
import { pluralCategory } from '../lib/pluralCategory'
import type { SectorCount } from '../lib/partnerLoans'
import BreakdownBars, { type BarRow } from './BreakdownBars'

interface PartnerSectorChartProps {
  /** The partner's loans that its Show loans search finds, by sector, most first. */
  rows: SectorCount[]
  /** Starts the search for this partner's loans in one sector, and opens Search. */
  onSearchSector: (sector: string) => void
}

/**
 * A field partner's fundraising loans by sector, one bar a sector. Choosing a bar
 * offers one action, this partner's loans in that sector on Search (Paul,
 * 2026-12-15). The number at the end of each bar is the number that search finds.
 */
export default function PartnerSectorChart({ rows, onSearchSector }: PartnerSectorChartProps) {
  const { t, data, number, locale } = useI18n()
  const headingId = useId()

  const bars: BarRow[] = rows.map((row) => {
    const name = row.sector ? data(row.sector) : t('unknown_2')
    const figures = t(pluralCategory(locale, row.count) === 'one' ? 'count_fundraising_loans_one' : 'count_fundraising_loans', { count: number(row.count) })
    return {
      key: row.sector,
      name,
      count: row.count,
      label: t('breakdown_figure', { name, figures }),
      // A loan Kiva sent without a sector cannot be searched by sector: its bar is
      // drawn, and offers nothing.
      action: row.sector ? { label: t('show_partner_sector_loans', { sector: name }), count: () => row.count } : undefined,
    }
  })

  return (
    <div className="mt-3">
      <h3 id={headingId}>{t('fundraising_loans_sector')}</h3>
      <BreakdownBars rows={bars} labelledBy={headingId} onChoose={onSearchSector} />
    </div>
  )
}
