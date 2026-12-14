import { useState } from 'react'
import { getKivaLoans } from '../api/kiva'
import { useI18n } from '../i18n'
import { amountNeeded, BASKET_MAX } from '../lib/basketPlan'
import { partnerRating } from '../lib/basketMix'
import { lendAmountFor } from '../lib/kivaCheckout'
import { useActiveExposure } from '../lib/useActiveExposure'
import { useCriteriaStore, useLoanStore } from '../stores'
import { useCompareStore } from '../stores/compareStore'
import type { Criteria, KivaLoan } from '../types'
import { Button, Modal } from '../ui'
import KivaImage from './KivaImage'

type Choices = Map<number, Criteria>

function Comparison({ choices, close, remove }: {
  choices: Choices
  close: () => void
  remove: (id: number, criteria: Criteria) => void
}) {
  const { t, number, data, currency, date } = useI18n()
  const basket = useLoanStore(s => s.basket)
  const add = useLoanStore(s => s.addToBasket)
  useLoanStore(s => s.catalogVersion)
  const kl = getKivaLoans()
  const active = useActiveExposure()
  const room = BASKET_MAX - basket.reduce((sum, b) => sum + b.amount, 0)
  const rows = [...choices].map(([id, criteria]) => ({ id, criteria, loan: kl.getById(id) }))
  const unknown = '—'
  const day = (v?: Date | string | null) => v && Number.isFinite(new Date(v).getTime())
    ? date(v, { dateStyle: 'medium', timeZone: 'UTC' }) : unknown
  const columns: [string, (loan: KivaLoan) => string][] = [
    ['mix_label_country', l => data(l.location.country)],
    ['borrower_count', l => number(l.borrower_count)],
    ['percent_female', l => l.kl_percent_women == null ? unknown : number(l.kl_percent_women, 1)],
    ['age_mentioned', l => l.kls_age == null ? unknown : number(l.kls_age)],
    ['mix_label_sector', l => data(l.sector)],
    ['mix_label_activity', l => data(l.activity)],
    ['use_description_2', l => l.use || unknown],
    ['still_needed', l => currency(amountNeeded(l), { min: 0, max: 2 })],
    ['expires', l => day(l.kl_planned_expiration_date ?? l.planned_expiration_date)],
    ['last_repayment', l => day(l.kls_final_repayment)],
    ['repayment_interval', l => l.terms?.repayment_interval ? data(l.terms.repayment_interval) : unknown],
    ['field_partner', l => l.partner_id ? kl.getPartner(l.partner_id)?.name ?? t('partner_number', { id: l.partner_id }) : t('direct_loans_no_partner')],
    ['mix_label_rating', l => {
      if (!l.partner_id) return unknown
      const rating = partnerRating(kl.getPartner(l.partner_id))
      return rating == null ? t('not_rated_by_kiva') : number(rating, { min: 0, max: 1 }) + ' / 5'
    }],
    ['active_country', l => active.status === 'ready' ? number(active.exposure.country.get(l.location.country) ?? 0) : unknown],
    ['active_partner', l => active.status === 'ready' && l.partner_id ? number(active.exposure.partner.get(String(l.partner_id)) ?? 0) : unknown],
  ]

  return <Modal show size="lg" onHide={close} className="kl-decision">
    <Modal.Header closeButton><Modal.Title>{t('compare')}</Modal.Title></Modal.Header>
    <Modal.Body>
      {active.status !== 'ready' && <p>{t(active.status === 'none' ? 'portfolio_missing' :
        active.status === 'loading' ? 'mix_checking_active' : 'exposure_unavailable')}</p>}
      <div className="kl-decision-scroll" tabIndex={0}>
        <table className="kl-decision-table kl-compare-table">
          <thead><tr><th scope="col">{t('borrower')}</th>
            {rows.map(({ id, loan, criteria }) => <th scope="col" key={id}>
              {loan && <KivaImage type="square" loan={loan} image_width={113} width={48} height={48} />}
              <div>{loan?.name ?? t('loan_gone')}</div>
              <button type="button" className="kl-link-button" onClick={() => {
                remove(id, criteria)
                if (choices.size <= 2) close()
              }}>{t('remove')}</button>
            </th>)}
          </tr></thead>
          <tbody>
            {columns.map(([label, format]) => {
              const values = rows.map(({ loan }) => loan ? format(loan) : unknown)
              return <tr key={label} className={new Set(values).size > 1 ? 'kl-different' : undefined}>
                <th scope="row">{t(label)}</th>
                {values.map((value, i) => <td key={rows[i].id}>{value}</td>)}
              </tr>
            })}
            <tr><th scope="row">{t('basket')}</th>
              {rows.map(({ id, loan, criteria }) => <td key={id}>
                {basket.some(b => b.loan_id === id) ? t('already_added') : loan && amountNeeded(loan) > 0 ?
                  <Button size="sm" disabled={lendAmountFor(amountNeeded(loan)) > room}
                    title={lendAmountFor(amountNeeded(loan)) > room ? t('no_additions') : undefined}
                    onClick={() => { if (amountNeeded(loan) > 0 && lendAmountFor(amountNeeded(loan)) <= room) add(id, criteria) }}>{t('lend')} {currency(lendAmountFor(amountNeeded(loan)))}</Button>
                  : t('loan_gone')}
              </td>)}
            </tr>
          </tbody>
        </table>
      </div>
    </Modal.Body>
  </Modal>
}

export function LoanComparison({ results }: { results: KivaLoan[] }) {
  const { t, number } = useI18n()
  const selected = useCompareStore(s => s.selected)
  const toggle = useCompareStore(s => s.toggle)
  const clear = useCompareStore(s => s.clear)
  const [view, setView] = useState<Choices | 'selected' | null>(null)
  const choices = view === 'selected' ? selected : view
  const shortList = results.length <= 5
  const sameLoans = shortList && selected.size === results.length && results.every(l => selected.has(l.id))

  // Freeze the displayed order and search at the click. The table still reads
  // live loan details. Removing a column never edits a separate manual selection.
  const compareAll = () => {
    const criteria = useCriteriaStore.getState().lastKnown
    setView(new Map(results.map(loan => [loan.id, criteria])))
  }
  return <div className="kl-compare-bar">
    {shortList && <Button size="sm" disabled={results.length < 2} onClick={compareAll}>{t('compare_all')}</Button>}
    {(!shortList || (selected.size >= 2 && !sameLoans)) && (
      <Button size="sm" disabled={selected.size < 2} title={selected.size < 2 ? t('compare_hint') : undefined}
        onClick={() => setView('selected')}>{t('compare')} <b>{number(selected.size)}</b></Button>
    )}
    <Button size="sm" variant="outline-secondary" disabled={!selected.size} onClick={clear}>{t('clear')}</Button>
    {choices && <Comparison choices={choices} close={() => setView(null)} remove={(id, criteria) => {
      if (view === 'selected') return toggle(id, criteria)
      const remaining = new Map(choices)
      remaining.delete(id)
      setView(remaining)
    }} />}
  </div>
}
