/** A team graph as Kiva's getGraphData sends it: [date in epoch milliseconds as a string, running total]. */
export interface TeamGraphAnswer {
  graphData?: unknown
}

/** An answer with no list of points at all: a failed read, not a team without figures (which is an empty list). */
export class UnreadableTeamGraph extends Error {
  constructor() {
    super("Kiva's answer had no list of graph points")
    this.name = 'UnreadableTeamGraph'
  }
}

export interface TeamGraphSeries {
  /** [date, total] in date order, one point per date, totalled in date order. */
  points: Array<[number, number]>
  /** Kiva's readable points as sent, totals unchanged, in date order: the raw line. */
  raw: Array<[number, number]>
  /** Readings whose total, as Kiva sent it, differs from the total at its date in `points`. */
  recounted: number
  /** Points Kiva sent whose date or total could not be read; none of them is in `points`. */
  unreadable: number
}

const readDate = (value: unknown): number | null => {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : typeof value === 'number' ? value : NaN
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

const readTotal = (value: unknown): number | null => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/**
 * A team graph from Kiva as a series in date order.
 *
 * Each of Kiva's points is a date and the team's running total, counted in the order Kiva sends the points.
 * For Loan Count that order is date order. For Membership it is not: the points come in an order unrelated
 * to their dates, so their totals, put in date order, fall and jump back from one point to the next. What a
 * point adds is its total less the total of the point Kiva sent before it (for Membership, the members who
 * joined on its date), so the series places each point's addition on its date and adds them up in date
 * order. Points already in date order come out as Kiva sent them, and a fall in Kiva's own order stays a fall
 * on its date.
 *
 * Kiva's totals as sent are kept too (`raw`), for a lender who wants to see what Kiva sends.
 *
 * This does not keep a running maximum or drop the low points. Either way, Kiva's totals stay on the wrong
 * dates: a running maximum puts members on the team years before they joined, and dropping points loses
 * their members.
 */
export function teamGraphSeries(answer: TeamGraphAnswer | null | undefined): TeamGraphSeries {
  if (!Array.isArray(answer?.graphData)) throw new UnreadableTeamGraph()
  const listed = answer.graphData as unknown[]
  const additions: Array<[number, number]> = []
  const sent: Array<[number, number]> = []
  let unreadable = 0
  let before = 0
  for (const point of listed) {
    const date = Array.isArray(point) ? readDate(point[0]) : null
    const total = Array.isArray(point) ? readTotal(point[1]) : null
    if (total === null) {
      // The next readable point's addition then counts from the last readable total, so this point's
      // members are placed on that point's date rather than lost.
      unreadable++
      continue
    }
    if (date === null) {
      // Its addition has no date to go on. The running total still moves past it, so no other point takes
      // its members.
      unreadable++
      before = total
      continue
    }
    additions.push([date, total - before])
    sent.push([date, total])
    before = total
  }
  additions.sort((a, b) => a[0] - b[0])
  const points: Array<[number, number]> = []
  let total = 0
  for (const [date, added] of additions) {
    total += added
    if (points.length && points[points.length - 1][0] === date) points[points.length - 1][1] = total
    else points.push([date, total])
  }
  const totalAt = new Map(points)
  const recounted = sent.filter(([date, total]) => totalAt.get(date) !== total).length
  const raw = sent.map(([date, total]) => [date, total] as [number, number]).sort((a, b) => a[0] - b[0])
  return { points, raw, recounted, unreadable }
}
