import { useState, useMemo, useEffect, useRef } from 'react'
import { useParams } from 'react-router-dom'
import {
  ComposedChart,
  Bar,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import { useLoanStore, useCriteriaStore, useUtilsStore } from '../stores'
import { translateLoan, TranslateError } from '../api/aiChat'
import type { KivaLoan } from '../types'
import KivaImage from './KivaImage'
import LoanDescription from './LoanDescription'
import PartnerDetail from './PartnerDetail'
import { getKivaLoans } from '../api/kiva'
import { BASKET_MAX } from '../../server/lendAmount.mjs'
import { lendAmountFor } from '../lib/kivaCheckout'
import { humanize } from '../lib/utils'
import { useI18n } from '../i18n'
import { useMountedRef } from '../lib/useMountedRef'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { MONTH_FORMAT, monthWhenBack, monthsUntilMonth } from '../../server/repaymentSchedule.mjs'
import { pluralCategory } from '../lib/pluralCategory'

// ---------------------------------------------------------------------------
// RepaymentGraphs sub-component
// ---------------------------------------------------------------------------

interface RepaymentChartDatum {
  label: string
  amount: number
  /** bar length as % of the largest repayment, like highcharts auto-scaling */
  amountPct: number
  percent: number
}



function RepaymentGraphs({ loan }: { loan: KivaLoan }) {
  const { t, data: dataLabel, date, currency, percent } = useI18n()
  // The lines above the chart are read from the months the chart draws, so the two
  // always describe the same schedule. A month is 00:00 UTC on its first day and is
  // shown in UTC (MONTH_FORMAT); in the reader's own zone it is the month before
  // everywhere west of Greenwich (server/repaymentSchedule.mjs).
  const { data, halfBack, threeQuartersBack, finalMonth } = useMemo(() => {
    const months = loan.kl_repayments ?? []
    const maxAmount = Math.max(...months.map((p) => p.amount), 1)
    return {
      data: months.map((p): RepaymentChartDatum => ({
        label: p.date ? date(p.date, MONTH_FORMAT) : p.display,
        amount: p.amount,
        amountPct: (p.amount * 100) / maxAmount,
        percent: p.percent ?? 0,
      })),
      halfBack: monthWhenBack(months, 50),
      threeQuartersBack: monthWhenBack(months, 75),
      finalMonth: months.length ? months[months.length - 1] : null,
    }
  }, [loan.kl_repayments, date])

  if (!data.length) return null
  const chartHeight = Math.max(300, Math.min(data.length * 25, 600))
  const monthOf = (m: { date: Date | string; display: string }) => (m.date ? date(m.date, MONTH_FORMAT) : m.display)

  return (
    <div style={{ marginTop: 8 }}>
      {/* Repayment info */}
      <div style={{ fontSize: 13, lineHeight: 1.6, marginBottom: 4 }}>
        {loan.terms.repayment_interval && (
          <div><span style={{ color: 'var(--kl-text-muted)' }}>{t('interval')}:</span> <b>{dataLabel(loan.terms.repayment_interval)}</b></div>
        )}
        {halfBack && (
          <div><span style={{ color: 'var(--kl-text-muted)' }}>{t('percent_percent_back', { percent: Math.round(halfBack.percent) })}:</span> <b>{date(halfBack.date, MONTH_FORMAT)}</b></div>
        )}
        {/* A schedule that passes 50% and 75% in the same month (one payment) says it once. */}
        {threeQuartersBack && threeQuartersBack.date.getTime() !== halfBack?.date.getTime() && (
          <div><span style={{ color: 'var(--kl-text-muted)' }}>{t('percent_percent_back', { percent: Math.round(threeQuartersBack.percent) })}:</span> <b>{date(threeQuartersBack.date, MONTH_FORMAT)}</b></div>
        )}
        {finalMonth && (
          <div><span style={{ color: 'var(--kl-text-muted)' }}>{t('final')}:</span> <b>{monthOf(finalMonth)}</b></div>
        )}
      </div>

      {/* SINGLE combined chart: bars (amount) + area (cumulative %) */}
      <ResponsiveContainer width="100%" height={chartHeight}>
        <ComposedChart
          data={data}
          layout="vertical"
          margin={{ left: 40, right: 10, top: 5, bottom: 5 }}
          barCategoryGap="25%"
        >
          {/* dataMax domain mimics highcharts: largest repayment spans the plot */}
          <XAxis xAxisId="amount" type="number" domain={[0, 'dataMax']} hide />
          <XAxis xAxisId="pct" type="number" domain={[0, 100]} hide />
          {/* label every month like the original (9px, rows compress as months grow) */}
          <YAxis dataKey="label" type="category" tick={{ fontSize: 9 }} width={60} interval={0} />
          <Tooltip
            formatter={(value, name) =>
              name === t('repayment')
                ? currency(value, 2)
                : percent(value, 1)
            }
          />
          {/* Bars and area are themed tokens held at 3:1 against each other (themeContrast.test.ts) */}
          {/* no barSize: bars scale with the row band (50% bar, 50% gap) */}
          <Bar
            xAxisId="amount"
            dataKey="amount"
            fill="var(--kl-chart-bar)"
            // A hairline in the surface colour parts each bar from the area behind
            // it by shape as well as by tone, which is what a colour-blind reader needs.
            stroke="var(--kl-surface)"
            strokeWidth={1}
            name={t('repayment')}
            isAnimationActive={false}
          />
          <Area
            xAxisId="pct"
            dataKey="percent"
            stroke="var(--kl-chart-ink)"
            fill="var(--kl-chart-area)"
            fillOpacity={1}
            name={t('cumulative_percent')}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Loan detail component
// ---------------------------------------------------------------------------

// The loan panel's three tabs. Details is where a loan always has something to
// show, so it is both the default and the stand-in.
const IMAGE_TAB = 1
const DETAILS_TAB = 2
const PARTNER_TAB = 3

export default function Loan({ loanId: loanIdProp, onClose }: { loanId?: number; onClose?: () => void } = {}) {
  const { t, data, sector, date, relativeTime, locale, number, currency } = useI18n()
  const { id } = useParams<{ id: string }>()
  const loanId = loanIdProp ?? parseInt(id ?? '0', 10)
  const getLoan = useLoanStore((s) => s.getLoan)
  const addToBasket = useLoanStore((s) => s.addToBasket)
  const removeFromBasket = useLoanStore((s) => s.removeFromBasket)
  const inBasket = useLoanStore((s) => s.inBasket(loanId))
  const currentTotal = useLoanStore(s => s.basket.reduce((sum, b) => sum + b.amount, 0))
  const getMatchingCriteria = useCriteriaStore((s) => s.getMatchingCriteria)
  // The saved searches a loan matches follow the searches, the lender and the lender's
  // portfolio figures: a balanced search is listed only once its figures arrive.
  useCriteriaStore((s) => s.savedSearches)
  useUtilsStore((s) => s.lenderId)
  useLoanStore((s) => s.balancerDataVersion)
  const loadSearch = useCriteriaStore((s) => s.loadSearch)
  const aiServerEnabled = useUtilsStore((s) => s.aiServerEnabled)

  const loan = getLoan(loanId)

  // Fetch full loan details (including repayment schedule) if not yet loaded.
  // KL server loans arrive without terms.scheduled_payments, so kl_repayments is empty.
  const [detailVersion, setDetailVersion] = useState(0)
  const [detailAttempt, setDetailAttempt] = useState(0)
  const [detailResult, setDetailResult] = useState<{ id: number; attempt: number; error: boolean } | null>(null)
  const detailLoading = detailResult?.id !== loanId || detailResult?.attempt !== detailAttempt
  const detailError = !detailLoading && detailResult?.error === true
  const loanAvailable = !!loan
  useEffect(() => {
    let current = true
    if (loan) {
      const kl = getKivaLoans()
      kl.fetchDescrAndRepayments(loan)
        .then(() => {
          if (!current) return
          setDetailVersion((v) => v + 1)
          setDetailResult({ id: loanId, attempt: detailAttempt, error: false })
        })
        .catch(() => { if (current) setDetailResult({ id: loanId, attempt: detailAttempt, error: true }) })
    }
    return () => { current = false }
  }, [loanId, loanAvailable, detailAttempt]) // eslint-disable-line react-hooks/exhaustive-deps

  // AI translation of the English description into the UI language (non-EN only).
  const [translation, setTranslation] = useState<string | null>(null)
  const [translating, setTranslating] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  // Why the last ask got no translation: 'failed', 'closed' (Kiva says the loan stopped
  // raising money since this page read it) or 'limited' (this browser asked too often).
  const [translateError, setTranslateError] = useState<'failed' | 'closed' | 'limited' | null>(null)
  // Which ask a translation answers. This view stays mounted from one loan to the next, so an
  // answer that comes back after the lender has moved to another loan or language, or asked
  // again, answers an ask no longer on screen and is dropped. A count, not the loan and
  // language: after loan A, B and A again, the first ask for A is still not this one.
  const translationAsk = useRef(0)
  const mounted = useMountedRef()
  useEffect(() => {
    translationAsk.current++
    setTranslation(null)
    setShowOriginal(false)
    setTranslateError(null)
    setTranslating(false)
  }, [loanId, locale])

  const [activeTab, setActiveTab] = useState<number>(() => {
    const stored = localStorage.getItem('loan_active_tab')
    return stored ? parseInt(stored, 10) : DETAILS_TAB
  })

  const closeButton = onClose && (
    <button type="button" className="btn btn-light kl-loan-close" aria-label={t('close')} title={t('close')} onClick={onClose}>
      <svg viewBox="0 0 16 16" width="1.1em" height="1.1em" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M2 2l12 12M14 2L2 14" />
      </svg>
    </button>
  )

  if (!loan) {
    return (
      <header className="kl-loan-header">
        <h3>{t('loading_ellipsis')}</h3>
        <div className="kl-loan-actions">{closeButton}</div>
      </header>
    )
  }

  // A Direct loan has no field partner, so the remembered Partner tab would leave
  // the panel showing nothing but its own tab headers. Details stands in. What is
  // remembered is left alone, so Partner comes back on the next loan that has one.
  const shownTab = activeTab === PARTNER_TAB && !loan.partner_id ? DETAILS_TAB : activeTab

  const fundedPerc = (loan.funded_amount * 100) / loan.loan_amount
  const basketPerc = (loan.basket_amount * 100) / loan.loan_amount

  const matchingNames = getMatchingCriteria(loan)

  const pictured = loan.borrowers.filter((b) => b.pictured)
  const notPictured = loan.borrowers.filter((b) => !b.pictured)

  const handleTabSelect = (tab: number) => {
    setActiveTab(tab)
    localStorage.setItem('loan_active_tab', String(tab))
  }

  const handleLend = () => {
    addToBasket(loan.id)
  }

  const handleRemove = () => {
    removeFromBasket(loan.id)
  }

  const renderBorrowerPill = (b: { first_name: string; gender: string }) => (
    <span
      key={b.first_name + b.gender}
      className={`borrower-pill ${b.gender === 'F' ? 'borrower-female' : 'borrower-male'}`}
    >
      {b.first_name}
    </span>
  )

  const timeAgo = (d: Date | string | number) => relativeTime(d)

  const loanUrl = `https://www.kiva.org/lend/${loan.id}`
  // Read at render: the partner list is already loaded by the time a loan can be shown.
  const partnerName = loan.partner_id ? getKivaLoans()?.getPartner(loan.partner_id)?.name : undefined
  const exceedsLimit = currentTotal + lendAmountFor(loan.kl_still_needed) > BASKET_MAX
  const lendAmount = currency(lendAmountFor(loan.kl_still_needed), { min: 0, max: 2 })
  const tags = loan.kls_tags ?? []
  const themes = loan.themes ?? []
  const descriptionText = loan.description?.texts?.en
  // Counted from the last month the repayment chart draws once its months are here, so
  // "Final Repayment In" and the chart always describe the same schedule; the catalog's
  // count until then.
  const lastMonth = loan.kl_repayments?.length ? loan.kl_repayments[loan.kl_repayments.length - 1] : null
  const monthsLeft = lastMonth?.date ? monthsUntilMonth(lastMonth.date) : loan.kls_repaid_in
  const canTranslate = loan.status === 'fundraising'
  const handleTranslate = async () => {
    if (!descriptionText || translating || !canTranslate) return
    const ask = ++translationAsk.current
    const stillShown = () => mounted.current && translationAsk.current === ask
    setTranslating(true)
    setTranslateError(null)
    // The try holds only the request, so a failure is the translator's, never an error in showing it.
    let result: string
    try {
      result = await translateLoan(loan.id, locale)
    } catch (error) {
      const closed = error instanceof TranslateError && error.code === 'not_fundraising'
      // A loan that closed since the page read it is not a failure: the lender is told,
      // and its status is read again so the page stops offering to lend to it.
      // Anything else is reported whether or not the lender is still on this loan.
      if (!closed) reportProblem(`Translating a loan's story failed: ${reasonOf(error)}`)
      if (!stillShown()) return
      setTranslateError(closed ? 'closed' : error instanceof TranslateError && error.code === 'rate_limited' ? 'limited' : 'failed')
      setTranslating(false)
      if (closed) setDetailAttempt((v) => v + 1)
      return
    }
    if (!stillShown()) return
    setTranslation(result)
    setShowOriginal(false)
    setTranslating(false)
  }

  return (
    <div className="Loan">
      <header className="kl-loan-header">
        <h1>
          <a href={loanUrl} target="_blank" rel="noopener noreferrer" title={t('view_kiva')}>
            <span
              style={{
                display: 'inline-block',
                width: 18,
                height: 18,
                lineHeight: '18px',
                borderRadius: '50%',
                background: 'var(--kl-green)',
                color: '#fff',
                textAlign: 'center',
                fontSize: 11,
                fontWeight: 700,
                verticalAlign: 'middle',
                marginRight: 6,
                position: 'relative',
                top: -2,
              }}
            >
              K
            </span>
          </a>
          {loan.name}
        </h1>
        <div className="kl-loan-actions">
          {inBasket ? (
            <button className="btn btn-danger" onClick={handleRemove}>
              {t('remove_basket')}
            </button>
          ) : exceedsLimit ? (
            <button className="btn btn-success" disabled>
              {t('lend')} · {t('basket_limit_reached')}
            </button>
          ) : (
            // One button and no amount to pick beside it: a choice here would be one
            // Kiva never sees. Its hint names the amount the loan is added at.
            <button
              className="btn btn-success"
              disabled={loan.status !== 'fundraising' || detailLoading || detailError}
              title={t('lend_adds_at_amount', { amount: lendAmount })}
              onClick={handleLend}
            >
              {t('lend')}
            </button>
          )}
          {closeButton}
        </div>
      </header>

      {detailError && (
        <div className="alert alert-warning" role="alert">
          <p>{t('loan_status_check_failed')}</p>
          <button className="btn btn-outline-secondary" onClick={() => setDetailAttempt(v => v + 1)}>{t('retry_loan_details')}</button>
        </div>
      )}
      {['funded', 'expired', 'unavailable'].includes(loan.status) && (
        <div className="alert alert-warning py-1 mb-2">
          {t(loan.status === 'funded' ? 'loan_status_funded' : loan.status === 'expired' ? 'loan_status_expired' : 'loan_status_unavailable')}
        </div>
      )}

      {/* Tabs */}
      <ul className="nav nav-tabs kl-loan-tabs">
        <li className="nav-item">
          <button
            className={`nav-link${shownTab === IMAGE_TAB ? ' active' : ''}`}
            onClick={() => handleTabSelect(IMAGE_TAB)}
          >
             {t('image')}
          </button>
        </li>
        <li className="nav-item">
          <button
            className={`nav-link${shownTab === DETAILS_TAB ? ' active' : ''}`}
            onClick={() => handleTabSelect(DETAILS_TAB)}
          >
            {t('details_2')}
          </button>
        </li>
        {loan.partner_id && (
          <li className="nav-item kl-partner-tab">
            {/* The tab names the partner, so who is behind the loan shows without opening
                it. It is the one tab that may shrink: a long name ends in an ellipsis and
                the full name is in the tooltip. */}
            <button
              className={`nav-link${shownTab === PARTNER_TAB ? ' active' : ''}`}
              onClick={() => handleTabSelect(PARTNER_TAB)}
              title={partnerName}
            >
              <span>{t('partner_2')}</span>
              {partnerName ? <span className="kl-partner-tab-name">{partnerName}</span> : null}
            </button>
          </li>
        )}
        {/* The status check on opening a loan says so here, at the end of the tab strip.
            The words are always laid out and only their visibility changes, so opening a
            loan moves nothing on the page. */}
        <li className="kl-loan-checking" role="status" style={{ visibility: detailLoading ? 'visible' : 'hidden' }}>
          {t('loading_ellipsis')}
        </li>
      </ul>

      <div className="ample-padding-top" key={detailVersion}>
        {/* Image tab */}
        {shownTab === IMAGE_TAB && (
          <div className="fullsizeImage">
            <KivaImage
              loan={loan}
              useThumbAsBackground
              type="width"
              image_width={800}
              enlargeable
            />
            <div className="card mt-2">
              <div className="card-body py-2">
                {loan.borrowers.length > 1 && (
                  <p className="text-muted small mb-1">{t('no_particular_order')}</p>
                )}
                <p className="mb-1">
                   {t('pictured')}: {pictured.length ? pictured.map(renderBorrowerPill) : t('none')}
                </p>
                <p className="mb-0">
                   {t('not_pictured')}:{' '}
                  {notPictured.length ? notPictured.map(renderBorrowerPill) : t('none')}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Details tab */}
        {shownTab === DETAILS_TAB && (
          <div>
            {/* Funding progress bar — striped Flatly success + warning */}
            {/* Kept in the layout while it has nothing certain to show, so the details below do not jump. */}
            <div className="progress" style={{ visibility: detailLoading || detailError || loan.status === 'unavailable' ? 'hidden' : undefined }}>
              <div
                className="progress-bar progress-bar-striped"
                style={{
                  width: `${Math.min(fundedPerc, 100)}%`,
                  backgroundColor: 'var(--kl-success)',
                }}
              />
              <div
                className="progress-bar"
                style={{
                  width: `${Math.min(basketPerc, 100 - fundedPerc)}%`,
                  backgroundColor: 'var(--kl-warning)',
                }}
              />
            </div>

            <p className="fw-bold mb-2">
              {data(loan.location.country)} | {sector(loan.sector)} | {data(loan.activity)} | {loan.use}
            </p>

            <div className="d-flex gap-3">
              {/* Left detail column: each fact is a direct child, so the stack's gap spaces it. */}
              <div className="kl-facts" style={{ flex: '1 1 50%', minWidth: 0 }}>
                <div>
                  <div className="detail-label">{t('matches_saved_searches')}</div>
                  <div>
                  {matchingNames.length > 0
                    ? matchingNames.map((name, i) => (
                        <span key={name}>
                          {i > 0 ? ', ' : ''}
                          <a
                            href="#"
                            onClick={(e) => {
                              e.preventDefault()
                              loadSearch(name)
                            }}
                          >
                             {t(name)}
                          </a>
                        </span>
                       ))
                    : t('none')}
                  </div>
                </div>

                <div>
                  <div className="detail-label">{t('tags')}</div>
                  <div>{tags.length ? tags.map((tag) => humanize(tag)).join(', ') : t('none')}</div>
                </div>

                {themes.length > 0 && (
                  <div>
                    <div className="detail-label">{t('themes')}</div>
                    <div>{themes.join(', ')}</div>
                  </div>
                )}

                <div>
                  <div className="detail-label">
                    {t(loan.borrowers.length === 1 ? 'borrower' : 'borrowers')}
                  </div>
                  <div>
                  {loan.borrowers.length === 1
                    ? loan.kl_percent_women === 100
                      ? t('female')
                      : t('male')
                    : t('count_percent_percent_female', { count: loan.borrowers.length, percent: Math.round(loan.kl_percent_women ?? 0) })}
                  </div>
                </div>

                {loan.kl_posted_date && (
                  <div>
                    <div className="detail-label">{t('posted')}</div>
                    <div>
                    {date(loan.kl_posted_date, { dateStyle: 'medium', timeStyle: 'short' })} ({timeAgo(loan.posted_date)})
                    </div>
                  </div>
                )}

                {loan.status !== 'fundraising' && (
                  <div>
                    <div className="detail-label">{t('status')}</div>
                    <div>{data(humanize(loan.status))}</div>
                  </div>
                )}

                {loan.status === 'fundraising' && loan.kl_planned_expiration_date && (
                  <div>
                    <div className="detail-label">{t('expires')}</div>
                    <div>
                    {date(loan.kl_planned_expiration_date, { dateStyle: 'medium', timeStyle: 'short' })} ({timeAgo(loan.planned_expiration_date ?? '')})
                    </div>
                  </div>
                )}

                {loan.terms.disbursal_date && (
                  <div>
                    <div className="detail-label">{t('disbursed')}</div>
                    <div>
                    {date(loan.terms.disbursal_date, { dateStyle: 'medium' })} ({timeAgo(loan.terms.disbursal_date)})
                    </div>
                  </div>
                )}

                {loan.status === 'fundraising' && monthsLeft != null && (
                  <div>
                    <div className="detail-label">{t('final_repayment')}</div>
                    <div>{t(pluralCategory(locale, monthsLeft) === 'one' ? 'count_months_one' : 'count_months', { count: number(monthsLeft) })}</div>
                  </div>
                )}

                {loan.status === 'fundraising' && (
                  <>
                    {loan.kl_dollars_per_hour && (
                      <div>
                        <span className="detail-label">{t('dollar_hour_2')}</span>{' '}
                        {currency(loan.kl_dollars_per_hour(), 2)}
                      </div>
                    )}
                    <div>
                      <span className="detail-label">{t('amount')}</span>{' '}
                      {currency(loan.loan_amount)}{' '}
                      <span style={{ color: 'var(--kl-text-muted)' }}>|</span>{' '}
                      <span className="detail-label">{t('funded')}</span>{' '}
                      {currency(loan.funded_amount)}
                    </div>
                    <div>
                      <span className="detail-label">{t('baskets')}</span>{' '}
                      {currency(loan.basket_amount)}{' '}
                      <span style={{ color: 'var(--kl-text-muted)' }}>|</span>{' '}
                      {loan.status === 'fundraising' && !detailError && !detailLoading && <>
                        <span className="detail-label">{t('still_needed')}</span>{' '}
                        {currency(loan.kl_still_needed ?? 0)}
                      </>}
                    </div>
                  </>
                )}
              </div>

              {/* Right detail column: repayment graph */}
              <div style={{ flex: '1 1 50%', minWidth: 0 }}>
                {loan.kl_repayments && <RepaymentGraphs loan={loan} />}
                {!detailLoading && !detailError && !loan.kl_repayments?.length && <p>{t('repayment_public_unavailable')}</p>}
              </div>
            </div>

            {descriptionText && (
              <div className="mt-3">
                {locale !== 'en' && aiServerEnabled && (
                  <div className="mb-1">
                    {!translation ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-success"
                        onClick={handleTranslate}
                        disabled={translating || !canTranslate}
                        aria-describedby={canTranslate ? undefined : 'translate-fundraising-only'}
                      >
                        {translating ? t('translating_ellipsis') : t('translate')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-link p-0"
                        onClick={() => setShowOriginal((o) => !o)}
                      >
                        {showOriginal ? t('show_translation') : t('show_original')}
                      </button>
                    )}
                    {!translation && !canTranslate && !translateError && (
                      <span id="translate-fundraising-only" className="text-muted small ms-2">{t('translation_fundraising_only')}</span>
                    )}
                    {translateError && (
                      <span className={`${translateError === 'closed' ? 'text-muted' : 'text-danger'} small ms-2`} role="status">
                        {t(translateError === 'closed' ? 'translation_loan_closed' : translateError === 'limited' ? 'translation_rate_limited' : 'translation_failed_try_again')}
                      </span>
                    )}
                  </div>
                )}
                <LoanDescription html={translation && !showOriginal ? translation : descriptionText} />
              </div>
            )}
          </div>
        )}

        {/* Partner tab */}
        {shownTab === PARTNER_TAB && loan.partner_id && (() => {
          const kl = getKivaLoans()
          const partner = kl?.getPartner(loan.partner_id)
          return partner ? <PartnerDetail partner={partner} /> : <p>{t('partner_data_not_available')}</p>
        })()}
      </div>
    </div>
  )
}
