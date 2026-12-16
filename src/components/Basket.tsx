import { useState, useMemo, useCallback, useEffect, useRef } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  ComposedChart,
  Bar,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  ReferenceArea,
  ResponsiveContainer,
} from 'recharts'
import { Button, ButtonGroup } from '../ui'
import { useLoanStore, useUtilsStore } from '../stores'
import { CHECKOUT_FRESH_MS } from '../lib/searchStages'
import { showConfirm } from '../lib/dialog'
import type { BasketEntry } from '../stores'
import BasketListItem from './BasketListItem'
import Loan from './Loan'
import { getKivaLoans } from '../api/kiva'
import { createPointerStore, usePointerValue, type PointerStore } from '../lib/pointerStore'
import { markOpenIntent, useRevealOnOpen } from '../lib/useRevealOnOpen'
import { useI18n } from '../i18n'
import { lsj } from '../lib/localStorage'
import BasketMix, { BasketSpreadLine } from './BasketMix'
import { groupName } from '../lib/basketMixNames'
import {
  buildBasketMix,
  concentrationWarnings,
  findGroup,
  formatMixFilter,
  parseMixFilter,
  sanitizeLimits,
  type MixFilter,
} from '../lib/basketMix'
import { useActiveExposure } from '../lib/useActiveExposure'
import { useMountedRef } from '../lib/useMountedRef'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { ReplacementOffers } from './ReplacementOffers'
import { basketNoticeText } from '../lib/basketNotice'
import { kivaHandoff, minutesAtKiva, KIVA_LEND_AMOUNT, KIVA_SIGNED_OUT_LIMIT } from '../lib/kivaCheckout'

/**
 * From this many loans, the page says how long Kiva will need: twenty take it
 * about half a minute (KIVA_SECONDS_PER_LOAN), long enough to look stuck to
 * someone who was not told.
 */
const SLOW_AT_KIVA_FROM = 20
import {
  buildBasketRepayments,
  type BasketRepaymentMonth,
  type BasketRepaymentSeries,
} from '../lib/basketRepayments'
import { MONTH_FORMAT } from '../../server/repaymentSchedule.mjs'
import { pluralCategory } from '../lib/pluralCategory'
import { formatMonthSpan } from '../lib/repaymentMonth'

// ---------------------------------------------------------------------------
// BasketRepaymentChart - combined repayment forecast across all basket items
// ---------------------------------------------------------------------------

function useBreakDownByLoan(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(BREAK_DOWN_KEY) === 'true'
    } catch {
      return false
    }
  })
  const set = useCallback((next: boolean) => {
    setOn(next)
    try {
      localStorage.setItem(BREAK_DOWN_KEY, String(next))
    } catch {
      // not remembered; the checkbox still works
    }
  }, [])
  return [on, set]
}

const BREAK_DOWN_KEY = 'kl_basket_repay_by_loan'

/** Over Recharts' own layers for areas, bars and lines (100 to 400), under its tooltip. */
const QUIET_RUN_Z = 500

/** Room for a month's name ('Mar 2027') at the axis's 9px, as the loan page's chart gives it. */
const MONTH_NAME_WIDTH = 60

/**
 * Which loan the pointer is over, so the hint names that one rather than listing
 * the whole month. Recharts' own tooltip reports every series at the hovered
 * category, which in a stack of twenty loans is not a hint.
 */
type HoveredBand = { key: string; month: string; amount: number }

function StackHint({
  store,
  allSeries,
  row,
  labels,
  currency,
}: {
  store: PointerStore<HoveredBand>
  allSeries: BasketRepaymentSeries[]
  row?: BasketRepaymentMonth
  labels: { month: string; cumulative: string; quiet: (row: BasketRepaymentMonth) => string }
  currency: (v: number, o: number) => string
}) {
  const hovered = usePointerValue(store)
  const series = hovered ? allSeries.find((s) => s.key === hovered.key) ?? null : null
  const amount = hovered?.amount ?? null
  const month = hovered?.month ?? null
  if (series && amount !== null) {
    return (
      <div className="kl-stack-hint">
        <span className="kl-stack-hint-swatch" style={{ background: series.color }} />
        <strong>{series.name}</strong>
        <span>
          {month} · {currency(amount, 2)}
        </span>
      </div>
    )
  }
  // Off a band but still on the chart: the month's own figures, which reading
  // the cumulative line depends on and which the breakdown must not cost.
  if (!row) return null
  return (
    <div className="kl-stack-hint kl-stack-hint-month">
      <strong>{row.quiet ? labels.quiet(row) : row.label}</strong>
      <span>
        {row.quiet ? null : <>{labels.month} {currency(row.amount, 2)} · </>}
        {labels.cumulative} {currency(row.cumulativeAmount, 2)}
      </span>
    </div>
  )
}

/**
 * The row that stands for a run of months with no repayment: a band across the
 * plot that says how long, and which months when there is room to.
 */
function QuietRunLabel({
  viewBox,
  wordings,
  gutter,
}: {
  viewBox?: { x?: number; y?: number; width?: number; height?: number }
  /** The same fact from most said to least; the first that fits is drawn. */
  wordings: string[]
  /** The width of the month names left of the plot, which this row leaves empty. */
  gutter: number
}) {
  const { x = 0, y = 0, width = 0, height = 0 } = viewBox ?? {}
  // 11px text runs about 6px a character. What does not fit is left out rather
  // than clipped: pointing at the row still gives the whole sentence.
  const fitting = wordings.find((wording) => wording.length * 6 + 16 <= width)
  const text = fitting ?? wordings[wordings.length - 1]
  // A plot too narrow even for the least is a phone's: there the text is centred
  // on the whole row, across the space a month's name would have taken.
  const centre = fitting ? x + width / 2 : x + (width - gutter) / 2
  return (
    <text
      className="kl-quiet-run-label"
      x={centre}
      y={y + height / 2}
      textAnchor="middle"
      dominantBaseline="central"
    >
      {text}
    </text>
  )
}

function BasketRepaymentChart({
  entries,
  onSelectLoan,
}: {
  entries: BasketEntry[]
  onSelectLoan: (loanId: number) => void
}) {
  const { t, date, currency, number, locale } = useI18n()
  const [byLoan, setByLoan] = useBreakDownByLoan()
  // Not state: see src/lib/pointerStore.ts. Pointing at a band must not
  // re-render the chart, or the band being pressed is replaced mid-click.
  const [hoverStore] = useState(() =>
    // The amount too: data refreshing under a still pointer must not leave the
    // hint showing what the band used to be worth.
    createPointerStore<HoveredBand>((a, b) => a.key === b.key && a.month === b.month && a.amount === b.amount),
  )

  // A repayment month is 00:00 UTC on its first day, shown in UTC (server/repaymentSchedule.mjs).
  const formatMonth = useCallback(
    (when: number) => date(when, MONTH_FORMAT),
    [date],
  )
  const { months: data, series, spanMonths, skippedCount } = useMemo(
    () => buildBasketRepayments(entries, formatMonth),
    [entries, formatMonth],
  )

  if (!data.length) {
    if (skippedCount > 0) {
      return (
        <div className="card mb-3">
          <div className="card-body">
            <div className="alert alert-info mb-0">
              {t('repayment_schedule_data_not_yet')}
            </div>
          </div>
        </div>
      )
    }
    return null
  }

  const chartHeight = Math.max(300, Math.min(data.length * 22, 900))
  const dollar = (v: number | string) => currency(v, { min: 0, max: 2 })
  const rowByKey = new Map(data.map((row) => [row.key, row]))
  const quietText = (row: BasketRepaymentMonth, withMonths: boolean) => {
    if (!row.quiet) return row.label
    const duration = formatMonthSpan(locale, row.quiet.months)
    return withMonths
      ? t('no_repayments_for_from_to', {
          duration,
          from: formatMonth(row.quiet.from),
          to: formatMonth(row.quiet.to),
        })
      : t('no_repayments_for', { duration })
  }
  const quietRows = data.filter((row) => row.quiet)

  return (
    <div className="card mb-3">
      <div className="card-body p-2">
        <div className="d-flex align-items-baseline justify-content-between flex-wrap gap-2">
          <h4 className="mb-0">{t('repayments')}: {t(pluralCategory(locale, spanMonths) === 'one' ? 'count_months_one' : 'count_months', { count: number(spanMonths) })}</h4>
          {/* The breakdown is off by default: one bar per month is the question
              most lenders are asking. The choice is remembered. */}
          <label className="kl-inline-check">
            <input
              type="checkbox"
              checked={byLoan}
              onChange={(e) => {
                setByLoan(e.target.checked)
                hoverStore.set(null)
              }}
            />
            <span>{t('break_down_by_loan')}</span>
          </label>
        </div>
        {byLoan ? (
          <div className="kl-chart-hint">{t('pick_a_band_to_open_that_loan')}</div>
        ) : null}
        {skippedCount > 0 ? (
          <div className="alert alert-warning py-1 mb-2">
            {t('repayment_data_unavailable_skipped_total', {
              skipped: skippedCount,
              total: entries.length,
            })}
          </div>
        ) : null}
        <ResponsiveContainer width="100%" height={chartHeight}>
          <ComposedChart
            data={data}
            layout="vertical"
            margin={{ left: 10, right: 10, top: 5, bottom: 12 }}
            barCategoryGap="25%"
            onMouseLeave={() => hoverStore.set(null)}
          >
            {/* Two $ scales: monthly (bottom axis / bars) and cumulative
                (top axis / line). The legend names each series, so the axes
                carry no inline title (avoids colliding with the legend). */}
            <XAxis
              xAxisId="amount"
              type="number"
              orientation="bottom"
              domain={[0, 'dataMax']}
              tick={{ fontSize: 10 }}
              tickFormatter={dollar}
              height={24}
            />
            <XAxis
              xAxisId="cumulative"
              type="number"
              orientation="top"
              domain={[0, 'dataMax']}
              tick={{ fontSize: 10 }}
              tickFormatter={dollar}
              height={20}
            />
            {/* Keyed by the row, not by the month's name: a quiet run has no
                single month to be named after, so its tick is left empty and the
                band across the plot says what it is. */}
            <YAxis
              dataKey="key"
              type="category"
              tick={{ fontSize: 9 }}
              tickFormatter={(key: string) => rowByKey.get(key)?.label ?? ''}
              width={MONTH_NAME_WIDTH}
              interval={0}
            />
            {quietRows.map((row) => (
              <ReferenceArea
                key={row.key}
                xAxisId="amount"
                y1={row.key}
                y2={row.key}
                className="kl-quiet-run"
                // Above the cumulative line, which would otherwise run through the words.
                zIndex={QUIET_RUN_Z}
                fill="var(--kl-text-muted)"
                fillOpacity={0.1}
                stroke="var(--kl-text-muted)"
                strokeOpacity={0.5}
                strokeDasharray="3 3"
                label={(props: { viewBox?: { x?: number; y?: number; width?: number; height?: number } }) => (
                  <QuietRunLabel
                    viewBox={props.viewBox}
                    gutter={MONTH_NAME_WIDTH}
                    wordings={[
                      quietText(row, true),
                      quietText(row, false),
                      formatMonthSpan(locale, row.quiet?.months ?? 0),
                    ]}
                  />
                )}
              />
            ))}
            {byLoan ? (
              <Tooltip
                cursor={{ fill: 'rgba(255,255,255,0.05)' }}
                content={({ payload }) => (
                  <StackHint
                    store={hoverStore}
                    allSeries={series}
                    row={payload?.[0]?.payload as BasketRepaymentMonth | undefined}
                    labels={{
                      month: t('monthly_repayment'),
                      cumulative: t('cumulative'),
                      quiet: (quiet) => quietText(quiet, true),
                    }}
                    currency={(v, digits) => currency(v, digits)}
                  />
                )}
              />
            ) : (
              <Tooltip
                formatter={(value) => currency(value, 2)}
                labelFormatter={(key) => {
                  const row = rowByKey.get(String(key))
                  return row ? quietText(row, true) : ''
                }}
              />
            )}
            <Legend
              verticalAlign="bottom"
              height={28}
              iconSize={12}
              wrapperStyle={{ fontSize: 12, paddingTop: 10 }}
            />
            {byLoan ? (
              series.map((s) => (
                <Bar
                  key={s.key}
                  xAxisId="amount"
                  dataKey={`byLoan.${s.key}`}
                  stackId="loans"
                  fill={s.color}
                  stroke="var(--kl-surface)"
                  strokeWidth={1}
                  name={s.name}
                  isAnimationActive={false}
                  cursor="pointer"
                  // A basket of thirty loans would bury the chart under thirty
                  // legend entries. The hint under the pointer names them one at
                  // a time instead, which is what a lender is asking anyway.
                  legendType="none"
                  onMouseEnter={(entry: { payload?: BasketRepaymentMonth }) =>
                    hoverStore.set({
                      key: s.key,
                      month: entry?.payload?.label ?? '',
                      amount: entry?.payload?.byLoan?.[s.key] ?? 0,
                    })
                  }
                  onMouseLeave={() => hoverStore.set(null)}
                  onClick={() => onSelectLoan(s.id)}
                />
              ))
            ) : (
              /* no barSize: bars scale with the row band (50% bar, 50% gap) */
              <Bar
                xAxisId="amount"
                dataKey="amount"
                fill="#e8871a"
                // Same hairline as the loan repayment chart: bars part from the area by shape too.
                stroke="var(--kl-surface)"
                strokeWidth={1}
                name={t('monthly_repayment')}
                isAnimationActive={false}
              />
            )}
            <Area
              xAxisId="cumulative"
              dataKey="cumulativeAmount"
              stroke="var(--kl-green-text)"
              fill="rgba(44, 140, 94, 0.15)"
              name={t('cumulative')}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

/**
 * Basket page showing all basket items, total amount, and checkout button.
 * Checkout is a link to the Kiva address that adds these loans to the lender's
 * basket there (src/lib/kivaCheckout.ts).
 */
export default function Basket() {
  const i18n = useI18n()
  const { t, number, currency, locale } = i18n
  const getBasket = useLoanStore((s) => s.getBasket)
  const clearBasket = useLoanStore((s) => s.clearBasket)
  const removeFromBasket = useLoanStore((s) => s.removeFromBasket)
  const basketSignature = useLoanStore((s) =>
    s.basket.map((item) => `${item.loan_id}:${item.amount}`).join(','),
  )
  const rawBasketCount = useLoanStore((s) => s.basket.length)
  const loanCount = useLoanStore((s) => s.loans.length)
  const downloading = useLoanStore((s) => s.downloading)
  const basketNotice = useLoanStore((s) => s.basketNotice)
  const setBasketNotice = useLoanStore((s) => s.setBasketNotice)
  const beginCheckout = useLoanStore((s) => s.beginCheckout)
  const clearPendingCheckout = useLoanStore((s) => s.clearPendingCheckout)
  const batchRemoveFromBasket = useLoanStore((s) => s.batchRemoveFromBasket)
  const reconcileBasketOrphans = useLoanStore((s) => s.reconcileBasketOrphans)
  const lenderId = useUtilsStore((s) => s.lenderId)

  const navigate = useNavigate()
  // The address says which loan is open, the way it does beside the search
  // results: /basket/:id is a place the lender can return to or hand to someone.
  const { id: routeLoanId } = useParams<{ id: string }>()
  const selectedId = routeLoanId ? parseInt(routeLoanId, 10) : null
  // The list's narrowing (?show=) is part of the view, so opening or closing a loan keeps it.
  const { search } = useLocation()
  const keepView = useMemo(() => {
    const show = new URLSearchParams(search).get('show')
    return show ? `?${new URLSearchParams({ show })}` : ''
  }, [search])
  const showBasket = useCallback(
    (id: number | null) => navigate(`${id === null ? '/basket' : `/basket/${id}`}${keepView}`, { replace: id === null }),
    [navigate, keepView],
  )
  const [searchParams, setSearchParams] = useSearchParams()

  // /basket?clear=1 is where Kiva's retired basket address sent the checkout tab
  // back to, and where the older #/clear-basket address resolves. One arriving
  // from history or an old tab tells any other open tab to reconcile; this tab
  // reconciles on mount like any visit. The flag empties nothing by itself: it
  // says a basket was handed over, not that it was paid for (T1.1).
  const checkoutReturnHandled = useRef(false)
  useEffect(() => {
    if (checkoutReturnHandled.current || !searchParams.has('clear')) return
    checkoutReturnHandled.current = true
    try {
      if ('BroadcastChannel' in window) {
        const bc = new BroadcastChannel('kivalens')
        bc.postMessage({ type: 'checkout-returned' })
        bc.close()
      }
    } catch {
      /* BroadcastChannel unavailable - other tabs reconcile when focused */
    }
    const rest = new URLSearchParams(searchParams)
    rest.delete('clear')
    setSearchParams(rest, { replace: true })
  }, [searchParams, setSearchParams])

  // Fetch full details for basket loans missing repayment data
  const [repayVersion, setRepayVersion] = useState(0)
  const basketEntries: BasketEntry[] = useMemo(
    () => getBasket(),
    [basketSignature, getBasket, rawBasketCount, loanCount, repayVersion],
  )
  const mounted = useMountedRef()
  useEffect(() => {
    const missing = basketEntries
      .filter((e) => e.loan && !e.loan.kl_repayments?.length)
    if (missing.length) {
      const kl = getKivaLoans()
      const loans = missing.map((e) => e.loan!)
      // Some loans may have come back even when others could not be checked, so the rows are
      // read again either way.
      kl.fetchDescrAndRepayments(loans)
        .catch(() => { /* fetchDescrAndRepayments has reported it */ })
        .finally(() => {
          if (mounted.current) setRepayVersion((v) => v + 1)
        })
    }
  }, [basketEntries.map((e) => e.id).join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  // Judged against the basket ITSELF, which is stored in the browser and is there
  // on the first render — not against the hydrated rows, which wait on the loan
  // set. Against the rows, an address opened cold closed itself before its loan
  // ever arrived, which is precisely the case a link has to survive.
  const inBasketIds = useLoanStore((s) => s.basket.some((item) => item.loan_id === selectedId))
  useEffect(() => {
    if (selectedId != null && !inBasketIds) showBasket(null)
  }, [selectedId, inBasketIds, showBasket])

  // A checkout link is an attempt, never proof of payment. Only a new public
  // portfolio match for this account can settle a loan without a manual choice.
  const pending = useLoanStore(s => s.pendingCheckout)
  const setChecked = (checked: number[]) => {
    if (pending && pending === useLoanStore.getState().pendingCheckout) {
      useLoanStore.setState({ pendingCheckout: { ...pending, checked } })
    }
  }
  const [checkStatus, setCheckStatus] = useState<'idle' | 'busy' | 'failed' | 'expired'>('idle')
  const checking = useRef<typeof pending>(null)
  const reconcileCheckout = useCallback(async () => {
    const attempt = useLoanStore.getState().pendingCheckout
    if (!attempt || checking.current === attempt || !lenderId || attempt.account !== lenderId ||
        !attempt.alreadySupported) return
    if (Date.now() - attempt.at > CHECKOUT_FRESH_MS) {
      setCheckStatus('expired')
      return
    }
    checking.current = attempt
    const stillHere = () => mounted.current && useUtilsStore.getState().lenderId === lenderId &&
      useLoanStore.getState().pendingCheckout === attempt
    setCheckStatus('busy')
    try {
      const supported = new Set(await getKivaLoans().refreshLenderFundraisingLoans(lenderId))
      if (!stillHere()) return
      const before = new Set(attempt.alreadySupported)
      const confirmed = attempt.ids.filter(id => supported.has(id) && !before.has(id))
      if (confirmed.length) {
        batchRemoveFromBasket(confirmed, 'portfolio')
        setBasketNotice(t('count_loans_confirmed_kiva_removed', { count: confirmed.length }))
      }
    } catch (error) {
      reportProblem(`Checking a checkout against the lender's loans at Kiva failed, so the lender was asked: ${reasonOf(error)}`)
      if (stillHere()) setCheckStatus('failed')
    } finally {
      if (checking.current === attempt) {
        checking.current = null
        if (mounted.current) setCheckStatus(status => status === 'busy' ? 'idle' : status)
      }
    }
  }, [lenderId, batchRemoveFromBasket, setBasketNotice, t, mounted])

  const selected = pending?.checked ?? []
  const removeSelected = () => {
    if (!selected.length || pending !== useLoanStore.getState().pendingCheckout) return
    batchRemoveFromBasket(selected, 'manual')
    setBasketNotice(t('count_loans_removed_basket_after', { count: selected.length }))
  }

  useEffect(() => {
    // Let the stores finish restoring the account and basket before the first check.
    let active = true
    queueMicrotask(() => { if (active) void reconcileCheckout() })
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reconcileCheckout()
    }
    document.addEventListener('visibilitychange', onVisible)
    let bc: BroadcastChannel | null = null
    if ('BroadcastChannel' in window) {
      bc = new BroadcastChannel('kivalens')
      bc.onmessage = (e) => {
        if ((e.data as { type?: string })?.type === 'checkout-returned') void reconcileCheckout()
      }
    }
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisible)
      bc?.close()
    }
  }, [reconcileCheckout])

  const amountSum = useMemo(
    () =>
      basketEntries
        .filter((e) => e.loan && (e.loan.kl_still_needed ?? 0) > 0)
        .reduce((sum, e) => sum + e.amount, 0),
    [basketEntries],
  )

  const basketCount = basketEntries.length

  // What goes to Kiva at checkout: the loans still raising money.
  const lendable = useMemo(
    () => basketEntries.filter((e) => e.loan && (e.loan.kl_still_needed ?? 0) > 0),
    [basketEntries],
  )
  const mix = useMemo(
    () => buildBasketMix(lendable, (id) => getKivaLoans()?.getPartner(id)),
    [lendable],
  )
  // Read when the page opens; Options is another page, so a change there is seen on return.
  const [limits] = useState(() => sanitizeLimits(lsj.get('Options')))
  const exposure = useActiveExposure(mix.count > 0)
  const warnings = useMemo(
    () => concentrationWarnings(mix, exposure.status === 'ready' ? exposure.exposure : null, limits),
    [mix, exposure, limits],
  )

  // A breakdown row or a warning narrows the list to its loans. The narrowing is in
  // the address (/basket?show=partner.p20), so Back steps out of it and a reload
  // keeps it.
  const mixFilter = parseMixFilter(searchParams.get('show'))
  const filterGroup = findGroup(mix, mixFilter)
  const setMixFilter = useCallback(
    (filter: MixFilter | null) =>
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        if (filter) next.set('show', formatMixFilter(filter))
        else next.delete('show')
        return next
      }),
    [setSearchParams],
  )
  // Removing the last of the group's loans lifts it, since there is nothing left to
  // show. While the basket's loans are still arriving there is nothing to judge it
  // by, so an address opened cold keeps its narrowing.
  const staleFilter = !!mixFilter && !filterGroup && (mix.count > 0 || rawBasketCount === 0)
  useEffect(() => {
    if (!staleFilter) return
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('show')
        return next
      },
      { replace: true },
    )
  }, [staleFilter, setSearchParams])
  const filterIds = filterGroup ? new Set(filterGroup.loanIds) : null
  const listedEntries = filterIds ? basketEntries.filter((e) => filterIds.has(e.id)) : basketEntries
  const listRef = useRef<HTMLDivElement>(null)
  const narrowList = useCallback((filter: MixFilter | null) => {
    setMixFilter(filter)
    if (!filter) return
    // Stacked on a phone, the list is above this column; bring it into view.
    requestAnimationFrame(() => {
      const list = listRef.current
      if (!list) return
      const box = list.getBoundingClientRect()
      if (box.top < 0 || box.top > window.innerHeight) list.scrollIntoView({ block: 'start' })
    })
  }, [setMixFilter])
  const warningsRef = useRef<HTMLDivElement>(null)
  const seeWhy = useCallback(() => {
    const target = warningsRef.current ?? document.getElementById('kl-basket-mix')
    if (!target) return
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' })
    target.focus({ preventScroll: true })
  }, [])

  // Prune basket ids whose loan has left the fundraising set. The nav badge
  // counts raw basket ids while the list only shows hydrated ones, so a
  // raw > hydrated gap means there are orphan ids to verify against Kiva.
  // Gated on a finished load so initial-load "not yet downloaded" can't purge.
  const orphanReconcileRef = useRef(false)
  useEffect(() => {
    if (downloading || loanCount === 0 || rawBasketCount <= basketCount) return
    if (orphanReconcileRef.current) return
    orphanReconcileRef.current = true
    void reconcileBasketOrphans().finally(() => {
      orphanReconcileRef.current = false
    })
  }, [downloading, loanCount, rawBasketCount, basketCount, reconcileBasketOrphans])

  // Where Checkout at Kiva goes: the loans still raising money, at Kiva.
  const handoff = useMemo(
    () => pending ? null : kivaHandoff(lendable.map((e) => ({ id: e.id, amount: e.amount }))),
    [lendable, pending],
  )

  const handleClear = async () => {
    const ok = await showConfirm(t('sure_want_empty_basket'), {
      title: t('empty_basket'),
      confirmLabel: t('empty_basket'),
      danger: true,
    })
    if (ok) {
      clearBasket()
      showBasket(null)
    }
  }

  // Loans are here and none of them can go. While they are still arriving it is too early to say.
  const nothingToSend = !pending && !handoff && basketCount > 0 && !downloading
  // The link itself takes the lender to Kiva. This only notes what went, so the
  // outcome can be reconciled when they come back to this tab.
  const noteCheckout = () => {
    if (!handoff) return
    setCheckStatus('idle')
    beginCheckout(handoff.loans.map((loan) => loan.id))
  }

  // A loan the lender opens — from a row or from a band of the repayment chart —
  // is brought into view if it opened out of sight. In the narrow layout the
  // panel sits below the list and the chart, so the click worked while nothing
  // on screen changed, which reads as a click that did nothing. Only their own
  // opens scroll: arriving at /basket/:id by a link or a reload does not.
  const panelRef = useRevealOnOpen<HTMLDivElement>()
  const openLoan = useCallback(
    (id: number) => {
      markOpenIntent()
      showBasket(id)
    },
    [showBasket],
  )

  const handleSelect = (id: number) => {
    openLoan(id)
  }

  return (
    // Three panes side by side from tablet width up. Below that they stack, each the
    // full width, with the side padding the Search page has there. They are flex
    // panes rather than a grid row so they keep the page's full height and no gutters.
    <div className="d-flex flex-column flex-md-row h-100 w-100 px-2 px-md-0">
      {/* Left column: basket list */}
      <div className="col-md-3 d-flex flex-column">
        <ButtonGroup className="top-only d-flex" style={{ marginBottom: 0 }}>
          <Button className="w-50" disabled={basketCount === 0} onClick={handleClear}>
            {t('empty_basket')}
          </Button>
          <Button
            className="w-50"
            disabled={selectedId == null}
            onClick={() => {
              if (selectedId != null) {
                removeFromBasket(selectedId)
                showBasket(null)
              }
            }}
          >
            {t('remove_selected')}
          </Button>
        </ButtonGroup>

        {basketCount === 0 ? (
          <div className="alert alert-info mt-2">
            {t('there_no_loans_basket')} {t('add_loans')}
            <ul className="mb-0 mt-1">
              <li>{t('click_lend_button_when_viewing')}</li>
              <li>{t('double_click_loan_results')}</li>
              <li>{t('use_bulk_add_button_add')}</li>
            </ul>
          </div>
        ) : null}

        {rawBasketCount > 0 && basketCount === 0 && downloading ? (
          <div className="alert alert-warning mt-2">
            {t('loans_basket_being_restored_please')}
          </div>
        ) : null}

        {filterGroup && mixFilter ? (
          <div className="kl-basket-filter" role="status">
            <span>
              {t('basket_filter_showing', {
                count: number(listedEntries.length),
                total: number(basketCount),
                name: groupName(i18n, mixFilter.dimension, filterGroup),
              })}
            </span>
            <button type="button" className="kl-link-button" onClick={() => setMixFilter(null)}>
              {t('show_all')}
            </button>
          </div>
        ) : null}

        <div className="list-group flex-grow-1 overflow-auto" ref={listRef}>
          {listedEntries.map((entry) => (
            <BasketListItem
              key={entry.id}
              entry={entry}
              onSelect={handleSelect}
              selected={entry.id === selectedId}
            />
          ))}
        </div>
      </div>

      {/* Center column: summary + checkout */}
      <div className="col-md-3 px-3">
        <ReplacementOffers />
        {basketNotice && (
          <div
            className="alert alert-warning d-flex justify-content-between align-items-start mt-2"
            role="alert"
          >
            <span>{basketNoticeText(basketNotice, t, locale, number)}</span>
            <button
              type="button"
              className="btn-close ms-2"
              aria-label={t('dismiss')}
              onClick={() => setBasketNotice(null)}
            />
          </div>
        )}
        <div className="card mb-3">
          <div className="card-body">
            <h3 style={{ margin: '0 0 8px' }}>
              {t('basket_count_loans_dollar_amount', { count: number(basketCount), amount: currency(amountSum, { min: 0, max: 2 }) })}
            </h3>
            {pending && (
              <fieldset className="kl-checkout-review">
                <legend>{t('confirm_lending')}</legend>
                {pending.resolved && <div className="kl-checkout-loans" role="status">
                  {(['portfolio', 'manual', 'closed'] as const).map(kind => {
                    const ids = pending.resolved?.[kind]
                    if (!ids?.length) return null
                    return <div key={kind}>
                      <strong>{t(kind === 'portfolio' ? 'checkout_portfolio' : kind === 'manual' ? 'checkout_manual' : 'checkout_closed')}</strong>
                      {ids.map(id => <div key={id}>{getKivaLoans()?.getById(id)?.name ?? t('loan')} · {id}</div>)}
                    </div>
                  })}
                </div>}
                <p>{t('checkout_select_paid')}</p>
                {pending.account && pending.account === lenderId && pending.alreadySupported &&
                  checkStatus !== 'expired' && (
                  <div role="status">
                    {checkStatus === 'failed' && <p>{t('checkout_check_failed')}</p>}
                    <button type="button" className="kl-link-button" disabled={checkStatus === 'busy'}
                      onClick={() => void reconcileCheckout()}>
                      {t(checkStatus === 'busy' ? 'loading' : checkStatus === 'failed' ? 'try_again' : 'checkout_recheck')}
                    </button>
                  </div>
                )}
                {pending.ids.length > 1 && <label>
                  <input type="checkbox" checked={selected.length === pending.ids.length}
                    onChange={e => setChecked(e.target.checked ? pending.ids : [])} />
                  {t('select_all')}
                </label>}
                <div className="kl-checkout-loans">
                  {pending.ids.map(id => (
                    <label key={id}>
                      <input type="checkbox" checked={selected.includes(id)}
                        onChange={e => setChecked(e.target.checked ? [...selected, id] : selected.filter(i => i !== id))} />
                      <span>{basketEntries.find(entry => entry.id === id)?.loan?.name ?? t('loan')} · {id}</span>
                    </label>
                  ))}
                </div>
                <button type="button" className="btn btn-primary" disabled={!selected.length} onClick={removeSelected}>
                  {t('checkout_remove_selected')}
                </button>
                <button type="button" className="btn btn-outline-secondary" disabled={!!selected.length}
                  onClick={clearPendingCheckout}>{t('checkout_keep')}</button>
              </fieldset>
            )}
            <div className="kl-checkout">
              {handoff ? (
                // A real link: the browser opens it in a new tab on any kind of click, and
                // no popup blocker has a say. A middle click reaches onAuxClick, not onClick.
                <a
                  className="btn btn-success"
                  href={handoff.url}
                  target="_blank"
                  rel="noopener"
                  aria-describedby="kl-checkout-note"
                  onClick={noteCheckout}
                  onAuxClick={(e) => {
                    if (e.button === 1) noteCheckout()
                  }}
                >
                  {t('checkout_kiva')}
                </a>
              ) : (
                <button
                  type="button"
                  className="btn btn-success"
                  disabled
                  aria-describedby={nothingToSend ? 'kl-checkout-note' : undefined}
                >
                  {t('checkout_kiva')}
                </button>
              )}
              {handoff ? (
                <div id="kl-checkout-note" className="kl-checkout-notes">
                  <p>{t('checkout_opens_kiva', { amount: currency(KIVA_LEND_AMOUNT, { min: 0, max: 2 }) })}</p>
                  {handoff.needsSignIn ? (
                    <p>{t('checkout_sign_in_first', { limit: currency(KIVA_SIGNED_OUT_LIMIT, { min: 0, max: 2 }) })}</p>
                  ) : null}
                  {handoff.loans.length >= SLOW_AT_KIVA_FROM ? (
                    <p>{t('checkout_takes_a_while', { minutes: number(minutesAtKiva(handoff.loans.length)) })}</p>
                  ) : null}
                  {handoff.left > 0 ? (
                    <p>{t('checkout_first_part', { count: number(handoff.loans.length), left: number(handoff.left) })}</p>
                  ) : null}
                </div>
              ) : nothingToSend ? (
                <div id="kl-checkout-note" className="kl-checkout-notes">
                  <p>{t('checkout_nothing_to_send')}</p>
                </div>
              ) : null}
            </div>
            <BasketSpreadLine mix={mix} warnings={warnings} onSeeWhy={seeWhy} />
          </div>
        </div>

        {basketCount > 0 && (
          <BasketRepaymentChart entries={basketEntries} onSelectLoan={openLoan} />
        )}

        <div id="kl-basket-mix" tabIndex={-1}>
          <BasketMix
            mix={mix}
            warnings={warnings}
            exposure={exposure}
            limits={limits}
            filter={filterGroup ? mixFilter : null}
            onFilter={narrowList}
            warningsRef={warningsRef}
          />
        </div>
      </div>

      {/* Right column: loan detail */}
      <div
        ref={panelRef}
        className="col-md-6 overflow-auto"
        style={{ maxHeight: 'calc(100vh - 60px)' }}
      >
        {selectedId ? <Loan loanId={selectedId} /> : null}
      </div>
    </div>
  )
}
