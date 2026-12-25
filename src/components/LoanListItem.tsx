import cx from 'classnames'
import { ListGroup } from '../ui'
import { Link, useLocation } from 'react-router-dom'
import { useCompareStore } from '../stores/compareStore'
import { useCriteriaStore, useLoanStore } from '../stores'
import type { KivaLoan } from '../types'
import KivaImage from './KivaImage'
import { useI18n } from '../i18n'
import { markOpenIntent } from '../lib/useRevealOnOpen'

interface LoanListItemProps {
  loan: KivaLoan
  compare?: boolean
}

/**
 * Compact card for a single loan in the search results list.
 */
export default function LoanListItem({ loan, compare }: LoanListItemProps) {
  const location = useLocation()
  const { data, sector, t } = useI18n()
  const checked = useCompareStore(s => s.selected.has(loan.id))
  const toggle = useCompareStore(s => s.toggle)
  const label = t('compare_borrower', { name: loan.name })
  const inBasket = useLoanStore((s) => s.inBasket(loan.id))
  const addToBasket = useLoanStore((s) => s.addToBasket)
  const selectedId = useLoanStore((s) => s.selectedId)

  const isSelected = selectedId === loan.id

  const handleDoubleClick = () => {
    addToBasket(loan.id)
  }

  return (
    <div className={compare ? 'kl-choice-row' : undefined}>
      <ListGroup.Item
        action
        as={Link}
        // The loan is shown beside these results, so the address keeps the search
        // that found it: copying it from the loan view still hands over the search.
        to={{ pathname: `/loans/${loan.id}`, search: location.search }}
        className={cx('loan_list_item', {
          selected: isSelected,
          in_basket: inBasket,
          funded: loan.status !== 'fundraising',
        })}
        onClick={() => markOpenIntent()}
        onDoubleClick={handleDoubleClick}
      >
        <KivaImage type="square" loan={loan} image_width={113} width={90} height={90} />
        <div className="details">
          <div className="loan-name">{loan.name}</div>
          <div className="loan-meta">
            <span className="loan-tag">{data(loan.location.country)}</span>
            <span className="loan-tag">{sector(loan.sector)}</span>
            <span className="loan-tag d-none d-lg-inline-block">{data(loan.activity)}</span>
          </div>
          <div className="loan-use d-none d-lg-block">{loan.use}</div>
        </div>
      </ListGroup.Item>
      {compare && <label className="kl-choice-toggle" title={label}>
        <input type="checkbox" aria-label={label} checked={checked} onChange={() => toggle(loan.id, useCriteriaStore.getState().lastKnown)} />
      </label>}
    </div>
  )
}
