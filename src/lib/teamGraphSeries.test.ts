import { describe, expect, it } from 'vitest'
import { teamGraphSeries, UnreadableTeamGraph, type TeamGraphAnswer } from './teamGraphSeries'
import { recorded } from '../test/upstream'

const answer = (name: string): TeamGraphAnswer & { graphData: Array<[string, number]> } => JSON.parse(recorded(name).body ?? '')
const day = (iso: string) => Date.parse(`${iso}T23:59:59.999Z`)
/** The series' total at the end of a UTC day: its last point on or before it. */
const totalOn = (points: Array<[number, number]>, iso: string) => points.filter(([x]) => x <= day(iso)).at(-1)?.[1] ?? 0
const falls = (points: Array<[number, number]>) => points.filter((p, i) => i > 0 && p[1] < points[i - 1][1]).length

describe('a Membership graph from Kiva, whose points come out of date order', () => {
  // Church of the Flying Spaghetti Monster, the graph a lender reported, as Kiva sent it on 2026-12-05.
  const fsm = answer('kiva-graphdata-team-members-191.json')

  it("is a recording of the problem: Kiva's own totals, put in date order, fall back at hundreds of points", () => {
    const byDate = fsm.graphData.map(([x, y]) => [Number(x), y] as [number, number]).sort((a, b) => a[0] - b[0])
    expect(falls(byDate)).toBeGreaterThan(300)
    // In the order Kiva sends them the totals only rise, to the team's member count.
    expect(fsm.graphData.every(([, y], i) => i === 0 || y > fsm.graphData[i - 1][1])).toBe(true)
    expect(fsm.graphData.at(-1)?.[1]).toBe(2604)
  })

  it('rises to the team’s member count with every point on its own date and no fall back', () => {
    const { points, unreadable } = teamGraphSeries(fsm)
    expect(unreadable).toBe(0)
    expect(falls(points)).toBe(0)
    expect(points.at(-1)?.[1]).toBe(2604)
    expect(new Set(points.map(([x]) => x)).size).toBe(points.length)
    expect(points.length).toBe(new Set(fsm.graphData.map(([x]) => Number(x))).size)
    expect(new Date(points[0][0]).toISOString().slice(0, 10)).toBe('2008-08-30')
  })

  it("keeps Kiva's totals as sent for the raw line, and counts every one the date order changes", () => {
    const { raw, recounted } = teamGraphSeries(fsm)
    expect(raw).toEqual(fsm.graphData.map(([x, y]) => [Number(x), y]).sort((a, b) => a[0] - b[0]))
    expect(falls(raw)).toBe(397)
    expect(recounted).toBe(792)
  })

  // Kiva's teams API, read the same day, dates 84 of the team's members by the end of 2008, about 1,100 by the end of
  // 2012 and 2,379 in all, and leaves 225 undated: scaled up for those, about 92, 1,205 and 2,604. Plotting
  // Kiva's totals by date said 723 at the end of 2008; their running maximum said 1,383.
  it('counts the members the team had at each date', () => {
    const { points } = teamGraphSeries(fsm)
    expect(totalOn(points, '2008-12-31')).toBe(89)
    expect(totalOn(points, '2012-12-31')).toBe(1189)
    expect(totalOn(points, '2020-12-31')).toBe(2248)
  })

  it("keeps the team's largest real one-day rise, +26 on 15 February 2010, as a step on that day", () => {
    const { points } = teamGraphSeries(fsm)
    const i = points.findIndex(([x]) => new Date(x).toISOString().startsWith('2010-02-15'))
    expect(points[i][1] - points[i - 1][1]).toBe(26)
  })

  it('a small team: ∞ Braincrave rises from its first members on 13 August 2008 to its 46', () => {
    const { points } = teamGraphSeries(answer('kiva-graphdata-team-members-2.json'))
    expect(falls(points)).toBe(0)
    expect(new Date(points[0][0]).toISOString().slice(0, 10)).toBe('2008-08-13')
    expect(points[0][1]).toBe(3)
    expect(points.at(-1)?.[1]).toBe(46)
  })
})

describe('a real change in what Kiva counts is kept as Kiva counts it', () => {
  // Kiva's answer, with one more point after its last, in Kiva's own order.
  const withPoint = (date: string, change: number) => {
    const a = answer('kiva-graphdata-team-members-191.json')
    a.graphData.push([String(Date.parse(`${date}T12:00:00Z`)), a.graphData.at(-1)![1] + change])
    return teamGraphSeries(a).points
  }

  it('a mass join is a step up on its date', () => {
    const points = withPoint('2015-06-01', 500)
    expect(totalOn(points, '2015-06-01') - totalOn(points, '2015-05-31')).toBe(500)
    expect(points.at(-1)?.[1]).toBe(3104)
  })

  it('a fall in Kiva’s own order is a fall on its date, not smoothed away', () => {
    const points = withPoint('2026-12-05', -300)
    expect(totalOn(points, '2026-12-05') - totalOn(points, '2026-12-04')).toBe(-300)
    expect(points.at(-1)?.[1]).toBe(2304)
  })
})

describe('a Loan Count graph, whose points Kiva sends in date order', () => {
  it('is drawn exactly as Kiva sent it, and nothing is recounted', () => {
    const loans = answer('kiva-graphdata-team.json')
    const series = teamGraphSeries(loans)
    expect(series.points).toEqual(loans.graphData.map(([x, y]) => [Number(x), y]))
    expect(series.raw).toEqual(series.points)
    expect(series.recounted).toBe(0)
  })
})

describe('what Kiva sends that is not a list of readable points', () => {
  it('a team Kiva has no figures for: no points, and nothing unreadable', () => {
    expect(teamGraphSeries(answer('kiva-graphdata-team-empty.json'))).toEqual({ points: [], raw: [], recounted: 0, unreadable: 0 })
  })

  // Not an answer Kiva has been seen to send for a team graph: any answer without the list is a failed read.
  it('no list at all is a failed read, not a team without figures', () => {
    expect(() => teamGraphSeries(null)).toThrow(UnreadableTeamGraph)
    expect(() => teamGraphSeries({})).toThrow(UnreadableTeamGraph)
    expect(() => teamGraphSeries({ graphData: 'none' })).toThrow(UnreadableTeamGraph)
  })

  it('a point without a readable total: its members are counted on the next point Kiva sent', () => {
    const series = teamGraphSeries({ graphData: [['1000', 2], ['3000', 'n/a'], ['2000', 5]] })
    expect(series).toEqual({ points: [[1000, 2], [2000, 5]], raw: [[1000, 2], [2000, 5]], recounted: 0, unreadable: 1 })
  })

  it('a point without a readable date: left off, and no other point takes its members', () => {
    const series = teamGraphSeries({ graphData: [['1000', 2], ['soon', 4], ['2000', 5]] })
    expect(series).toEqual({ points: [[1000, 2], [2000, 3]], raw: [[1000, 2], [2000, 5]], recounted: 1, unreadable: 1 })
  })

  it('two points on the same moment are one point with both points’ members', () => {
    expect(teamGraphSeries({ graphData: [['2000', 2], ['1000', 3], ['2000', 6]] }).points).toEqual([[1000, 1], [2000, 6]])
  })
})
