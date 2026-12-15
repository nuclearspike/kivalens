import { useEffect, useId, useMemo, useState, type CSSProperties } from 'react'
import { Badge, Dropdown } from '../ui'
import { useI18n } from '../i18n'
import { pluralCategory } from '../lib/pluralCategory'

/** One bar: a name, a count, and at most one thing a lender can do with it. */
export interface BarRow {
  key: string
  /** The name shown, in the lender's language. */
  name: string
  count: number
  /** The bar's name and figures in words: what a screen reader hears, and the static bar's hover. */
  label: string
  /** A line above the action in the bar's menu (the bar's share, say). None: no line. */
  detail?: string
  /** The bar's one action. None: the bar is drawn and offers nothing. */
  action?: {
    label: string
    /** The number of loans the action shows, read only while its menu is open; null: not known yet. */
    count: () => number | null
  }
}

interface BreakdownBarsProps {
  rows: BarRow[]
  /** The id of the chart's title. */
  labelledBy: string
  onChoose: (key: string) => void
}

const ITEM_SELECTOR = '[role="menuitem"]'

/**
 * Horizontal bars, one a row, each as long against the largest as its count, with the
 * count at its end. A bar with an action is a button: choosing it offers that one
 * action in a small menu (Paul, 2026-12-15). The bars are drawn here rather than by
 * the chart library: there a click focused the whole plot and rang it, as if every
 * bar had been chosen, and no single bar could be reached by keyboard.
 */
export default function BreakdownBars({ rows, labelledBy, onChoose }: BreakdownBarsProps) {
  const most = rows.reduce((max, row) => Math.max(max, row.count), 0)
  return (
    <ul className="kl-bars" aria-labelledby={labelledBy}>
      {rows.map((row) => (
        <li key={row.key}>
          <Bar row={row} share={most ? row.count / most : 0} onChoose={onChoose} />
        </li>
      ))}
    </ul>
  )
}

function Bar({ row, share, onChoose }: { row: BarRow; share: number; onChoose: (key: string) => void }) {
  const { t, number, locale } = useI18n()
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const { action } = row
  // Counted when the menu opens, not for every bar on every draw: a count runs a search.
  const actionCount = useMemo(() => (open && action ? action.count() : null), [open, action])
  // The badge is drawn for the eye; a screen reader hears the number in the action's name.
  const actionName =
    action && actionCount != null
      ? t('breakdown_figure', {
          name: action.label,
          figures: t(pluralCategory(locale, actionCount) === 'one' ? 'count_fundraising_loans_one' : 'count_fundraising_loans', { count: number(actionCount) }),
        })
      : undefined

  // Opening moves focus to the action (the menu-button pattern), so Enter on a bar
  // and Enter again starts the search. The menu is portaled and revealed by
  // Dropdown's layout effect, so this waits for that commit.
  useEffect(() => {
    if (!open) return
    document.getElementById(menuId)?.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus()
  }, [open, menuId])

  const bar = (
    <>
      <span className="kl-bar-name" title={row.name}>
        {row.name}
      </span>
      <span className="kl-bar-track" aria-hidden="true">
        <span className="kl-bar-fill" style={{ '--kl-share': share } as CSSProperties} />
        <span className="kl-bar-count">{number(row.count)}</span>
      </span>
    </>
  )

  if (!action) {
    return (
      <div className="kl-bar kl-bar-static" role="img" aria-label={row.label} title={row.label}>
        {bar}
      </div>
    )
  }

  return (
    <Dropdown className="kl-bar-row" onToggle={setOpen}>
      <Dropdown.Toggle variant="link" className="kl-bar" aria-haspopup="menu" aria-controls={open ? menuId : undefined} aria-label={row.label} title={action.label}>
        {bar}
      </Dropdown.Toggle>
      <Dropdown.Menu id={menuId} role="menu" aria-label={row.name} className="kl-bar-menu">
        {row.detail ? (
          <Dropdown.Header role="none" className="kl-bar-detail">
            {row.detail}
          </Dropdown.Header>
        ) : null}
        <Dropdown.Item role="menuitem" className="kl-bar-action" aria-label={actionName} onClick={() => onChoose(row.key)}>
          <span>{action.label}</span>
          {actionCount != null ? (
            // None today: a grey badge, so a zero does not read as a result.
            <Badge bg={actionCount > 0 ? 'success' : 'secondary'} pill aria-hidden="true">
              {number(actionCount)}
            </Badge>
          ) : null}
        </Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>
  )
}
