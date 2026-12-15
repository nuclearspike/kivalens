import { useEffect, useId, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Row, Col, Card } from '../ui'
import { useCriteriaStore, useLoanStore, useUtilsStore } from '../stores'
import { getKivaLoans } from '../api/kiva'
import { useI18n } from '../i18n'
import { useLatestRef } from '../lib/useLatestRef'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { freshThen } from '../lib/freshCriteria'
import { pluralCategory } from '../lib/pluralCategory'
import { breakdownLookups, breakdownSearch } from '../lib/breakdownSearch'
import {
  BAR_ROW_PX,
  DIRECT_PARTNER_ID,
  LENDING_BREAKDOWNS,
  expectedShape,
  lendingBreakdown,
  rememberShape,
  shapeOf,
  type Breakdown,
  type BreakdownRow,
  type LendingBreakdown,
} from '../lib/lendingBreakdown'
import type { Criteria } from '../types'
import LenderIdPitch from './LenderIdPitch'
import BreakdownBars, { type BarRow } from './BreakdownBars'

// "Your Lending" — charts of how the signed-in lender's past loans break down,
// from Kiva's SuperGraph data (the same source the portfolio balancers use).

const chartHeight = (rows: number) => rows * BAR_ROW_PX

/** `label` is the chart's title, already in the lender's language. */
export function SliceChart({ sliceBy, label }: { sliceBy: LendingBreakdown; label: string }) {
  const { t, data, number, percent, locale } = useI18n()
  const navigate = useNavigate()
  const startFresh = useCriteriaStore((s) => s.startFresh)
  const fetchBalancerData = useCriteriaStore((s) => s.fetchBalancerData)
  const lenderId = useUtilsStore((s) => s.lenderId)
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null)
  // The room held while this chart's figures were on their way (expectedShape). It stays
  // held for this visit whatever arrives, so a chart smaller than expected, an empty one
  // or a failed one moves nothing below it; the next visit holds the shape it had.
  const [reserved, setReserved] = useState(() => expectedShape(sliceBy))
  const [failed, setFailed] = useState(false)

  // Tracks every value the effect below re-runs for, so `generation` bumps
  // for EVERY trigger that starts a new fetch — an exact proxy for "the
  // effect is about to re-run." Same pattern as BalancingRow in
  // CriteriaTabs.tsx (see that file for the fuller writeup of why).
  const effectDeps = [sliceBy, fetchBalancerData, lenderId, data, t] as const
  const [prevEffectDeps, setPrevEffectDeps] = useState<readonly unknown[]>(effectDeps)
  // Object.is, not !==, to mirror what React itself uses to decide whether a
  // dependency changed.
  const effectDepsChanged = effectDeps.length !== prevEffectDeps.length || effectDeps.some((d, i) => !Object.is(d, prevEffectDeps[i]))

  // Resets to the loading state (breakdown === null is the loading sentinel;
  // see the render below) the moment a refetch-worthy trigger is seen,
  // rather than one render behind it via the effect — the "adjust during
  // render" pattern (https://react.dev/learn/you-might-not-need-an-effect).
  const [generation, setGeneration] = useState(0)
  if (effectDepsChanged) {
    setPrevEffectDeps(effectDeps)
    setGeneration((g) => g + 1)
    setBreakdown(null)
    // Within a visit the room only grows: a language or lender change reloads the chart
    // without letting the cards below move up and back down.
    setReserved((held) => {
      const next = expectedShape(sliceBy)
      return { rows: Math.max(held.rows, next.rows), cut: held.cut || next.cut }
    })
    setFailed(false)
  }

  // The one generation a settling fetch is allowed to write results for —
  // see useLatestRef for why a layout effect, not this effect's own
  // (passive, deferred) cleanup, has to be what keeps this current.
  const activeGenerationRef = useLatestRef(generation)

  useEffect(() => {
    // Per-instance, alongside generation: closes the one gap generation
    // structurally can't on its own — React StrictMode's dev-only
    // setup→cleanup→setup replay runs both instances synchronously with no
    // render in between to bump anything, so they'd share a generation
    // regardless.
    let cancelled = false
    const myGeneration = generation
    // Plain !==/===, not Object.is, is correct here specifically: generation
    // is a counter that only ever starts at 0 and adds 1, so it can never be
    // NaN or -0 — the cases Object.is and !== actually disagree on. Object.is
    // above is for effectDepsChanged, which compares the raw dependency
    // VALUES (lenderId, data, etc.), where those cases are reachable.
    fetchBalancerData(sliceBy, { enabled: true, allactive: 'all' })
      .then(
        (r) => {
          if (cancelled || activeGenerationRef.current !== myGeneration) return
          // A read that fails is reported where it is read (KivaLoans.loadBalancerData).
          // One that arrives but cannot be shown is reported here.
          try {
            const shown = lendingBreakdown(sliceBy, r.slices, { data, direct: t('direct_loans_no_partner') })
            setBreakdown(shown)
            // What it drew is room it now holds: a reload this visit never gives it back.
            setReserved((held) => {
              const drawn = shapeOf(shown)
              return { rows: Math.max(held.rows, drawn.rows), cut: held.cut || drawn.cut }
            })
            rememberShape(sliceBy, shapeOf(shown))
          } catch (e) {
            reportProblem(`Showing a Your Lending chart failed: ${reasonOf(e)}`)
            setFailed(true)
          }
        },
        () => {
          if (!cancelled && activeGenerationRef.current === myGeneration) setFailed(true)
        },
      )
    return () => {
      cancelled = true
    }
    // Same array as effectDeps above, spread rather than re-listed — one
    // source, so the two can't drift out of sync. generation itself always
    // changes in lockstep with these and is deliberately excluded, like fn in
    // useDebouncedEffect (CriteriaTabs.tsx).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...effectDeps])

  // Each bar offers today's fundraising loans of its kind on Search (Paul, 2026-12-15).
  // The lookups and the counts read the loan engine behind getKivaLoans(), which
  // `loans` and `lenderLoansLoading` stand for; a count is read when its menu opens.
  const loans = useLoanStore((s) => s.loans)
  const lenderLoansLoading = useLoanStore((s) => s.lenderLoansLoading)
  const { bars, searches } = useMemo(() => {
    const searches = new Map<string, Criteria>()
    if (!breakdown) return { bars: [] as BarRow[], searches }
    const kl = getKivaLoans()
    const lookups = breakdownLookups(kl.loansFromKiva ?? [], kl.partnersFromKiva ?? [])
    // Literal keys, so the catalog check can see each one is translated.
    const actionLabel = (row: BreakdownRow): string => {
      switch (sliceBy) {
        case 'sector':
          return t('search_sector_loans', { name: row.name })
        case 'activity':
          return t('search_activity_loans', { name: row.name })
        case 'country':
          return t('search_country_loans', { name: row.name })
        case 'region':
          return t('search_region_loans', { name: row.name })
        case 'gender':
          return row.id === 'female' ? t('search_loans_to_women') : t('search_loans_to_men')
        case 'partner':
          return row.id === DIRECT_PARTNER_ID ? t('search_direct_loans') : t('search_partner_loans', { name: row.name })
      }
    }
    const bars = breakdown.rows.map((row): BarRow => {
      const figures = t(pluralCategory(locale, row.value) === 'one' ? 'count_loans_percent_percent_one' : 'count_loans_percent_percent', {
        count: number(row.value),
        percent: percent(row.percent, 1),
      })
      const label = t('breakdown_figure', { name: row.name, figures })
      const search = breakdownSearch(sliceBy, row.id, row.slice, lookups)
      if (search) searches.set(row.id, search)
      return {
        key: row.id,
        name: row.name,
        count: row.value,
        label,
        detail: label,
        action: search ? { label: actionLabel(row), count: () => (kl.isReady() ? kl.matching(freshThen(search)).length : null) } : undefined,
      }
    })
    return { bars, searches }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [breakdown, sliceBy, loans, lenderLoansLoading, t, locale, number, percent])
  const searchBar = (key: string) => {
    const search = searches.get(key)
    if (!search) return
    startFresh(search)
    navigate('/search')
  }

  // The gender rule does not depend on the figures, so it is on the card from the start.
  const genderRule = sliceBy === 'gender' ? <p className="kl-breakdown-note">{t('gender_breakdown_rule', { unspecified: data('Unspecified') })}</p> : null
  // Each chart draws as soon as its own figures arrive. Until then it holds the room
  // it will take (reserved), so the cards below do not move when it fills in.
  const pending = !breakdown && !failed
  // The blank line held for a "Showing the top 12 of N." note that did not come.
  const heldNote = (shown: boolean) =>
    reserved.cut && !shown ? (
      <p className="kl-breakdown-note" aria-hidden="true">
        {'\u00a0'}
      </p>
    ) : null
  const status = (text: string, className: string) => (
    <div className="kl-breakdown">
      <div className={`${className} text-muted`} style={{ minHeight: chartHeight(reserved.rows) }}>
        {text}
      </div>
      {heldNote(false)}
      {genderRule}
    </div>
  )
  const headingId = useId()
  return (
    <Card>
      <Card.Header id={headingId}>{label}</Card.Header>
      <Card.Body>
        {failed ? (
          status(t('couldnt_load_breakdown'), 'kl-breakdown-status')
        ) : pending ? (
          <div className="kl-breakdown">
            <div className="kl-breakdown-pending text-muted" style={{ height: chartHeight(reserved.rows) }}>
              {t('loading_ellipsis')}
            </div>
            {heldNote(false)}
            {genderRule}
          </div>
        ) : !breakdown || breakdown.rows.length === 0 ? (
          status(t('no_data'), 'kl-breakdown-status')
        ) : (
          <div className="kl-breakdown">
            <div className="kl-breakdown-chart" style={{ minHeight: chartHeight(reserved.rows) }}>
              <BreakdownBars rows={bars} labelledBy={headingId} onChoose={searchBar} />
            </div>
            {breakdown.sliceCount > breakdown.rows.length ? (
              <p className="kl-breakdown-note">{t('showing_top_of', { shown: number(breakdown.rows.length), count: number(breakdown.sliceCount) })}</p>
            ) : null}
            {heldNote(breakdown.sliceCount > breakdown.rows.length)}
            {genderRule}
          </div>
        )}
      </Card.Body>
    </Card>
  )
}

export default function YourLending() {
  const { t } = useI18n()
  const lenderId = useUtilsStore((s) => s.lenderId)
  // Without an ID the charts cannot load, so the space says what they would show.
  if (!lenderId) {
    return <LenderIdPitch title={t('pitch_your_lending_title')}>{t('pitch_your_lending_body')}</LenderIdPitch>
  }
  // Literal keys, so the catalog check can see each title is translated.
  const titles: Record<LendingBreakdown, string> = {
    sector: t('by_sector'),
    country: t('by_country'),
    activity: t('by_activity'),
    region: t('by_region'),
    gender: t('by_gender'),
    partner: t('by_field_partner'),
  }
  return (
    <div className="mb-4">
      <h2>{t('lending')}</h2>
      <p className="text-muted">{t('how_past_kiva_loans_break')}</p>
      <Row className="kl-lending-grid">
        {LENDING_BREAKDOWNS.map((sliceBy) => (
          <Col md={6} lg={4} key={sliceBy}>
            <SliceChart sliceBy={sliceBy} label={titles[sliceBy]} />
          </Col>
        ))}
      </Row>
    </div>
  )
}
