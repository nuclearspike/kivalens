import { useEffect, useId, useState } from 'react'
import { Row, Col, Card } from '../ui'
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Text } from 'recharts'
import type { ComponentProps } from 'react'
import { useCriteriaStore, useUtilsStore } from '../stores'
import { useI18n } from '../i18n'
import { useLatestRef } from '../lib/useLatestRef'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import {
  LENDING_BREAKDOWNS,
  expectedShape,
  lendingBreakdown,
  rememberShape,
  shapeOf,
  type Breakdown,
  type BreakdownRow,
  type LendingBreakdown,
} from '../lib/lendingBreakdown'
import LenderIdPitch from './LenderIdPitch'

// "Your Lending" — charts of how the signed-in lender's past loans break down,
// from Kiva's SuperGraph data (the same source the portfolio balancers use).

// Every chart gives each bar the same height and its labels the same column, so
// the six read as one set whatever number of bars each one has.
const BAR_ROW_PX = 26
const CHART_MARGIN = { left: 8, right: 16, top: 4, bottom: 4 }
const LABEL_WIDTH = 130
const chartHeight = (rows: number) => rows * BAR_ROW_PX + CHART_MARGIN.top + CHART_MARGIN.bottom

/**
 * A bar's label: up to two lines in the label column, then cut short with "…", with
 * the whole name on hover. Long field-partner names would otherwise run into the
 * next bar's label.
 */
export function BreakdownLabel({ payload, ...props }: ComponentProps<typeof Text> & { payload?: { value?: unknown } }) {
  const name = String(payload?.value ?? '')
  return (
    <g>
      <title>{name}</title>
      <Text {...props} maxLines={2}>
        {name}
      </Text>
    </g>
  )
}

/** `label` is the chart's title, already in the lender's language. */
export function SliceChart({ sliceBy, label }: { sliceBy: LendingBreakdown; label: string }) {
  const { t, data, number, percent } = useI18n()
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
  // The chart is named by its card's title and described by its figures in words, which a
  // screen reader also reads in place (the drawn bars carry their numbers only in a tooltip).
  const headingId = useId()
  const figuresId = useId()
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
            <ResponsiveContainer width="100%" height={chartHeight(breakdown.rows.length)}>
              <BarChart data={breakdown.rows} layout="vertical" margin={CHART_MARGIN} aria-labelledby={headingId} aria-describedby={figuresId}>
                <XAxis type="number" hide />
                <YAxis type="category" dataKey="name" width={LABEL_WIDTH} tick={(props: ComponentProps<typeof BreakdownLabel>) => <BreakdownLabel {...props} fontSize={12} />} />
                <Tooltip
                  formatter={(value, _name, item) => {
                    const p = (item as unknown as { payload?: BreakdownRow }).payload
                    return [t('count_loans_percent_percent', { count: number(value), percent: percent(p?.percent ?? 0, 1) }), p?.name ?? '']
                  }}
                />
                <Bar dataKey="value" fill="var(--kl-green)" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
            </div>
            <ul className="visually-hidden" id={figuresId}>
              {breakdown.rows.map((row) => (
                <li key={row.id}>
                  {t('breakdown_figure', {
                    name: row.name,
                    figures: t('count_loans_percent_percent', { count: number(row.value), percent: percent(row.percent, 1) }),
                  })}
                </li>
              ))}
            </ul>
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
