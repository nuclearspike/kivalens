import { useEffect, useId, useState } from 'react'
import { Badge, Dropdown } from '../ui'
import { useI18n } from '../i18n'
import { pluralCategory } from '../lib/pluralCategory'
import type { SectorCount } from '../lib/partnerLoans'

interface PartnerSectorChartProps {
  /** The partner's loans that its Show loans search finds, by sector, most first. */
  rows: SectorCount[]
  /** Starts the search for this partner's loans in one sector, and opens Search. */
  onSearchSector: (sector: string) => void
}

/**
 * A field partner's fundraising loans by sector, one bar a sector. Each bar is a
 * button: choosing it offers one action, this partner's loans in that sector on
 * Search (Paul, 2026-12-15). The number at the end of each bar is the number that
 * search finds. The bars are drawn here rather than by the chart library: there a
 * click focused the whole plot and rang it, as if every bar had been chosen, and
 * no single bar could be reached by keyboard.
 */
export default function PartnerSectorChart({ rows, onSearchSector }: PartnerSectorChartProps) {
  const { t } = useI18n()
  const headingId = useId()
  const most = rows.reduce((max, row) => Math.max(max, row.count), 0)

  return (
    <div className="mt-3">
      <h3 id={headingId}>{t('fundraising_loans_sector')}</h3>
      <ul className="kl-sector-chart" aria-labelledby={headingId}>
        {rows.map((row) => (
          <li key={row.sector}>
            <SectorBar row={row} share={most ? row.count / most : 0} onSearchSector={onSearchSector} />
          </li>
        ))}
      </ul>
    </div>
  )
}

const ITEM_SELECTOR = '[role="menuitem"]'

function SectorBar({ row, share, onSearchSector }: { row: SectorCount; share: number; onSearchSector: (sector: string) => void }) {
  const { t, data, number, locale } = useI18n()
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const name = row.sector ? data(row.sector) : t('unknown_2')
  const figures = t(pluralCategory(locale, row.count) === 'one' ? 'count_fundraising_loans_one' : 'count_fundraising_loans', { count: number(row.count) })
  const label = t('breakdown_figure', { name, figures })

  // Opening moves focus to the action (the menu-button pattern), so Enter on a bar
  // and Enter again starts the search. The menu is portaled and revealed by
  // Dropdown's layout effect, so this waits for that commit.
  useEffect(() => {
    if (!open) return
    document.getElementById(menuId)?.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus()
  }, [open, menuId])

  const bar = (
    <>
      <span className="kl-sector-name">{name}</span>
      <span className="kl-sector-track" aria-hidden="true">
        <span className="kl-sector-fill" style={{ width: `calc((100% - 3.5em) * ${share})` }} />
        <span className="kl-sector-count">{number(row.count)}</span>
      </span>
    </>
  )

  // A loan Kiva sent without a sector cannot be searched by sector: its bar is
  // drawn, and offers nothing.
  if (!row.sector) {
    return (
      <div className="kl-sector-bar kl-sector-bar-static" role="img" aria-label={label}>
        {bar}
      </div>
    )
  }

  return (
    <Dropdown className="kl-sector-row" onToggle={setOpen}>
      <Dropdown.Toggle
        variant="link"
        className="kl-sector-bar"
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={t('show_partner_sector_loans', { sector: name })}
      >
        {bar}
      </Dropdown.Toggle>
      <Dropdown.Menu id={menuId} role="menu" aria-label={name} className="kl-sector-menu">
        <Dropdown.Item role="menuitem" className="kl-sector-action" onClick={() => onSearchSector(row.sector)}>
          <span>{t('show_partner_sector_loans', { sector: name })}</span>
          <Badge bg="success" pill aria-hidden="true">{number(row.count)}</Badge>
        </Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>
  )
}
