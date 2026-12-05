/** A team graph as Kiva's getGraphData sends it: [date in epoch milliseconds as a string, running total]. */
export interface TeamGraphAnswer {
  graphData?: unknown
}

/** An answer with no readable list of points: a failed read, not a team without figures (an empty list). */
export class UnreadableTeamGraph extends Error {
  constructor() {
    super("Kiva's answer had no readable list of graph points")
    this.name = 'UnreadableTeamGraph'
  }
}

/** Which graph an answer is for: Kiva's Membership totals or its Loan Count totals. */
export type TeamGraphKind = 'members' | 'loans'

export interface TeamGraphSeries {
  /** The line drawn by default: [date, total] in date order, one point per date. */
  points: Array<[number, number]>
  /** Kiva's readable points as sent, totals unchanged, in date order, one point per date: the raw line. */
  raw: Array<[number, number]>
  /** 'recounted' when `points` adds up Kiva's readings in date order; 'as-sent' when it is `raw`. */
  drawn: 'as-sent' | 'recounted'
  /** Dates drawn (the dates of `raw`, which `points` shares). */
  readings: number
  /** Of those dates, how many have a different total in `points` than in `raw`. */
  recounted: number
  /** Points Kiva sent whose date or total could not be read; none of them is drawn. */
  unreadable: number
  /** Dates of points whose total could not be read: the line breaks there, rather than step over them. */
  gaps: number[]
  /** Readable points on a moment another readable point also has; Kiva's raw line shows the last of them. */
  sharedMoment: number
  /**
   * Membership sent out of date order that cannot be added up in date order: a total falls somewhere in
   * Kiva's own order (a fall dated before earlier joins would make the total negative), or a point's date or
   * total cannot be read (its members would be left out, or land on another point's date). It is drawn as sent.
   */
  cannotRecount: boolean
}

// The latest date read: 2^52 ms (the year 144,683). Past it, half a millisecond cannot be added to a date,
// and the chart breaks a line half a millisecond after a missing reading (teamGraphChart.ts).
const LATEST = 2 ** 52 - 1

const readDate = (value: unknown): number | null => {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : typeof value === 'number' ? value : NaN
  return Number.isSafeInteger(n) && n > 0 && n <= LATEST ? n : null
}

const readTotal = (value: unknown): number | null => {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : typeof value === 'number' ? value : NaN
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}

/** [date, total] in date order, a date that appears twice keeping the total Kiva sent last. */
function byDate(points: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const [date, total] of [...points].sort((a, b) => a[0] - b[0])) {
    if (out.length && out[out.length - 1][0] === date) out[out.length - 1][1] = total
    else out.push([date, total])
  }
  return out
}

/**
 * A team graph from Kiva as a series in date order.
 *
 * Each of Kiva's points is a date and the team's running total, counted in the order Kiva sends the points.
 * Loan Count comes in date order, and its totals are always drawn as sent, in date order. Membership does
 * not: its points come in an order unrelated to their dates, so their totals, put in date order, fall and
 * jump back from one point to the next. What a point adds is its total less the total Kiva sent before it
 * (the members who joined on its date), so the series places each point's addition on its date and adds
 * them up in date order. That needs every one of Kiva's points to be readable and its totals never to fall in
 * its own order: a fall, or the members of a point whose date or total cannot be read, has no date it can
 * safely go on, and such an answer is drawn as sent (`cannotRecount`). Kiva's totals as sent are kept as `raw`, for a lender
 * who wants to see them. A reading known to be missing (a date with no readable total) breaks the line
 * there (`gaps`).
 *
 * This does not keep a running maximum or drop the low points. Either way, Kiva's totals stay on the wrong
 * dates: a running maximum puts members on the team years before they joined, and dropping points loses
 * their members.
 */
export function teamGraphSeries(answer: TeamGraphAnswer | null | undefined, kind: TeamGraphKind): TeamGraphSeries {
  if (!Array.isArray(answer?.graphData)) throw new UnreadableTeamGraph()
  const listed = (answer.graphData as unknown[]).map((point) => ({
    date: Array.isArray(point) ? readDate(point[0]) : null,
    total: Array.isArray(point) ? readTotal(point[1]) : null,
  }))
  const unreadable = listed.filter(({ date, total }) => date === null || total === null).length
  const sent = listed.filter(({ date, total }) => date !== null && total !== null).map(({ date, total }) => [date, total] as [number, number])
  if (listed.length > 0 && sent.length === 0) throw new UnreadableTeamGraph()

  const raw = byDate(sent)
  const sharedMoment = sent.length - raw.length
  // A date with no readable total, and no other reading at that moment, is a reading known to be missing.
  const drawnDates = new Set(raw.map(([date]) => date))
  const gaps = [...new Set(listed.filter(({ date, total }) => date !== null && total === null).map(({ date }) => date as number))]
    .filter((date) => !drawnDates.has(date))
    .sort((a, b) => a - b)
  const common = { raw, readings: raw.length, unreadable, gaps, sharedMoment }
  const asSent = (cannotRecount: boolean): TeamGraphSeries =>
    ({ ...common, points: raw, drawn: 'as-sent', recounted: 0, cannotRecount })
  // The order Kiva sent its dates in, over every date it sent, readable total or not.
  const dates = listed.filter(({ date }) => date !== null).map(({ date }) => date as number)
  const inDateOrder = dates.every((date, i) => i === 0 || date >= dates[i - 1])
  if (kind === 'loans' || inDateOrder) return asSent(false)
  // Adding up needs every reading: a point without a date or a total leaves members with no date to go on.
  if (unreadable > 0) return asSent(true)
  if (sent.some(([, total], i) => i > 0 && total < sent[i - 1][1])) return asSent(true)

  const additions = sent.map(([date, total], i) => [date, total - (i ? sent[i - 1][1] : 0)] as [number, number])
  const points: Array<[number, number]> = []
  let total = 0
  for (const [date, added] of additions.sort((a, b) => a[0] - b[0])) {
    total += added
    if (points.length && points[points.length - 1][0] === date) points[points.length - 1][1] = total
    else points.push([date, total])
  }
  const totalAt = new Map(points)
  const recounted = raw.filter(([date, sentTotal]) => totalAt.get(date) !== sentTotal).length
  return { ...common, points, drawn: 'recounted', recounted, cannotRecount: false }
}
