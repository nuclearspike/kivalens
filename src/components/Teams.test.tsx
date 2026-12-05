// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Teams, { ReadingsTooltip } from './Teams'
import { useUtilsStore } from '../stores'
import en from '../i18n/locales/en'
import { LenderTeams } from '../api/kivajs/LenderTeams'
import { req } from '../api/kivajs/req'
import { HttpStatusError } from '../api/kivajs/kivaBase'
import { escapesWithNoWindow, held, turn } from '../test/lateWork'
import { recorded } from '../test/upstream'
import { readingRows } from '../lib/teamGraphChart'

// The rows the chart is given, so a test can read the lines drawn (jsdom gives the chart no size to draw in).
const charted = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, lines: [] as Array<Record<string, unknown>> }))
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  const LineChart = (props: Parameters<typeof actual.LineChart>[0]) => {
    charted.rows = (props.data ?? []) as Array<Record<string, unknown>>
    charted.lines = []
    return <actual.LineChart {...props} />
  }
  // The props each line is drawn with. jsdom runs no animation, so a test reads whether one is asked for.
  const Line = (props: Parameters<typeof actual.Line>[0]) => {
    charted.lines.push(props as Record<string, unknown>)
    return <actual.Line {...props} />
  }
  // jsdom gives the container no size, and a container with no size draws nothing.
  const ResponsiveContainer = ({ children }: { children: React.ReactElement }) => (
    <actual.ResponsiveContainer width={800} height={600} initialDimension={{ width: 800, height: 600 }}>{children}</actual.ResponsiveContainer>
  )
  return { ...actual, LineChart, Line, ResponsiveContainer }
})
/** One team's readings as the chart is given them: [date, total] in date order (held steps are not readings). */
const line = (teamId: number) =>
  charted.rows.filter((row) => row[`team-${teamId}#reading`] === true).map((row) => [row.x, row[`team-${teamId}`]] as [number, number])
const fallsIn = (points: Array<[number, number]>) => points.filter((p, i) => i > 0 && p[1] < points[i - 1][1]).length

afterEach(() => {
  cleanup()
  useUtilsStore.setState({ lenderModalOpen: false, teamGraphsRaw: false })
  charted.rows = []
  charted.lines = []
  vi.restoreAllMocks()
  delete (globalThis as { reportError?: unknown }).reportError
})

const collect = () => {
  const reported: string[] = []
  ;(globalThis as { reportError?: (e: unknown) => void }).reportError = (e) => reported.push((e as Error).message)
  return reported
}

describe('Teams reports the failures it shows', () => {

  it('a team graph Kiva would not give, shown in the chart pane and sent to the error collector', async () => {
    const reported = collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockRejectedValue(new HttpStatusError(502))
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    await waitFor(() => expect(reported).toEqual(['Reading a team graph from Kiva failed: HTTP 502']))
    expect(screen.getByText('HTTP 502')).toBeInTheDocument()
  })

  it('the lender’s teams Kiva would not give', async () => {
    const reported = collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockRejectedValue(new HttpStatusError(503))
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    await waitFor(() => expect(reported).toEqual(["Reading the lender's teams from Kiva failed: HTTP 503"]))
  })
})

describe('Teams without a lender ID', () => {
  it('pitches what the ID unlocks instead of showing an error', () => {
    useUtilsStore.setState({ lenderId: '' })
    render(<Teams />)
    expect(screen.getByRole('heading', { name: en.pitch_teams_title })).toBeInTheDocument()
    expect(screen.getByText(en.pitch_teams_body)).toBeInTheDocument()
    expect(document.querySelector('.alert-danger')).toBeNull()
  })

  it('its button opens the lender-ID dialog', () => {
    useUtilsStore.setState({ lenderId: '' })
    render(<Teams />)
    fireEvent.click(screen.getByRole('button', { name: en.set_lender_id_2 }))
    expect(useUtilsStore.getState().lenderModalOpen).toBe(true)
  })
})

type Team = { id: number; name: string }

describe('Teams answers that come back late', () => {
  it("a slow answer for the last lender's teams never replaces this lender's", async () => {
    const first = held<Team[]>()
    const second = held<Team[]>()
    vi.spyOn(LenderTeams.prototype, 'start')
      .mockReturnValueOnce(first.promise as never)
      .mockReturnValueOnce(second.promise as never)
    useUtilsStore.setState({ lenderId: 'firstlender' })
    render(<Teams />)
    act(() => useUtilsStore.setState({ lenderId: 'secondlender' }))
    await act(async () => {
      second.resolve([{ id: 2, name: 'Second Team' }])
      await turn()
    })
    await act(async () => {
      first.resolve([{ id: 1, name: 'First Team' }])
      await turn()
    })
    expect(screen.getByLabelText('Second Team')).toBeInTheDocument()
    expect(screen.queryByLabelText('First Team')).toBeNull()
  })

  // A late answer is neither shown nor taken for a failure: an update that throws there would be
  // reported as Kiva's.
  it("the lender's teams arriving after the page has gone change nothing, and nothing throws", async () => {
    const reported = collect()
    const teams = held<Team[]>()
    vi.spyOn(LenderTeams.prototype, 'start').mockReturnValue(teams.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />).unmount()
    expect(await escapesWithNoWindow(() => teams.resolve([{ id: 7, name: 'Team Seven' }]))).toEqual([])
    expect(reported).toEqual([])
  })

  it("the lender's teams failing after the page has gone change nothing, and nothing throws, and are still reported", async () => {
    const reported = collect()
    const teams = held<Team[]>()
    vi.spyOn(LenderTeams.prototype, 'start').mockReturnValue(teams.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />).unmount()
    expect(await escapesWithNoWindow(() => teams.reject(new HttpStatusError(503)))).toEqual([])
    expect(reported).toEqual(["Reading the lender's teams from Kiva failed: HTTP 503"])
  })

  it('a team graph failing after the page has gone changes nothing, and nothing throws, and is still reported', async () => {
    const reported = collect()
    const graph = held<unknown>()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockReturnValue(graph.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    const { unmount } = render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    unmount()
    expect(await escapesWithNoWindow(() => graph.reject(new HttpStatusError(502)))).toEqual([])
    expect(reported).toEqual(['Reading a team graph from Kiva failed: HTTP 502'])
  })

  it('a team graph arriving after the page has gone changes nothing, and nothing throws', async () => {
    const reported = collect()
    const graph = held<unknown>()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockReturnValue(graph.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    const { unmount } = render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    expect(req.kiva.ajax.get).toHaveBeenCalledTimes(1)
    unmount()
    expect(await escapesWithNoWindow(() => graph.resolve({ graphData: [['1700000000000', 3]] }))).toEqual([])
    expect(reported).toEqual([])
  })

  it("a graph's failure is shown only on its own graph, and another graph's answer does not clear it", async () => {
    collect()
    const membership = held<unknown>()
    const loanCount = held<unknown>()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get')
      .mockReturnValueOnce(membership.promise as never)
      .mockReturnValueOnce(loanCount.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    fireEvent.click(screen.getByLabelText(en.loan_count))
    expect(req.kiva.ajax.get).toHaveBeenCalledTimes(2)
    // Loan Count fails while it is on screen...
    await act(async () => {
      loanCount.reject(new HttpStatusError(502))
      await turn()
    })
    expect(screen.getByText('HTTP 502')).toBeInTheDocument()
    // ...and Membership's late answer, for a graph not on screen, leaves that failure showing.
    await act(async () => {
      membership.resolve({ graphData: [['1700000000000', 3]] })
      await turn()
    })
    expect(screen.getByText('HTTP 502')).toBeInTheDocument()
  })

  it("a failure of a graph no longer on screen is not shown on the one that is", async () => {
    collect()
    const membership = held<unknown>()
    const loanCount = held<unknown>()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get')
      .mockReturnValueOnce(membership.promise as never)
      .mockReturnValueOnce(loanCount.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    fireEvent.click(screen.getByLabelText(en.loan_count))
    await act(async () => {
      loanCount.resolve({ graphData: [['1700000000000', 3]] })
      await turn()
    })
    await act(async () => {
      membership.reject(new HttpStatusError(502))
      await turn()
    })
    expect(screen.queryByText('HTTP 502')).toBeNull()
  })

  it("a failure of a graph no longer on screen does not hide the failure of the one that is", async () => {
    collect()
    const membership = held<unknown>()
    const loanCount = held<unknown>()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get')
      .mockReturnValueOnce(membership.promise as never)
      .mockReturnValueOnce(loanCount.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    fireEvent.click(screen.getByLabelText(en.loan_count))
    await act(async () => {
      loanCount.reject(new Error('Count failed'))
      await turn()
    })
    await act(async () => {
      membership.reject(new Error('Membership failed'))
      await turn()
    })
    expect(screen.getByText('Count failed')).toBeInTheDocument()
    expect(screen.queryByText('Membership failed')).toBeNull()
  })
})

describe('Teams graphs drawn from what Kiva sends', () => {
  const answerOf = (name: string) => JSON.parse(recorded(name).body ?? '')

  it('Membership says what its line counts; Loan Count does not', async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 191, name: 'Church of the Flying Spaghetti Monster' }] as never)
    vi.spyOn(req.kiva.ajax, 'get')
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-members-191.json'))
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-loans-191.json'))
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Church of the Flying Spaghetti Monster'))
    expect(await screen.findByText(en.team_graph_membership_note)).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(en.loan_count))
    await waitFor(() => expect(req.kiva.ajax.get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText(en.team_graph_membership_note)).toBeNull())
  })

  it("draws the line totalled in date order, says how many of Kiva's totals that changes, and offers Kiva's raw totals, remembered", async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 191, name: 'Church of the Flying Spaghetti Monster' }] as never)
    vi.spyOn(req.kiva.ajax, 'get')
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-members-191.json'))
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-loans-191.json'))
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Church of the Flying Spaghetti Monster'))
    expect(req.kiva.ajax.get).toHaveBeenCalledWith('getGraphData', { graphName: 'team_new_users', id: 191 })
    const fsm = 191
    await waitFor(() => expect(line(fsm).length).toBe(792))
    expect(fallsIn(line(fsm))).toBe(0)
    expect(line(fsm).at(-1)?.[1]).toBe(2604)
    const counts = { count: '792', total: '792' }
    const fill = (text: string) => text.replace('{count}', counts.count).replace('{total}', counts.total)
    expect(await screen.findByText(fill(en.team_graph_recounted))).toBeInTheDocument()
    const raw = screen.getByLabelText(en.team_graph_show_raw)
    expect(raw).not.toBeChecked()
    fireEvent.click(raw)
    expect(screen.getByText(fill(en.team_graph_showing_raw))).toBeInTheDocument()
    expect(fallsIn(line(fsm))).toBe(397)
    expect(useUtilsStore.getState().teamGraphsRaw).toBe(true)
    expect(JSON.parse(localStorage.getItem('kivalens-utils') ?? '{}').state?.teamGraphsRaw).toBe(true)
    // Loan Count is Kiva's totals as sent: nothing to add up again, so the switch says so and cannot change the line.
    fireEvent.click(screen.getByLabelText(en.loan_count))
    expect(await screen.findByText(en.team_graph_totals_as_sent)).toBeInTheDocument()
    expect(req.kiva.ajax.get).toHaveBeenLastCalledWith('getGraphData', { graphName: 'team_loan_count', id: 191 })
    expect(screen.getByLabelText(en.team_graph_show_raw)).toBeDisabled()
    // Kiva's Loan Count totals, every one as sent, with the raw switch on, and again after turning it off on
    // Membership and coming back.
    const loans = answerOf('kiva-graphdata-team-loans-191.json').graphData.map(([x, y]: [string, number]) => [Number(x), y])
    await waitFor(() => expect(line(fsm)).toEqual(loans))
    fireEvent.click(screen.getByLabelText(en.membership))
    await waitFor(() => expect(fallsIn(line(fsm))).toBe(397))
    fireEvent.click(screen.getByLabelText(en.team_graph_show_raw))
    await waitFor(() => expect(fallsIn(line(fsm))).toBe(0))
    fireEvent.click(screen.getByLabelText(en.loan_count))
    await waitFor(() => expect(line(fsm)).toEqual(loans))
    expect(req.kiva.ajax.get).toHaveBeenCalledTimes(2)
  })

  it('a team Kiva has no figures for is named, not left loading', async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get')
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-members-empty.json'))
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-empty.json'))
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    const none = en.team_graph_no_figures.replace('{teams}', 'Team Seven')
    expect(await screen.findByText(none)).toBeInTheDocument()
    expect(screen.queryByText(en.loading_chart_data_selected_teams)).toBeNull()
    fireEvent.click(screen.getByLabelText(en.loan_count))
    await waitFor(() => expect(req.kiva.ajax.get).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(none)).toBeInTheDocument()
    expect(screen.queryByText(en.loading_chart_data_selected_teams)).toBeNull()
  })

  // Not an answer Kiva has been seen to send for a team graph: one without the list of points is a failed read.
  it('an answer without a list of points is shown as a failed read and reported, not as a team without figures', async () => {
    const reported = collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockResolvedValue({})
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    expect(await screen.findByText(en.failed_load_team_graph_data)).toBeInTheDocument()
    expect(reported).toEqual(["Reading a team graph from Kiva failed: Kiva's answer had no readable list of graph points"])
    expect(screen.queryByText(en.team_graph_no_figures.replace('{teams}', 'Team Seven'))).toBeNull()
  })

  it('points Kiva sends that cannot be read are left off and reported, once, without a number', async () => {
    const reported = collect()
    const fsm = answerOf('kiva-graphdata-team-members-191.json')
    // Between the totals around them (16, then 23), so the answer still only rises.
    fsm.graphData.splice(3, 0, ['soon', 20], ['1300000000000', null])
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 191, name: 'Church of the Flying Spaghetti Monster' }] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockResolvedValue(fsm)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Church of the Flying Spaghetti Monster'))
    // A total it cannot read in an answer out of date order: the answer is drawn as Kiva sent it.
    await waitFor(() => expect(reported).toEqual([
      'A team graph from Kiva had points whose date or total could not be read; they are left off the graph',
      'A team graph from Kiva came out of date order with a total that falls, or a date or total that cannot be read; it is drawn as Kiva sent it',
    ]))
    await waitFor(() => expect(line(191).length).toBe(792))
    // Its date is on the chart, as a reading known to be missing, but no total is drawn for it.
    expect(line(191).some(([x]) => x === 1300000000000)).toBe(false)
  })

  it('an answer that cannot be used is asked for again, not replayed from the request cache', async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    const get = vi.spyOn(req.kiva.ajax, 'get')
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-members-2.json'))
    const forget = vi.spyOn(req.kiva.ajax, 'forget')
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    await screen.findByText(en.failed_load_team_graph_data)
    // The answer judged unusable is the one forgotten, so a newer one for the same request is left alone.
    expect(forget).toHaveBeenCalledWith('getGraphData', { graphName: 'team_new_users', id: 7 }, get.mock.results[0].value)
    fireEvent.click(screen.getByRole('button', { name: en.try_again }))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText(en.failed_load_team_graph_data)).toBeNull())
    expect(line(7).at(-1)?.[1]).toBe(46)
  })
})

describe('each team’s graph failure is its own', () => {
  const answerOf = (name: string) => JSON.parse(recorded(name).body ?? '')
  const twoTeams = [{ id: 7, name: 'Team Seven' }, { id: 2, name: 'Braincrave' }]

  it("another team's answer neither clears a failure nor asks again for the team that failed", async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue(twoTeams as never)
    const get = vi.spyOn(req.kiva.ajax, 'get')
      .mockRejectedValueOnce(new HttpStatusError(502))
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-members-2.json'))
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    await screen.findByText('HTTP 502')
    fireEvent.click(screen.getByLabelText('Braincrave'))
    await waitFor(() => expect(line(2).length).toBeGreaterThan(0))
    expect(screen.getByText('HTTP 502')).toBeInTheDocument()
    expect(get).toHaveBeenCalledTimes(2)
    // Only the team with a line is in the legend.
    expect(document.querySelectorAll('.recharts-legend-item')).toHaveLength(1)
  })

  it('unchecking the team that failed takes its failure off; checking it again asks Kiva again', async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue(twoTeams as never)
    const get = vi.spyOn(req.kiva.ajax, 'get')
      .mockRejectedValueOnce(new HttpStatusError(502))
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-members-2.json'))
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    await screen.findByText('HTTP 502')
    fireEvent.click(screen.getByLabelText('Team Seven'))
    expect(screen.queryByText('HTTP 502')).toBeNull()
    fireEvent.click(screen.getByLabelText('Team Seven'))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(line(7).length).toBeGreaterThan(0))
    expect(screen.queryByText('HTTP 502')).toBeNull()
  })

  it('a failure arriving after its team was unchecked is not shown', async () => {
    collect()
    const graph = held<unknown>()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue(twoTeams as never)
    vi.spyOn(req.kiva.ajax, 'get').mockReturnValue(graph.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    fireEvent.click(screen.getByLabelText('Team Seven'))
    await act(async () => {
      graph.reject(new HttpStatusError(502))
      await turn()
    })
    expect(screen.queryByText('HTTP 502')).toBeNull()
  })

  it('a team Kiva sent out of date order with a falling total is named, drawn as sent, and reported', async () => {
    const reported = collect()
    const fsm = answerOf('kiva-graphdata-team-members-191.json')
    fsm.graphData.push([String(Date.parse('2008-01-01T12:00:00Z')), fsm.graphData.at(-1)[1] - 300])
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 191, name: 'FSM' }] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockResolvedValue(fsm)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('FSM'))
    expect(await screen.findByText(en.team_graph_cannot_recount.replace('{teams}', 'FSM'))).toBeInTheDocument()
    expect(Math.min(...line(191).map(([, y]) => y))).toBeGreaterThanOrEqual(0)
    expect(reported).toEqual(['A team graph from Kiva came out of date order with a total that falls, or a date or total that cannot be read; it is drawn as Kiva sent it'])
  })
})

describe('the chart draws what Kiva measured, for the teams turned on', () => {
  const answerOf = (name: string) => JSON.parse(recorded(name).body ?? '')
  const fsm = { id: 191, name: 'Church of the Flying Spaghetti Monster' }
  const braincrave = { id: 2, name: 'Braincrave' }
  const graphFor = (_path: string, params: { graphName: string; id: number }) =>
    Promise.resolve(answerOf(params.graphName === 'team_loan_count' ? 'kiva-graphdata-team-loans-191.json' : `kiva-graphdata-team-members-${params.id}.json`))
  const showTwo = async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([fsm, braincrave] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockImplementation(graphFor as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText(fsm.name))
    fireEvent.click(screen.getByLabelText(braincrave.name))
    await waitFor(() => expect(line(braincrave.id).length).toBe(33))
    await waitFor(() => expect(line(fsm.id).length).toBe(792))
  }
  const curves = () => [...document.querySelectorAll('.recharts-line-curve')].map((p) => p.getAttribute('d') ?? '')
  const note = (count: number, total: number) =>
    en.team_graph_recounted.replace('{count}', count.toLocaleString('en')).replace('{total}', total.toLocaleString('en'))

  it("each line holds a total until the team's next reading and steps there: no curve makes up values between readings", async () => {
    await showTwo()
    await waitFor(() => expect(curves()).toHaveLength(2))
    for (const d of curves()) {
      expect(d).not.toMatch(/[CcSsQqTt]/)
      expect(d).toMatch(/^M[\d.,\sLHV-]+$/)
    }
  })

  it("a line with few readings marks each of them with a dot; a dense one does not", async () => {
    await showTwo()
    await waitFor(() => expect(document.querySelectorAll('.recharts-reference-dot-dot')).toHaveLength(33))
  })

  it('turning a team off takes it out of the line, the legend, the axis range and the note, and recolours nothing', async () => {
    await showTwo()
    expect(await screen.findByText(note(792 + 29, 792 + 33))).toBeInTheDocument()
    const colourOf = (name: string) =>
      [...document.querySelectorAll('.recharts-legend-item')].find((item) => item.textContent === name)?.querySelector('path, line')?.getAttribute('stroke') ?? null
    await waitFor(() => expect(colourOf(braincrave.name)).not.toBeNull())
    const braincraveColour = colourOf(braincrave.name)
    fireEvent.click(screen.getByLabelText(fsm.name))
    await waitFor(() => expect(line(fsm.id)).toEqual([]))
    expect([...document.querySelectorAll('.recharts-legend-item')].map((item) => item.textContent)).toEqual([braincrave.name])
    const xs = charted.rows.map((row) => row.x as number)
    const own = answerOf('kiva-graphdata-team-members-2.json').graphData.map(([x]: [string]) => Number(x))
    expect(Math.min(...xs)).toBe(Math.min(...own))
    expect(Math.max(...xs)).toBe(Math.max(...own))
    expect(screen.getByText(note(29, 33))).toBeInTheDocument()
    expect(colourOf(braincrave.name)).toBe(braincraveColour)
  })

  it("with Kiva's raw totals on, the note about the totalled line is not shown", async () => {
    await showTwo()
    expect(screen.getByText(en.team_graph_membership_note)).toBeInTheDocument()
    act(() => useUtilsStore.setState({ teamGraphsRaw: true }))
    expect(screen.queryByText(en.team_graph_membership_note)).toBeNull()
  })

  it('a team drawn as sent is never called in date order, and is not counted in the recount', async () => {
    collect()
    const scrambledWithFall = answerOf('kiva-graphdata-team-members-191.json')
    scrambledWithFall.graphData.push([String(Date.parse('2008-01-01T12:00:00Z')), 2304])
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([fsm, braincrave] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockImplementation(((_: string, params: { id: number }) =>
      Promise.resolve(params.id === 191 ? scrambledWithFall : answerOf('kiva-graphdata-team-members-2.json'))) as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText(fsm.name))
    expect(await screen.findByText(en.team_graph_cannot_recount.replace('{teams}', fsm.name))).toBeInTheDocument()
    expect(screen.queryByText(en.team_graph_totals_as_sent)).toBeNull()
    expect(screen.queryByLabelText(en.team_graph_show_raw)).toBeNull()
    fireEvent.click(screen.getByLabelText(braincrave.name))
    // A chart mixing the two says which teams the count is for.
    const forBraincrave = en.team_graph_recounted_for.replace('{teams}', braincrave.name).replace('{count}', '29').replace('{total}', '33')
    expect(await screen.findByText(forBraincrave)).toBeInTheDocument()
  })

  it("readings Kiva sent that cannot be drawn are counted on the graph, by team", async () => {
    collect()
    const withBad = answerOf('kiva-graphdata-team-members-191.json')
    withBad.graphData.splice(3, 0, ['soon', 20], ['1300000000000', null])
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([fsm] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockResolvedValue(withBad)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText(fsm.name))
    // Two unreadable points. The answer is out of date order with a total it cannot read, so it is drawn as sent.
    expect(await screen.findByText(en.team_graph_left_off.replace('{count}', '2').replace('{team}', fsm.name))).toBeInTheDocument()
  })

  it('the waiting count is only for the teams turned on', async () => {
    collect()
    const graph = held<unknown>()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([fsm] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockReturnValue(graph.promise as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText(fsm.name))
    const waitingFor = (count: number) => en.waiting_count_results_ellipsis.replace('{count}', String(count))
    expect(screen.getByText(new RegExp(waitingFor(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(fsm.name))
    expect(screen.queryByText(new RegExp(waitingFor(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeNull()
  })

  it("a graph answer for the last lender's teams changes nothing once another lender's teams are shown", async () => {
    collect()
    const graph = held<unknown>()
    const secondList = held<Team[]>()
    vi.spyOn(LenderTeams.prototype, 'start')
      .mockResolvedValueOnce([braincrave] as never)
      .mockReturnValueOnce(secondList.promise as never)
    vi.spyOn(req.kiva.ajax, 'get').mockReturnValue(graph.promise as never)
    useUtilsStore.setState({ lenderId: 'firstlender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText(braincrave.name))
    act(() => useUtilsStore.setState({ lenderId: 'secondlender' }))
    // The last lender's teams go at once, so none of them can be checked while the next list loads.
    expect(screen.queryByLabelText(braincrave.name)).toBeNull()
    await act(async () => {
      secondList.resolve([])
      graph.reject(new HttpStatusError(502))
      await turn()
    })
    expect(screen.queryByText('HTTP 502')).toBeNull()
    expect(document.querySelector('.alert')).toBeNull()
  })

  it("Try again puts keyboard focus on the failed team's checkbox, which stays", async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([braincrave] as never)
    vi.spyOn(req.kiva.ajax, 'get')
      .mockRejectedValueOnce(new HttpStatusError(502))
      .mockResolvedValueOnce(answerOf('kiva-graphdata-team-members-2.json'))
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText(braincrave.name))
    const retry = await screen.findByRole('button', { name: en.try_again })
    retry.focus()
    fireEvent.click(retry)
    expect(document.activeElement).toBe(screen.getByLabelText(braincrave.name))
    await waitFor(() => expect(line(braincrave.id).length).toBe(33))
    expect(document.activeElement).toBe(screen.getByLabelText(braincrave.name))
  })
})

describe('each line is its own team, drawn at once, broken where a reading is missing', () => {
  const answerOf = (name: string) => JSON.parse(recorded(name).body ?? '')
  const membersOf = (id: number) => answerOf(`kiva-graphdata-team-members-${id}.json`)
  const showTeams = async (list: Array<{ id: number; name: string }>, answers: Record<number, unknown>) => {
    const reported = collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue(list as never)
    vi.spyOn(req.kiva.ajax, 'get').mockImplementation(((_: string, params: { id: number }) => Promise.resolve(answers[params.id])) as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    const boxes = await screen.findAllByRole('checkbox')
    for (const box of boxes) fireEvent.click(box)
    return reported
  }
  const curves = () => [...document.querySelectorAll('.recharts-line-curve')].map((p) => p.getAttribute('d') ?? '')

  // An animation from one line to the next draws totals that are on neither, frame by frame.
  it("every line is drawn at once, never animated from one line to another", async () => {
    await showTeams([{ id: 2, name: 'Braincrave' }], { 2: membersOf(2) })
    await waitFor(() => expect(curves()).toHaveLength(1))
    const totalled = curves()[0]
    fireEvent.click(screen.getByLabelText(en.team_graph_show_raw))
    expect(curves()[0]).not.toBe(totalled)
    expect(charted.lines.length).toBeGreaterThan(0)
    for (const props of charted.lines) expect(props.isAnimationActive).toBe(false)
  })

  it('two teams with the same name are two lines, each with its own readings', async () => {
    await showTeams([{ id: 191, name: 'Twin' }, { id: 2, name: 'Twin' }], { 191: membersOf(191), 2: membersOf(2) })
    await waitFor(() => expect(line(2).length).toBe(33))
    await waitFor(() => expect(line(191).length).toBe(792))
    const paths = curves()
    expect(paths).toHaveLength(2)
    expect(paths[0]).not.toBe(paths[1])
  })

  it('a team named "x" leaves every reading on its own date', async () => {
    await showTeams([{ id: 2, name: 'x' }], { 2: membersOf(2) })
    await waitFor(() => expect(line(2).length).toBe(33))
    const dates = membersOf(2).graphData.map(([x]: [string]) => Number(x)).sort((a: number, b: number) => a - b)
    expect(charted.rows.map((row) => row.x)).toEqual(dates)
  })

  it('a reading known to be missing breaks the line there, in one legend entry', async () => {
    const loans = answerOf('kiva-graphdata-team-loans-191.json')
    loans.graphData[20][1] = null
    await showTeams([{ id: 191, name: 'FSM' }], { 191: loans })
    await waitFor(() => expect(line(191).length).toBe(39))
    fireEvent.click(screen.getByLabelText(en.loan_count))
    await waitFor(() => expect(curves()).toHaveLength(1))
    await waitFor(() => expect((curves()[0].match(/M/g) ?? []).length).toBe(2))
    expect([...document.querySelectorAll('.recharts-legend-item')].map((item) => item.textContent)).toEqual(['FSM'])
    expect(screen.getByText(en.team_graph_left_off.replace('{count}', '1').replace('{team}', 'FSM'))).toBeInTheDocument()
  })

  it("each team's readings that cannot be drawn are counted on their own line", async () => {
    const fsm = membersOf(191)
    fsm.graphData.splice(3, 0, ['soon', 20])
    const braincrave = membersOf(2)
    braincrave.graphData.splice(5, 0, ['later', 6], ['sooner', 6])
    await showTeams([{ id: 191, name: 'FSM' }, { id: 2, name: 'Braincrave' }], { 191: fsm, 2: braincrave })
    expect(await screen.findByText(en.team_graph_left_off.replace('{count}', '1').replace('{team}', 'FSM'))).toBeInTheDocument()
    expect(screen.getByText(en.team_graph_left_off.replace('{count}', '2').replace('{team}', 'Braincrave'))).toBeInTheDocument()
  })

  it('the note on when members joined is not shown while any line is drawn as sent', async () => {
    const fsm = membersOf(191)
    fsm.graphData.push([String(Date.parse('2008-01-01T12:00:00Z')), 2304])
    await showTeams([{ id: 191, name: 'FSM' }, { id: 2, name: 'Braincrave' }], { 191: fsm, 2: membersOf(2) })
    await waitFor(() => expect(line(2).length).toBe(33))
    await waitFor(() => expect(line(191).length).toBe(793))
    expect(screen.queryByText(en.team_graph_membership_note)).toBeNull()
  })
})

describe('a broken line still shows every reading, and teams that share a name are told apart', () => {
  const answerOf = (name: string) => JSON.parse(recorded(name).body ?? '')
  const show = async (list: Array<{ id: number; name: string }>, answers: Record<number, unknown>) => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue(list as never)
    vi.spyOn(req.kiva.ajax, 'get').mockImplementation(((_: string, params: { id: number }) => Promise.resolve(answers[params.id])) as never)
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    for (const box of await screen.findAllByRole('checkbox')) fireEvent.click(box)
  }

  const subpaths = () => [...document.querySelectorAll('.recharts-line-curve')].map((p) => (p.getAttribute('d')?.match(/M/g) ?? []).length)

  it('a line breaks at each reading known to be missing, and a reading between two of them is still drawn', async () => {
    const dense = { graphData: Array.from({ length: 80 }, (_, i) => [String(1_300_000_000_000 + i * 86_400_000), i + 1]) as Array<[string, number | null]> }
    dense.graphData[40][1] = null
    dense.graphData[42][1] = null
    await show([{ id: 191, name: 'FSM' }], { 191: dense })
    await waitFor(() => expect(line(191).length).toBe(78))
    // One series, in three pieces: up to the first gap, the reading of day 41 held to the second, and the rest.
    expect(charted.lines).toHaveLength(1)
    await waitFor(() => expect(subpaths()).toEqual([3]))
  })

  it('a dense line puts nothing in the chart for dots it does not draw', async () => {
    await show([{ id: 191, name: 'FSM' }], { 191: answerOf('kiva-graphdata-team-members-191.json') })
    await waitFor(() => expect(line(191).length).toBe(792))
    expect(document.querySelectorAll('.recharts-line-dots')).toHaveLength(0)
    expect(document.querySelectorAll('.recharts-reference-dot-dot')).toHaveLength(0)
  })

  it("a last reading after a missing one has nothing drawn either side, so it is a dot", async () => {
    const dense = { graphData: Array.from({ length: 80 }, (_, i) => [String(1_300_000_000_000 + i * 86_400_000), i + 1]) as Array<[string, number | null]> }
    dense.graphData[78][1] = null
    await show([{ id: 191, name: 'FSM' }], { 191: dense })
    await waitFor(() => expect(line(191).length).toBe(79))
    await waitFor(() => expect(document.querySelectorAll('.recharts-reference-dot-dot')).toHaveLength(1))
  })

  it('a line with many readings missing is still one series, its whole stretches drawn', async () => {
    const dense = { graphData: Array.from({ length: 90 }, (_, i) => [String(1_300_000_000_000 + i * 86_400_000), i % 3 === 1 ? null : i + 1]) }
    await show([{ id: 191, name: 'FSM' }], { 191: dense })
    await waitFor(() => expect(line(191).length).toBe(60))
    expect(charted.lines).toHaveLength(1)
    // 30 readings missing: a piece before each, and the last reading after the last of them.
    await waitFor(() => expect(subpaths()).toEqual([31]))
    // 60 readings: a line this sparse has a dot on every reading.
    expect(document.querySelectorAll('.recharts-reference-dot-dot')).toHaveLength(60)
  })

  it('teams with the same name carry their ids, in the list, the legend and the notes', async () => {
    const withBad = answerOf('kiva-graphdata-team-members-2.json')
    withBad.graphData.splice(5, 0, ['later', 6])
    await show([{ id: 191, name: 'Twin' }, { id: 2, name: 'Twin' }], { 191: answerOf('kiva-graphdata-team-members-191.json'), 2: withBad })
    expect(screen.getByLabelText('Twin (191)')).toBeInTheDocument()
    expect(screen.getByLabelText('Twin (2)')).toBeInTheDocument()
    await waitFor(() => expect([...document.querySelectorAll('.recharts-legend-item')].map((item) => item.textContent)).toEqual(['Twin (191)', 'Twin (2)']))
    expect(screen.getByText(en.team_graph_left_off.replace('{count}', '1').replace('{team}', 'Twin (2)'))).toBeInTheDocument()
  })
})

describe('a chart of one reading', () => {
  it('draws one dot for it, not two', async () => {
    collect()
    vi.spyOn(LenderTeams.prototype, 'start').mockResolvedValue([{ id: 7, name: 'Team Seven' }] as never)
    vi.spyOn(req.kiva.ajax, 'get').mockResolvedValue({ graphData: [['1300000000000', 4]] })
    useUtilsStore.setState({ lenderId: 'somelender' })
    render(<Teams />)
    fireEvent.click(await screen.findByLabelText('Team Seven'))
    await waitFor(() => expect(line(7)).toEqual([[1300000000000, 4]]))
    expect(document.querySelectorAll('.recharts-reference-dot-dot')).toHaveLength(0)
    expect(document.querySelectorAll('.recharts-line-dot, .recharts-dot')).toHaveLength(1)
  })
})

describe('the tooltip', () => {
  const rows = [
    { x: 1_300_000_000_000, 'team-1': 5, 'team-1#reading': true, 'team-2': 9 },
    { x: 1_300_000_000_500, 'team-1': 5 },
  ]
  const tooltip = (label: number) =>
    render(
      <ReadingsTooltip
        active
        label={label}
        rows={readingRows(rows, ['team-1', 'team-2'])}
        names={[['team-1', 'One'], ['team-2', 'Two']]}
        locale="en"
        number={(value) => String(value)}
      />,
    )

  it("lists a team only on the date of one of its readings, never for a step it is holding", () => {
    tooltip(1_300_000_000_000)
    expect(screen.getByText('One: 5')).toBeInTheDocument()
    expect(screen.queryByText('Two: 9')).toBeNull()
  })

  it('on a row with no reading, it describes the nearest reading, and it is a live region', () => {
    tooltip(1_300_000_000_500)
    expect(screen.getByText('One: 5')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'assertive')
  })
})
