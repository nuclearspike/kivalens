import { useEffect, useMemo, useState } from 'react'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import type { KivaLoan } from '../types'
import { useI18n } from '../i18n'
import { KIVA_LEND_AMOUNT } from '../lib/kivaCheckout'
import { getKivaLoans } from '../api/kiva'
import { Modal, Button } from '../ui'
import { amountNeeded, basketPlan, BASKET_MAX, type Spread } from '../lib/basketPlan'
import { buildBasketMix, concentrationWarnings, sanitizeLimits, spreadCounts } from '../lib/basketMix'
import { useActiveExposure } from '../lib/useActiveExposure'
import { lsj } from '../lib/localStorage'
import { reasonOf, reportProblem } from '../lib/reportProblem'

function usePastCountries() {
  const lender = useUtilsStore(s => s.lenderId)
  const [past, setPast] = useState<{ lender: string; countries: Set<string> | null }>()
  useEffect(() => {
    if (!lender) return
    let current = true
    useCriteriaStore.getState().fetchBalancerData('country', { enabled: true, allactive: 'all' })
      .then(({ slices }) => {
        const countries = new Set(slices.flatMap(s => s.name && s.value > 0 ? [s.name] : []))
        if (current) setPast({ lender, countries })
      })
      .catch(error => {
        reportProblem('Read countries for basket preview: ' + reasonOf(error))
        if (current) setPast({ lender, countries: null })
      })
    return () => { current = false }
  }, [lender])
  return lender && past?.lender === lender ? past.countries : lender ? undefined : null
}

export default function BulkAddModal({ onHide, candidates }: { onHide: () => void; candidates?: KivaLoan[] }) {
  const { t, currency, data, number } = useI18n()
  const filteredLoans = useLoanStore(s => s.filteredLoans)
  const loans = candidates ?? filteredLoans
  const basket = useLoanStore(s => s.basket)
  const version = useLoanStore(s => s.catalogVersion)
  const batchAddToBasket = useLoanStore(s => s.batchAddToBasket)
  const lender = useUtilsStore(s => s.lenderId)
  const exposure = useActiveExposure()
  const past = usePastCountries()
  const [limits] = useState(() => sanitizeLimits(lsj.get('Options')))
  const [mode, setMode] = useState<Spread>('sort')
  const currentTotal = basket.reduce((sum, b) => sum + b.amount, 0)
  const space = Math.max(0, BASKET_MAX - currentTotal)
  const [chosen, setChosen] = useState(Math.min(1000, space))
  const [totalMode, setTotalMode] = useState(false)
  const ceiling = totalMode ? BASKET_MAX : space
  const limit = Math.min(chosen, ceiling)
  const [revision, setRevision] = useState(0)
  const kl = getKivaLoans()
  const existing = useMemo(() => basket.map(b => ({
    id: b.loan_id, amount: b.amount, loan: kl?.getById(b.loan_id),
  })).filter(e => e.loan && amountNeeded(e.loan) > 0), [kl, basket, version, revision]) // eslint-disable-line react-hooks/exhaustive-deps
  const plans = useMemo(() => (['sort', 'country', 'partner'] as const).map(kind => {
    const rows = basketPlan(loans, basket, existing, limit, kind, totalMode)
    const mix = buildBasketMix([...existing, ...rows], id => kl?.getPartner(id))
    return { kind, rows, mix, ...spreadCounts(mix) }
  }), [loans, basket, existing, limit, totalMode, kl])
  const { rows, mix, countries, partners } = plans.find(p => p.kind === mode)!
  const warnings = concentrationWarnings(mix, exposure.status === 'ready' ? exposure.exposure : null, limits)
  const total = rows.reduce((sum, r) => sum + r.amount, 0)
  const money = (n: number) => currency(n, { min: 0, max: 2 })
  const [changed, setChanged] = useState(false)
  const submit = () => {
    // The catalog mutates in place. Never substitute a different set between preview and click.
    const current = useLoanStore.getState()
    const fresh = basketPlan(loans, current.basket, existing, limit, mode, totalMode)
    if (changed && !rows.length) return
    if (basket !== current.basket || filteredLoans !== current.filteredLoans || current.catalogVersion !== version ||
        fresh.length !== rows.length || fresh.some((row, i) => row.id !== rows[i].id || row.amount !== rows[i].amount)) {
      setChanged(true)
      setRevision(n => n + 1)
      return
    }
    batchAddToBasket(rows.map(({ id, amount }) => ({ loan_id: id, amount })))
    onHide()
  }

  return (
    <Modal show onHide={onHide} size="lg" className="kl-decision">
      <Modal.Header closeButton><Modal.Title>{t('bulk_add')}</Modal.Title></Modal.Header>
      <Modal.Body>
        <p>{t(mode === 'sort' ? 'mega_lender_tool_using_current_sort' : 'spread_order', { amount: money(KIVA_LEND_AMOUNT) })}</p>
        {currentTotal > 0 && <fieldset className="kl-budget-choice">
          <legend>{t('basket_current', { amount: money(currentTotal) })}</legend>
          <label><input type="radio" name="budget" checked={!totalMode} onChange={() => setTotalMode(false)} />
            {t('budget_extra')}</label>
          <label><input type="radio" name="budget" checked={totalMode} onChange={() => setTotalMode(true)} />
            {t('budget_total')}</label>
        </fieldset>}
        <label className="kl-plan-budget">
          {t('max_lend_dollar_amount', { amount: money(limit) })}
          <input type="range" className="form-range" min={Math.min(ceiling, KIVA_LEND_AMOUNT)}
            max={ceiling} step={ceiling % KIVA_LEND_AMOUNT ? 1 : KIVA_LEND_AMOUNT} value={limit} disabled={ceiling <= KIVA_LEND_AMOUNT}
            onChange={e => setChosen(Number(e.target.value))} />
        </label>
        <fieldset className="kl-plan-options">
          {plans.map(p => <label key={p.kind}>
            <input type="radio" name="spread" aria-labelledby={'spread-' + p.kind}
              aria-describedby={'plan-' + p.kind} checked={mode === p.kind} onChange={() => setMode(p.kind)} />
            <span id={'spread-' + p.kind}>{t(p.kind === 'sort' ? 'current_order' : p.kind === 'country' ? 'more_countries' : 'more_partners')}</span>
            <small id={'plan-' + p.kind}>{t('spread_preview', { countries: number(p.countries), partners: number(p.partners) })}</small>
          </label>)}
        </fieldset>
        <h4>{t('basket_preview')}</h4>
        <div className="kl-figures" aria-live="polite">
          <span>{t('loans')} <b>{number(basket.length + rows.length)}</b></span>
          <span>{t('countries')} <b>{number(countries)}</b></span>
          <span>{t('partners')} <b>{number(partners)}</b></span>
          <span>{t('plan_new_countries')} <b>{past ? number(mix.dimensions.country.filter(g => g.name && !past.has(g.name)).length) : past === undefined ? '…' : '—'}</b></span>
          <span>{t('basket_warnings')} <b>{exposure.status === 'loading' ? '…' : number(warnings.length)}</b></span>
          <span>{t('total')} <b>{money(currentTotal + total)}</b></span>
        </div>
        {basket.length !== existing.length && <p role="status">{t('partial_basket')}</p>}
        {!lender && <p>{t('portfolio_missing')}</p>}
        {lender && past === null && <p>{t('countries_unavailable')}</p>}
        {exposure.status === 'loading' ? <p>{t('mix_checking_active')}</p> :
          exposure.status === 'failed' && <p>{t('mix_counts_basket_only_failed')}</p>}
        {warnings.map(w => <div className="kl-plan-warning" key={w.dimension + w.key}>
          <strong>{t(w.dimension === 'partner' ? 'warn_partner_title' : 'warn_country_title')}</strong>
          {' '}{t(w.active ? 'warn_holding_with_active' : 'warn_holding_basket', {
            name: w.dimension === 'country' ? data(w.name) : w.name || t('partner_number', { id: w.partnerId! }),
            active: number(w.active), count: number(w.inBasket), total: number(w.total),
          })}
        </div>)}
        {rows.length === 0 ? <p>{t('no_additions')}</p> : <div className="kl-decision-scroll">
          <table className="kl-decision-table">
            <thead><tr><th>{t('borrower')}</th><th>{t('mix_label_country')}</th><th>{t('mix_label_partner')}</th><th>{t('amount')}</th></tr></thead>
            <tbody>{rows.map(({ loan, amount }) => <tr key={loan.id}>
              <td>{loan.name}</td><td>{data(loan.location.country)}</td>
              <td>{loan.partner_id ? kl?.getPartner(loan.partner_id)?.name ?? t('partner_number', { id: loan.partner_id }) : t('direct_loans_no_partner')}</td>
              <td>{money(amount)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </Modal.Body>
      <Modal.Footer>
        {currentTotal > 0 && <span aria-live="polite">{t('basket_change_summary', {
          before: money(currentTotal), added: money(total), after: money(currentTotal + total),
        })}</span>}
        {changed && <span role="alert">{t('plan_changed')}</span>}
        <strong>{t('plan_total', { count: number(rows.length), amount: money(total) })}</strong>
        <Button variant="primary" disabled={rows.length === 0} onClick={submit}>{t('add_bunch')}</Button>
      </Modal.Footer>
    </Modal>
  )
}
