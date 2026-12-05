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
} from 'recharts'
import { req } from '../api/kivajs/req'
import { LenderTeams } from '../api/kivajs/LenderTeams'
import { useUtilsStore } from '../stores'
import LenderIdPitch from './LenderIdPitch'
import { useI18n, type Locale } from '../i18n'
import { reasonOf, reportProblem } from '../lib/reportProblem'
import { useMountedRef } from '../lib/useMountedRef'
import { listNames } from '../lib/listNames'
import { teamGraphSeries, UnreadableTeamGraph, type TeamGraphAnswer, type TeamGraphSeries } from '../lib/teamGraphSeries'

interface Team {
  id: number
  name: string
}

type GraphType = 'team_new_users' | 'team_loan_count'
type TeamSeriesMap = Record<number, TeamGraphSeries>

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

// "Aug 2008", not "Aug 08", which reads as the eighth of August.
function formatXAxisLabel(value: number, locale: Locale) {
  return new Date(value).toLocaleDateString(locale, { month: 'short', year: 'numeric' })
}

function formatTooltipLabel(value: number, locale: Locale) {
  return new Date(value).toLocaleDateString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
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
  const [querying, setQuerying] = useState(0)
  // Each graph type has its own failure, shown only on that graph and cleared only by that graph's
  // next answer, so a late answer for the other graph never shows, hides or clears it.
  const [graphErrors, setGraphErrors] = useState<Record<GraphType, string | null>>({ team_new_users: null, team_loan_count: null })
  const inFlight = useRef(new Set<string>())
  const [teamData, setTeamData] = useState<Record<GraphType, TeamSeriesMap>>({
    team_new_users: {},
    team_loan_count: {},
  })

  useEffect(() => {
    if (!lenderId) {
      setTeams([])
      setCheckedTeamIds(new Set())
      setError('')
      return
    }

    setError('')
    setLoadingTeams(true)
    setCheckedTeamIds(new Set())
    setTeamData({
      team_new_users: {},
      team_loan_count: {},
    })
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

  // A graph keeps loading across this effect's re-runs, so only the page going drops its answer.
  const mounted = useMountedRef()
  useEffect(() => {
    // Track in-flight requests across effect re-runs (the effect re-fires on
    // every teamData update) so a team is fetched and counted exactly once.
    const missingIds = Array.from(checkedTeamIds).filter(
      (teamId) =>
        !teamData[graphType][teamId] && !inFlight.current.has(`${graphType}:${teamId}`),
    )
    if (!missingIds.length) return

    setQuerying((count) => count + missingIds.length)

    missingIds.forEach((teamId) => {
      const flightKey = `${graphType}:${teamId}`
      inFlight.current.add(flightKey)
      // An answer that cannot be read is a failed read; the failure handler is then's second
      // argument, so an error in showing a graph is never reported as Kiva's.
      req.kiva.ajax
        .get('getGraphData', { graphName: graphType, id: teamId })
        .then((answer) => teamGraphSeries(answer as TeamGraphAnswer))
        .then(
          (series) => {
            if (series.unreadable) reportProblem('A team graph from Kiva had points whose date or total could not be read; they are left off the graph')
            if (!mounted.current) return
            setGraphErrors((errors) => ({ ...errors, [graphType]: null }))
            setTeamData((prev) => ({
              ...prev,
              [graphType]: {
                ...prev[graphType],
                [teamId]: series,
              },
            }))
          },
          (err) => {
            // Scope graph-fetch failures to the chart pane; never unmount the page.
            const shown = err instanceof Error && !(err instanceof UnreadableTeamGraph) ? err.message : t('failed_load_team_graph_data')
            if (mounted.current) setGraphErrors((errors) => ({ ...errors, [graphType]: shown }))
            reportProblem(`Reading a team graph from Kiva failed: ${reasonOf(err)}`)
          },
        )
        .finally(() => {
          inFlight.current.delete(flightKey)
          if (mounted.current) setQuerying((count) => Math.max(0, count - 1))
        })
    })
  }, [checkedTeamIds, graphType, teamData, t, mounted])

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
  }, [])

  const chartData = useMemo(() => {
    const ids = Array.from(checkedTeamIds)
    if (!ids.length) return []
    const line = (teamId: number) => {
      const series = teamData[graphType][teamId]
      return (showRaw ? series?.raw : series?.points) ?? []
    }

    const xValues = Array.from(new Set(ids.flatMap((teamId) => line(teamId).map(([x]) => x)))).sort((a, b) => a - b)

    const totals = new Map(ids.map((teamId) => [teamId, new Map(line(teamId))]))
    return xValues.map((x) => {
      const row: Record<string, number | string> = {
        x,
        label: formatXAxisLabel(x, locale),
      }
      ids.forEach((teamId) => {
        const total = totals.get(teamId)?.get(x)
        const team = teams.find((t) => t.id === teamId)
        if (team && total !== undefined) {
          row[team.name] = total
        }
      })
      return row
    })
  }, [checkedTeamIds, graphType, teamData, teams, locale, showRaw])

  // How many of the drawn teams' readings Kiva totalled out of date order, of how many it sent.
  const readings = useMemo(() => {
    let recounted = 0
    let total = 0
    checkedTeamIds.forEach((teamId) => {
      const series = teamData[graphType][teamId]
      if (!series) return
      recounted += series.recounted
      total += series.raw.length
    })
    return { recounted, total }
  }, [checkedTeamIds, graphType, teamData])

  // Checked teams whose graph Kiva answered with no points: named, so their missing line is not taken for
  // a graph still loading.
  const teamsWithoutFigures = useMemo(
    () =>
      Array.from(checkedTeamIds)
        .filter((teamId) => teamData[graphType][teamId]?.points.length === 0)
        .map((teamId) => teams.find((t) => t.id === teamId)?.name)
        .filter((name): name is string => !!name),
    [checkedTeamIds, graphType, teamData, teams],
  )
  const graphStillLoading = Array.from(checkedTeamIds).some((teamId) => !teamData[graphType][teamId])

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
              {querying > 0 ? ` — ${t('waiting_count_results_ellipsis', { count: querying })}` : ''}
              {!querying && loadingTeams ? ` — ${t('loading_teams_ellipsis')}` : ''}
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
                      label={team.name}
                      checked={checkedTeamIds.has(team.id)}
                      onChange={() => toggleTeam(team.id)}
                    />
                  </li>
                ))}
              </ul>
            </Card.Body>
          </Card>
        </Col>

        <Col sm={8}>
          {graphErrors[graphType] ? <Alert variant="danger">{graphErrors[graphType]}</Alert> : null}
          {checkedTeamIds.size > 0 && chartData.length > 0 ? (
            <div style={{ height: 600 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 10, right: 20, left: 10, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis
                    dataKey="x"
                     tickFormatter={(value) => formatXAxisLabel(value, locale)}
                    minTickGap={24}
                    type="number"
                    domain={['dataMin', 'dataMax']}
                  />
                  <YAxis />
                  <Tooltip
                     labelFormatter={(value) => formatTooltipLabel(Number(value), locale)}
                    formatter={(value) => number(value ?? 0)}
                  />
                  <Legend />
                  {Array.from(checkedTeamIds).map((teamId, index) => {
                    const team = teams.find((t) => t.id === teamId)
                    if (!team) return null
                    return (
                      <Line
                        key={teamId}
                        type="monotone"
                        dataKey={team.name}
                        stroke={SERIES_COLORS[index % SERIES_COLORS.length]}
                        strokeWidth={2}
                        dot={false}
                        connectNulls
                      />
                    )
                  })}
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : checkedTeamIds.size > 0 && graphStillLoading && !graphErrors[graphType] ? (
            <p className="text-muted">{t('loading_chart_data_selected_teams')}</p>
          ) : checkedTeamIds.size === 0 ? (
            <p className="text-muted">{t('select_teams_left_see_comparison')}</p>
          ) : null}
          {teamsWithoutFigures.length > 0 ? (
            <p className="text-muted">{t('team_graph_no_figures', { teams: listNames(locale, teamsWithoutFigures) })}</p>
          ) : null}
          {chartData.length > 0 ? (
            <div className="d-flex flex-wrap align-items-center gap-2 small">
              <span className="text-muted">
                {readings.recounted === 0
                  ? t('team_graph_totals_in_order')
                  : showRaw
                    ? t('team_graph_showing_raw', { count: number(readings.recounted), total: number(readings.total) })
                    : t('team_graph_recounted', { count: number(readings.recounted), total: number(readings.total) })}
              </span>
              <Form.Check
                type="switch"
                className="mb-0"
                label={t('team_graph_show_raw')}
                checked={showRaw}
                disabled={readings.recounted === 0}
                onChange={(e) => setShowRaw(e.currentTarget.checked)}
              />
            </div>
          ) : null}
          {graphType === 'team_new_users' && chartData.length > 0 ? (
            <p className="text-muted small mb-0">{t('team_graph_membership_note')}</p>
          ) : null}
        </Col>
      </Row>
    </Container>
  )
}
