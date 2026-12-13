import { useState } from 'react'
import { balancersInUse } from '../../server/loanFilter.mjs'
import { getKivaLoans } from '../api/kiva'
import { useI18n } from '../i18n'
import { amountNeeded, BASKET_MAX } from '../lib/basketPlan'
import { getPendingFilterReasons, LENDER_LOANS_FILTER_DEPENDENCY } from '../lib/filterReadiness'
import { lendAmountFor } from '../lib/kivaCheckout'
import { closestLoans, type SourceLoan } from '../lib/replacements'
import { useLoanStore, useUtilsStore } from '../stores'
import type { Criteria } from '../types'
import { Button, Modal } from '../ui'
import KivaImage from './KivaImage'

function Alternatives({ loan, criteria, close }: { loan: SourceLoan; criteria: Criteria; close: () => void }) {
  const { t, currency, data, date } = useI18n()
  const basket = useLoanStore(s => s.basket)
  const pending = useLoanStore(s => s.pendingCheckout)
  const loading = useLoanStore(s => s.downloading)
  const dependencies = useLoanStore(s => s.pendingFilterDependencies)
  const lender = useUtilsStore(s => s.lenderId)
  useLoanStore(s => s.balancerDataVersion)
  useLoanStore(s => s.catalogVersion)
  const kl = getKivaLoans()
  const exclude = new Set([...basket.map(b => b.loan_id), ...(pending?.ids ?? []), ...(kl.lenderLoans[lender] ?? [])])
  const matches = kl.filter(criteria, false)
  const slices = balancersInUse(criteria)
  const wait = loading || (lender && dependencies.includes(LENDER_LOANS_FILTER_DEPENDENCY)) || !kl.isReady() || getPendingFilterReasons(criteria, dependencies, lender).length > 0 ||
    slices.some(([key, scope]) => kl.balancerPending(key, scope))
  const missing = slices.some(([key, scope]) => !Array.isArray(kl.balancerSlices(key, scope)))
  const choices = closestLoans(loan, matches, exclude).slice(0, 5)
  const space = BASKET_MAX - basket.reduce((sum, b) => sum + b.amount, 0)
  const [stale, setStale] = useState(false)
  return (
    <Modal show onHide={close} className="kl-decision">
      <Modal.Header closeButton><Modal.Title>{t('replace_loan', { name: loan.name })}</Modal.Title></Modal.Header>
      <Modal.Body>
        <p>{t('replace_hint')}</p>
        {stale && <p role="alert">{t('plan_changed')}</p>}
        {wait ? <p>{t('home_counting')}</p> : missing ? <p>{t('exposure_unavailable')}</p> :
          !choices.length ? <p>{t('no_replacements')}</p> : choices.map(candidate => {
            const amount = lendAmountFor(amountNeeded(candidate))
            const partner = candidate.partner_id && kl.getPartner(candidate.partner_id)
            return <div key={candidate.id} className="kl-alternative">
              <KivaImage type="square" loan={candidate} image_width={113} width={58} height={58} />
              <div>
                <strong>{candidate.name}</strong>
                <div>{data(candidate.location.country)} · {data(candidate.activity)}</div>
                <div>{partner ? partner.name : candidate.partner_id ? t('partner_number', { id: candidate.partner_id }) : t('direct_loans_no_partner')}</div>
                {candidate.kls_final_repayment && <div>{t('last_repayment')} · {date(candidate.kls_final_repayment, { dateStyle: 'medium', timeZone: 'UTC' })}</div>}
                <div>{candidate.use}</div>
              </div>
              <Button disabled={amount > space} title={amount > space ? t('no_additions') : undefined} onClick={() => {
                const state = useLoanStore.getState()
                const live = kl.getById(candidate.id)
                if (!live || state.basket !== basket || state.inBasket(candidate.id) || !(amountNeeded(live) > 0) ||
                    lendAmountFor(amountNeeded(live)) !== amount || !kl.filter(criteria, false).some(l => l.id === candidate.id)) {
                  setStale(true)
                  return
                }
                state.replaceClosedLoan(loan.id, live)
                close()
              }}>{t('lend')} {currency(amount)}</Button>
            </div>
          })}
      </Modal.Body>
    </Modal>
  )
}

export function ReplacementOffers() {
  const { t } = useI18n()
  const sources = useLoanStore(s => s.sources)
  const remove = useLoanStore(s => s.removeFromBasket)
  const [open, setOpen] = useState<number>()
  const offers = sources.flatMap(s => s.loans.filter(l => l.removed).map(loan => ({ loan, criteria: s.criteria })))
  if (!offers.length) return null
  return <div className="kl-replacements">
    {offers.map(({ loan, criteria }) => <div key={loan.id}>
      <strong>{loan.name}</strong>
      <button type="button" className="kl-link-button" onClick={() => setOpen(loan.id)}>{t('find_replacement')}</button>
      <button type="button" className="btn-close" aria-label={t('dismiss')} onClick={() => remove(loan.id)} />
      {open === loan.id && <Alternatives loan={loan} criteria={criteria} close={() => setOpen(undefined)} />}
    </div>)}
  </div>
}
