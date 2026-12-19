import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Container, Row, Col, Card, Form, Alert } from '../ui'
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceDot,
} from 'recharts'
import { req } from '../api/kivajs/req'
import { LenderTeams } from '../api/kivajs/LenderTeams'
import { useUtilsStore } from '../stores'
import LenderIdPitch from './LenderIdPitch'
import { useI18n } from '../i18n'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { useMountedRef } from '../lib/useMountedRef'
import { listNames } from '../lib/listNames'
import { teamGraphSeries, UnreadableTeamGraph, type TeamGraphAnswer, type TeamGraphSeries } from '../lib/teamGraphSeries'
import { teamGraphDay, teamGraphMonth } from '../lib/teamGraphDates'
import { READING, chartRows, dottedReadings, labelsOf, readingRowNear, readingRows, type ChartRow } from '../lib/teamGraphChart'

interface Team {
  id: number
  name: string
}

type GraphType = 'team_new_users' | 'team_loan_count'
type TeamSeriesMap = Record<number, TeamGraphSeries>
const KIND = { team_new_users: 'members', team_loan_count: 'loans' } as const

const checkboxId = (teamId: number) => `team-graph-check-${teamId}`
const SERIES_COLORS = [
  '#2c8c5e',
  '#4e79a7',
  '#e15759',
  '#f28e2b',
  '#76b7b2',
  '#59a14f',
  '#edc949',
  '#af7aa1',
]

/**
 * The tooltip lists only the teams with a reading on the date it describes: a held step is not a reading. On
 * a row with no reading (a reading known to be missing), it describes the nearest row that has one. It stays
 * a live region, so what it says is read out as the pointer or keyboard moves.
 */
export function ReadingsTooltip({ active, label, rows, names, locale, number }: {
  active?: boolean
  label?: unknown
  /** The chart's rows with a reading (readingRows), in date order. */
  rows: ChartRow[]
  /** Each shown team's series key and label, in legend order. */
  names: Array<[string, string]>
  locale: string
  number: (value: unknown) => string
}) {
  const row = active ? readingRowNear(rows, Number(label)) : undefined
  const readings = row ? names.filter(([key]) => row[key + READING]) : []
  return (
    <div role="status" aria-live="assertive">
      {row && readings.length ? (
        <div className="recharts-default-tooltip" style={{ margin: 0, padding: 10, whiteSpace: 'nowrap' }}>
          <p className="recharts-tooltip-label" style={{ margin: 0 }}>{teamGraphDay(row.x as number, locale)}</p>
          <ul className="recharts-tooltip-item-list" style={{ padding: 0, margin: 0 }}>
            {readings.map(([key, name]) => (
              <li key={key} className="recharts-tooltip-item" style={{ display: 'block', paddingTop: 4 }}>
                {name}: {number(row[key])}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Teams comparison page.
 * Lets lenders compare Kiva lending teams via membership and loan count charts.
 */
export default function Teams() {
  const { t, locale, number } = useI18n()
  const lenderId = useUtilsStore((s) => s.lenderId)
  // When the user sets their Lender ID via the in-page modal link below, reload
  // once it lands so this tab (and the nav) re-initialize with portfolio data.
  const reloadAfterLenderSet = useRef(false)
  useEffect(() => {
    if (reloadAfterLenderSet.current && lenderId) location.reload()
  }, [lenderId])
  const lenderDataVersion = useUtilsStore((s) => s.lenderDataVersion)
  const showRaw = useUtilsStore((s) => s.teamGraphsRaw)
  const setShowRaw = useUtilsStore((s) => s.setTeamGraphsRaw)
  const [teams, setTeams] = useState<Team[]>([])
  const [error, setError] = useState('')
  const [loadingTeams, setLoadingTeams] = useState(false)
  const [graphType, setGraphType] = useState<GraphType>('team_new_users')
  const [checkedTeamIds, setCheckedTeamIds] = useState<Set<number>>(new Set())
  // Each team's failure is its own, per graph: shown only on that graph while the team is checked, and
  // cleared only by that team's next answer for that graph, or by asking again.
  const [teamFailures, setTeamFailures] = useState<Record<GraphType, Record<number, string>>>({ team_new_users: {}, team_loan_count: {} })
  const [teamData, setTeamData] = useState<Record<GraphType, TeamSeriesMap>>({
    team_new_users: {},
    team_loan_count: {},
  })
  // Graph requests belong to the lender whose teams were being shown when they were made: `lenderLoad`
  // counts lender loads, and an answer from an earlier one changes nothing on the page.
  const lenderLoad = useRef(0)
  const [shownLoad, setShownLoad] = useState(0)
  // Requests on their way, by `${lenderLoad}:${graph}:${team}`: the ref stops a second request for the same
  // graph, and the state is what the page counts as waiting.
  const inFlight = useRef(new Set<string>())
  const [pending, setPending] = useState<Set<string>>(new Set())

  useEffect(() => {
    lenderLoad.current++
    setShownLoad(lenderLoad.current)
    setTeams([])
    setCheckedTeamIds(new Set())
    setTeamData({
      team_new_users: {},
      team_loan_count: {},
    })
    setTeamFailures({ team_new_users: {}, team_loan_count: {} })
    setError('')
    if (!lenderId) return

    setLoadingTeams(true)
    // Teams that come back after the lender has changed (or the page has gone) are dropped, so a
    // slow answer for the last lender never replaces this one's. A failure is still reported.
    // The failure handler is then's second argument, so an error in showing the teams is never
    // reported as Kiva's.
    let current = true
    new LenderTeams(lenderId)
      .start()
      .then(
        (loadedTeams) => {
          if (current) setTeams(loadedTeams as Team[])
        },
        (err) => {
          if (current) setError(err instanceof Error ? err.message : t('failed_load_teams'))
          reportProblem(`Reading the lender's teams from Kiva failed: ${reasonOf(err)}`)
        },
      )
      .finally(() => {
        if (current) setLoadingTeams(false)
      })
    return () => { current = false }
  }, [lenderDataVersion, lenderId, t])

  // A graph keeps loading across this effect's re-runs, so only the page going, or another lender's teams
  // taking its place, drops its answer.
  const mounted = useMountedRef()
  useEffect(() => {
    const load = lenderLoad.current
    const keyOf = (teamId: number) => `${load}:${graphType}:${teamId}`
    const missingIds = Array.from(checkedTeamIds).filter(
      (teamId) =>
        !teamData[graphType][teamId] &&
        teamFailures[graphType][teamId] === undefined &&
        !inFlight.current.has(keyOf(teamId)),
    )
    if (!missingIds.length) return
    missingIds.forEach((teamId) => inFlight.current.add(keyOf(teamId)))
    setPending((prev) => new Set([...prev, ...missingIds.map(keyOf)]))
    const stillHere = () => mounted.current && lenderLoad.current === load

    missingIds.forEach((teamId) => {
      const key = keyOf(teamId)
      // An answer that cannot be read is a failed read; the failure handler is then's second
      // argument, so an error in showing a graph is never reported as Kiva's.
      const params = { graphName: graphType, id: teamId }
      const request = req.kiva.ajax.get('getGraphData', params)
      request
        .then((answer) => teamGraphSeries(answer as TeamGraphAnswer, KIND[graphType]))
        .then(
          (series) => {
            if (series.unreadable) reportProblem('A team graph from Kiva had points whose date or total could not be read; they are left off the graph')
            if (series.cannotRecount) reportProblem('A team graph from Kiva came out of date order with a total that falls, or a date or total that cannot be read; it is drawn as Kiva sent it')
            if (!stillHere()) return
            setTeamFailures((prev) => {
              const { [teamId]: _cleared, ...rest } = prev[graphType]
              return { ...prev, [graphType]: rest }
            })
            setTeamData((prev) => ({
              ...prev,
              [graphType]: {
                ...prev[graphType],
                [teamId]: series,
              },
            }))
          },
          (err) => {
            // An answer that arrived but could not be used stays in the request cache; it is forgotten, so
            // asking again reaches Kiva. Only this answer: a newer one for the same request stays.
            if (err instanceof UnreadableTeamGraph) req.kiva.ajax.forget('getGraphData', params, request)
            // Scope graph-fetch failures to the chart pane; never unmount the page.
            const shown = err instanceof Error && err.message && !(err instanceof UnreadableTeamGraph) ? err.message : t('failed_load_team_graph_data')
            if (stillHere()) setTeamFailures((prev) => ({ ...prev, [graphType]: { ...prev[graphType], [teamId]: shown } }))
            reportProblem(`Reading a team graph from Kiva failed: ${reasonOf(err)}`)
          },
        )
        .finally(() => {
          inFlight.current.delete(key)
          if (mounted.current) {
            setPending((prev) => {
              const next = new Set(prev)
              next.delete(key)
              return next
            })
          }
        })
    })
  }, [checkedTeamIds, graphType, teamData, teamFailures, t, mounted])

  // Checking a team whose graph failed asks Kiva again.
  const toggleTeam = useCallback((teamId: number) => {
    setCheckedTeamIds((prev) => {
      const next = new Set(prev)
      if (next.has(teamId)) {
        next.delete(teamId)
      } else {
        next.add(teamId)
      }
      return next
    })
    setTeamFailures((prev) => {
      if (prev.team_new_users[teamId] === undefined && prev.team_loan_count[teamId] === undefined) return prev
      const { [teamId]: _membership, ...membership } = prev.team_new_users
      const { [teamId]: _loans, ...loans } = prev.team_loan_count
      return { team_new_users: membership, team_loan_count: loans }
    })
  }, [])

  // The Try again link goes with its alert, so focus moves to the first failed team's checkbox, which
  // stays; the Teams heading says what is being waited on.
  const retryFailedGraphs = useCallback((firstFailed: number | undefined) => {
    if (firstFailed !== undefined) document.getElementById(checkboxId(firstFailed))?.focus()
    setTeamFailures((prev) => ({ ...prev, [graphType]: {} }))
  }, [graphType])

  // A team's name, made unique among the lender's teams, everywhere it is shown.
  const labels = useMemo(() => labelsOf(teams), [teams])
  const labelOf = useCallback((team: Team) => labels.get(team.id) ?? team.name, [labels])

  // The checked teams with a graph to draw, each in the colour of its place in the team list, so turning
  // one team off never recolours another.
  const shown = useMemo(
    () =>
      teams
        .map((team, index) => ({ team, color: SERIES_COLORS[index % SERIES_COLORS.length], series: teamData[graphType][team.id] }))
        .filter(({ team, series }) => checkedTeamIds.has(team.id) && series && series.points.length > 0)
        .map(({ team, color, series }) => {
          const line = showRaw ? series!.raw : series!.points
          return { team, label: labelOf(team), color, series: series as TeamGraphSeries, line }
        }),
    [teams, teamData, graphType, checkedTeamIds, showRaw, labelOf],
  )

  // One row per date any shown team has a reading, or a reading known to be missing, on; each team is one
  // series over them (chartRows), keyed by team id, never by name: two teams can share a name, and a name
  // can be "x".
  const chartData = useMemo(
    () => chartRows(shown.map(({ team, line, series }) => ({ teamId: team.id, line, gaps: series.gaps }))),
    [shown],
  )
  const seriesNames = useMemo(() => shown.map(({ team, label }) => [`team-${team.id}`, label] as [string, string]), [shown])
  const rowsWithReadings = useMemo(() => readingRows(chartData, seriesNames.map(([key]) => key)), [chartData, seriesNames])
  // A chart of one reading: Recharts draws a line of one point as its own dot, so that dot is styled and no
  // reference dot is drawn over it.
  const oneRow = chartData.length === 1

  // What the captions say is about the lines on the chart, and nothing else.
  const recounted = shown.filter(({ series }) => series.drawn === 'recounted')
  const readings = {
    recounted: recounted.reduce((sum, { series }) => sum + series.recounted, 0),
    total: recounted.reduce((sum, { series }) => sum + series.readings, 0),
  }
  const anyAsSent = shown.some(({ series }) => series.drawn === 'as-sent' && !series.cannotRecount)
  const teamsDrawnAsSent = shown.filter(({ series }) => series.cannotRecount).map(({ label }) => label)
  // On a chart that mixes added-up lines with lines drawn as sent, the recount caption names its teams.
  const recountedTeams = recounted.length < shown.length ? listNames(locale, recounted.map(({ label }) => label)) : null
  // Kiva's readings each shown team's line leaves out: unreadable ones, and, on a line of Kiva's totals as
  // sent, the earlier totals at a moment another reading also has (the line shows the last).
  const notDrawn = shown
    .map(({ team, label, series }) => ({
      team,
      label,
      count: series.unreadable + (showRaw || series.drawn === 'as-sent' ? series.sharedMoment : 0),
    }))
    .filter(({ count }) => count > 0)

  // Checked teams whose graph Kiva answered with no points: named, so their missing line is not taken for
  // a graph still loading.
  const teamsWithoutFigures = useMemo(
    () =>
      Array.from(checkedTeamIds)
        .filter((teamId) => teamData[graphType][teamId]?.points.length === 0)
        .map((teamId) => teams.find((t) => t.id === teamId))
        .filter((team): team is Team => !!team)
        .map(labelOf),
    [checkedTeamIds, graphType, teamData, teams, labelOf],
  )
  const graphStillLoading = Array.from(checkedTeamIds).some(
    (teamId) => !teamData[graphType][teamId] && teamFailures[graphType][teamId] === undefined,
  )
  // Requests waited on for the checked teams on this graph only.
  const waiting = Array.from(checkedTeamIds).filter((teamId) => pending.has(`${shownLoad}:${graphType}:${teamId}`)).length
  // Failures of the checked teams on this graph; a team unchecked takes its failure off the page.
  const shownFailures = teams
    .filter((team) => checkedTeamIds.has(team.id) && teamFailures[graphType][team.id] !== undefined)
    .map((team) => ({ teamId: team.id, name: labelOf(team), message: teamFailures[graphType][team.id] }))
  if (!lenderId) {
    return (
      <Container className="py-3">
        <LenderIdPitch
          title={t('pitch_teams_title')}
          onBeforeOpen={() => {
            reloadAfterLenderSet.current = true
          }}
        >
          {t('pitch_teams_body')}
        </LenderIdPitch>
      </Container>
    )
  }

  if (error) {
    return (
      <Container className="py-3">
        <Alert variant="danger">{error}</Alert>
      </Container>
    )
  }

  return (
    <Container className="py-3">
      <h1>{t('compare_teams')}</h1>
      <p>{t('select_teams_compare_graphs_appear')}</p>
      <Row>
        <Col sm={4}>
          <Card className="mb-3">
            <Card.Header>{t('compare')}</Card.Header>
            <Card.Body>
              <Form.Check
                type="radio"
                name="graph_type"
                label={t('membership')}
                value="team_new_users"
                checked={graphType === 'team_new_users'}
                onChange={() => setGraphType('team_new_users')}
              />
              <Form.Check
                type="radio"
                name="graph_type"
                label={t('loan_count')}
                value="team_loan_count"
                checked={graphType === 'team_loan_count'}
                onChange={() => setGraphType('team_loan_count')}
              />
            </Card.Body>
          </Card>

          <Card>
            <Card.Header>
               {t('teams_2')}
              <span aria-live="polite">
                {waiting > 0 ? ` — ${t('waiting_count_results_ellipsis', { count: waiting })}` : ''}
                {!waiting && loadingTeams ? ` — ${t('loading_teams_ellipsis')}` : ''}
              </span>
            </Card.Header>
            <Card.Body>
              {teams.length === 0 && !loadingTeams && (
                <p className="text-muted">{t('no_teams_loaded_yet')}</p>
              )}
              <ul className="list-unstyled">
                {teams.map((team) => (
                  <li key={team.id}>
                    <Form.Check
                      type="checkbox"
                      id={checkboxId(team.id)}
                      label={labelOf(team)}
                      checked={checkedTeamIds.has(team.id)}
                      onChange={() => toggleTeam(team.id)}
                    />
                  </li>
                ))}
              </ul>
            </Card.Body>
          </Card>
        </Col>

        <Col sm={8} className="d-flex flex-column gap-2">
          {chartData.length > 0 ? (
            <div style={{ height: 600 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 10, right: 20, left: 10, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis
                    dataKey="x"
                     tickFormatter={(value) => teamGraphMonth(value, locale)}
                    minTickGap={24}
                    type="number"
                    domain={['dataMin', 'dataMax']}
                  />
                  <YAxis />
                  <Tooltip content={<ReadingsTooltip rows={rowsWithReadings} names={seriesNames} locale={locale} number={number} />} />
                  <Legend />
                  {shown.map(({ team, label, color }) => (
                    <Line
                      key={team.id}
                      type="stepAfter"
                      dataKey={`team-${team.id}`}
                      name={label}
                      stroke={color}
                      strokeWidth={2}
                      // Drawn at once: an animation between lines draws totals that are on neither.
                      isAnimationActive={false}
                      dot={oneRow ? { r: 2.5, fill: color, stroke: 'none' } : false}
                      activeDot={false}
                      // Breaks stay breaks: a team's empty rows are what it does not know.
                      connectNulls={false}
                    />
                  ))}
                  {/* Dots on Kiva's readings only: every reading of a sparse line, and any reading alone in its stretch. */}
                  {!oneRow && shown.flatMap(({ team, color, line, series }) =>
                    dottedReadings({ teamId: team.id, line, gaps: series.gaps }).map(([x, y]) => (
                      <ReferenceDot key={`${team.id}-${x}`} x={x} y={y} r={2.5} fill={color} stroke="none" className="kl-reading-dot" />
                    )),
                  )}
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : checkedTeamIds.size > 0 && graphStillLoading ? (
            <p className="text-muted mb-0">{t('loading_chart_data_selected_teams')}</p>
          ) : checkedTeamIds.size === 0 ? (
            <p className="text-muted mb-0">{t('select_teams_left_see_comparison')}</p>
          ) : null}
          {teamsDrawnAsSent.length > 0 ? (
            <p className="text-muted mb-0">{t('team_graph_cannot_recount', { teams: listNames(locale, teamsDrawnAsSent) })}</p>
          ) : null}
          {notDrawn.map(({ team, label, count }) => (
            <p key={team.id} className="text-muted mb-0">
              {t('team_graph_left_off', { count: number(count), team: label })}
            </p>
          ))}
          {teamsWithoutFigures.length > 0 ? (
            <p className="text-muted mb-0">{t('team_graph_no_figures', { teams: listNames(locale, teamsWithoutFigures) })}</p>
          ) : null}
          {recounted.length > 0 || anyAsSent ? (
            <div className="d-flex flex-wrap align-items-center gap-2 small">
              <span className="text-muted">
                {recounted.length === 0
                  ? t('team_graph_totals_as_sent')
                  : t(
                      showRaw
                        ? recountedTeams ? 'team_graph_showing_raw_for' : 'team_graph_showing_raw'
                        : recountedTeams ? 'team_graph_recounted_for' : 'team_graph_recounted',
                      { count: number(readings.recounted), total: number(readings.total), teams: recountedTeams ?? '' },
                    )}
              </span>
              <Form.Check
                type="switch"
                className="mb-0"
                label={t('team_graph_show_raw')}
                checked={showRaw}
                disabled={recounted.length === 0}
                onChange={(e) => setShowRaw(e.currentTarget.checked)}
              />
            </div>
          ) : null}
          {graphType === 'team_new_users' && !showRaw && recounted.length > 0 && recounted.length === shown.length ? (
            <p className="text-muted small mb-0">{t('team_graph_membership_note')}</p>
          ) : null}
          {/* Last in the column: a failure arriving after other teams' lines are drawn moves nothing. */}
          {shownFailures.length > 0 ? (
            <Alert variant="danger" className="mb-0">
              {shownFailures.map((failure) => (
                <div key={failure.teamId}>
                  {failure.name ? `${failure.name}: ` : null}
                  <span>{failure.message}</span>
                </div>
              ))}
              <div className="kl-alert-action">
                <button type="button" className="kl-link-button" onClick={() => retryFailedGraphs(shownFailures[0]?.teamId)}>
                  {t('try_again')}
                </button>
              </div>
            </Alert>
          ) : null}
        </Col>
      </Row>
    </Container>
  )
}
