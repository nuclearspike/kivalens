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
    const { points, unreadable } = teamGraphSeries(fsm, 'members')
    expect(unreadable).toBe(0)
    expect(teamGraphSeries(fsm, 'members').cannotRecount).toBe(false)
    expect(falls(points)).toBe(0)
    expect(points.at(-1)?.[1]).toBe(2604)
    expect(new Set(points.map(([x]) => x)).size).toBe(points.length)
    expect(points.length).toBe(new Set(fsm.graphData.map(([x]) => Number(x))).size)
    expect(new Date(points[0][0]).toISOString().slice(0, 10)).toBe('2008-08-30')
  })

  it("keeps Kiva's totals as sent for the raw line, and counts every one the date order changes", () => {
    const { raw, recounted } = teamGraphSeries(fsm, 'members')
    expect(raw).toEqual(fsm.graphData.map(([x, y]) => [Number(x), y]).sort((a, b) => a[0] - b[0]))
    expect(falls(raw)).toBe(397)
    expect(recounted).toBe(792)
  })

  // Kiva's teams API, read the same day, dates 84 of the team's members by the end of 2008, about 1,100 by the end of
  // 2012 and 2,379 in all, and leaves 225 undated: scaled up for those, about 92, 1,205 and 2,604. Plotting
  // Kiva's totals by date said 723 at the end of 2008; their running maximum said 1,383.
  it('puts the team’s members on about the dates they joined', () => {
    const { points } = teamGraphSeries(fsm, 'members')
    expect(totalOn(points, '2008-12-31')).toBe(89)
    expect(totalOn(points, '2012-12-31')).toBe(1189)
    expect(totalOn(points, '2020-12-31')).toBe(2248)
  })

  it("keeps the team's largest real one-day rise, +26 on 15 February 2010, as a step on that day", () => {
    const { points } = teamGraphSeries(fsm, 'members')
    const i = points.findIndex(([x]) => new Date(x).toISOString().startsWith('2010-02-15'))
    expect(points[i][1] - points[i - 1][1]).toBe(26)
  })

  it('a small team: ∞ Braincrave rises from its first members on 13 August 2008 to its 46', () => {
    const { points } = teamGraphSeries(answer('kiva-graphdata-team-members-2.json'), 'members')
    expect(falls(points)).toBe(0)
    expect(new Date(points[0][0]).toISOString().slice(0, 10)).toBe('2008-08-13')
    expect(points[0][1]).toBe(3)
    expect(points.at(-1)?.[1]).toBe(46)
  })
})

describe('a real change in what Kiva counts is kept as Kiva counts it', () => {
  // A recorded answer, with one more point after its last, in Kiva's own order.
  const withPoint = (name: string, date: string, change: number) => {
    const a = answer(name)
    a.graphData.push([String(Date.parse(`${date}T12:00:00Z`)), a.graphData.at(-1)![1] + change])
    return teamGraphSeries(a, name.includes('members') ? 'members' : 'loans')
  }

  it('a mass join is a step up on its date', () => {
    const { points, cannotRecount } = withPoint('kiva-graphdata-team-members-191.json', '2015-06-01', 500)
    expect(cannotRecount).toBe(false)
    expect(totalOn(points, '2015-06-01') - totalOn(points, '2015-05-31')).toBe(500)
    expect(points.at(-1)?.[1]).toBe(3104)
  })

  it('a fall in an answer in date order is a fall on its date, as Kiva sent it', () => {
    const { points, cannotRecount } = withPoint('kiva-graphdata-team.json', '2026-12-05', -3)
    expect(cannotRecount).toBe(false)
    expect(points.at(-1)?.[1]).toBe(13)
    expect(points.at(-2)?.[1]).toBe(16)
  })

  // A fall has no safe date in an answer out of date order: dated before earlier joins, it would take the
  // total below zero. Such an answer is drawn as Kiva sent it, and nothing is smoothed away.
  it('a fall in an answer out of date order: drawn as Kiva sent it, never below zero', () => {
    for (const date of ['2026-12-05', '2008-01-01']) {
      const series = withPoint('kiva-graphdata-team-members-191.json', date, -300)
      expect(series.cannotRecount).toBe(true)
      expect(series.points).toEqual(series.raw)
      expect(series.recounted).toBe(0)
      expect(Math.min(...series.points.map(([, y]) => y))).toBeGreaterThanOrEqual(0)
      expect(totalOn(series.points, date)).toBe(2304)
    }
  })
})

describe('a Loan Count graph, whose points Kiva sends in date order', () => {
  it('a point with an unreadable date takes nothing from the totals around it', () => {
    const loans = answer('kiva-graphdata-team.json')
    loans.graphData[4][0] = 'soon'
    const { points, unreadable } = teamGraphSeries(loans, 'loans')
    expect(unreadable).toBe(1)
    expect(points).toEqual(loans.graphData.filter((_, i) => i !== 4).map(([x, y]) => [Number(x), y]))
    expect(points.at(-1)?.[1]).toBe(16)
  })

  it('is drawn exactly as Kiva sent it, and nothing is recounted', () => {
    const loans = answer('kiva-graphdata-team.json')
    const series = teamGraphSeries(loans, 'loans')
    expect(series.points).toEqual(loans.graphData.map(([x, y]) => [Number(x), y]))
    expect(series.raw).toEqual(series.points)
    expect(series.recounted).toBe(0)
  })
})

describe('what Kiva sends that is not a list of readable points', () => {
  it('a team Kiva has no figures for: no points, and nothing unreadable', () => {
    const empty = { points: [], raw: [], drawn: 'as-sent', readings: 0, recounted: 0, unreadable: 0, gaps: [], sharedMoment: 0, cannotRecount: false }
    expect(teamGraphSeries(answer('kiva-graphdata-team-empty.json'), 'loans')).toEqual(empty)
    expect(teamGraphSeries(answer('kiva-graphdata-team-members-empty.json'), 'members')).toEqual(empty)
  })

  // Not an answer Kiva has been seen to send for a team graph: any answer without the list is a failed read.
  it('no list at all is a failed read, not a team without figures', () => {
    expect(() => teamGraphSeries(null, 'members')).toThrow(UnreadableTeamGraph)
    expect(() => teamGraphSeries({}, 'members')).toThrow(UnreadableTeamGraph)
    expect(() => teamGraphSeries({ graphData: 'none' }, 'members')).toThrow(UnreadableTeamGraph)
  })

  it('in date order, a point without a readable total is a gap at its date, and Kiva\'s other totals stand', () => {
    const series = teamGraphSeries({ graphData: [['1000', 2], ['2000', 'n/a'], ['3000', 5]] }, 'members')
    expect(series).toEqual({ points: [[1000, 2], [3000, 5]], raw: [[1000, 2], [3000, 5]], drawn: 'as-sent', readings: 2, recounted: 0, unreadable: 1, gaps: [2000], sharedMoment: 0, cannotRecount: false })
  })

  // Its date is out of order even though its total cannot be read: the answer is out of date order.
  it('a date sent out of order with an unreadable total still makes the answer out of date order', () => {
    const series = teamGraphSeries({ graphData: [['3000', 'n/a'], ['1000', 2], ['2000', 5]] }, 'members')
    expect(series).toMatchObject({ drawn: 'as-sent', cannotRecount: true, gaps: [3000], points: [[1000, 2], [2000, 5]] })
  })

  it('a list of points none of which can be read is a failed read, not a team without figures', () => {
    expect(() => teamGraphSeries({ graphData: [['soon', 3], ['1000', 'many']] }, 'members')).toThrow(UnreadableTeamGraph)
  })

  it('dates past 2^52 ms (the year 144,683), and totals that are not counts, cannot be read', () => {
    const series = teamGraphSeries({ graphData: [['9007199254740991', 1], ['4503599627370496', 2], ['1000', -0.5], ['2000', '0x10'], ['3000', '1.5'], ['4000', '7']] }, 'members')
    expect(series.points).toEqual([[4000, 7]])
    expect(series.unreadable).toBe(5)
  })

  // Adding up would leave its members out (2 of the 5): the answer is drawn as sent instead.
  it('out of date order, a point without a readable date: drawn as sent, not added up without its members', () => {
    const series = teamGraphSeries({ graphData: [['2000', 2], ['soon', 4], ['1000', 5]] }, 'members')
    expect(series).toEqual({ points: [[1000, 5], [2000, 2]], raw: [[1000, 5], [2000, 2]], drawn: 'as-sent', readings: 2, recounted: 0, unreadable: 1, gaps: [], sharedMoment: 0, cannotRecount: true })
  })

  it('two points on the same moment are one point with both points’ members', () => {
    const series = teamGraphSeries({ graphData: [['2000', 2], ['1000', 3], ['2000', 6]] }, 'members')
    expect(series.points).toEqual([[1000, 1], [2000, 6]])
    // Counted over the same dates as are drawn: two, not the three points Kiva sent.
    expect(series.readings).toBe(2)
    expect(series.recounted).toBeLessThanOrEqual(series.readings)
  })
})

describe('what each graph’s line is allowed to be', () => {
  it('a fall behind a point with no readable date is still a fall: drawn as sent, never above Kiva’s total', () => {
    const fsm = answer('kiva-graphdata-team-members-191.json')
    // Between Kiva's recorded totals 16 and 23.
    fsm.graphData.splice(3, 0, ['soon', 6])
    const series = teamGraphSeries(fsm, 'members')
    expect(series.cannotRecount).toBe(true)
    expect(series.points).toEqual(series.raw)
    expect(Math.max(...series.points.map(([, y]) => y))).toBe(2604)
  })

  it('Loan Count keeps every total Kiva sent on its own date, even with two dates swapped', () => {
    const loans = answer('kiva-graphdata-team.json')
    ;[loans.graphData[1][0], loans.graphData[2][0]] = [loans.graphData[2][0], loans.graphData[1][0]]
    const series = teamGraphSeries(loans, 'loans')
    expect(series.drawn).toBe('as-sent')
    expect(series.recounted).toBe(0)
    const sent = new Map(loans.graphData.map(([x, y]) => [Number(x), y]))
    for (const [x, y] of series.points) expect(y).toBe(sent.get(x))
  })

  it('Membership in date order is drawn as sent, with nothing to recount', () => {
    const series = teamGraphSeries({ graphData: [['1000', 1], ['2000', 3], ['3000', 2]] }, 'members')
    expect(series).toMatchObject({ drawn: 'as-sent', recounted: 0, cannotRecount: false, points: [[1000, 1], [2000, 3], [3000, 2]] })
  })
})

describe('readings that are missing or share a moment', () => {
  it('Membership out of date order with a total that cannot be read is drawn as sent, not moved to another date', () => {
    const braincrave = answer('kiva-graphdata-team-members-2.json')
    // Its reading of June 2011, total unreadable: adding up would put those members on November 2008.
    const june2011 = braincrave.graphData.findIndex(([x]) => new Date(Number(x)).toISOString().startsWith('2011-06-02'))
    braincrave.graphData[june2011][1] = null as unknown as number
    const series = teamGraphSeries(braincrave, 'members')
    expect(series.cannotRecount).toBe(true)
    expect(series.points).toEqual(series.raw)
    expect(series.gaps).toEqual([Number(braincrave.graphData[june2011][0])])
  })

  it('a reading with a date and no readable total is a gap at that date', () => {
    const series = teamGraphSeries({ graphData: [['1000', 1], ['2000', null], ['3000', 4]] }, 'loans')
    expect(series.points).toEqual([[1000, 1], [3000, 4]])
    expect(series.gaps).toEqual([2000])
    expect(series.unreadable).toBe(1)
  })

  it('readings on the same moment: counted once in the raw line, and said so', () => {
    const series = teamGraphSeries({ graphData: [['1000', 1], ['2000', 3], ['2000', 4]] }, 'loans')
    expect(series.raw).toEqual([[1000, 1], [2000, 4]])
    expect(series.sharedMoment).toBe(1)
  })
})

describe('gaps are only where nothing can be drawn', () => {
  it('an unreadable reading at a moment that also has a readable one is no gap', () => {
    const series = teamGraphSeries({ graphData: [['1000', 1], ['2000', null], ['2000', 3], ['3000', 4]] }, 'loans')
    expect(series.gaps).toEqual([])
    expect(series.points).toEqual([[1000, 1], [2000, 3], [3000, 4]])
    expect(series.unreadable).toBe(1)
  })
})

