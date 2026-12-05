/** One row of a team graph: its date (`x`) and, per team, `team-<id>` and whether that is a reading. */
export type ChartRow = Record<string, number | boolean>

export const READING = '#reading'

// A line this sparse shows a dot on each of Kiva's readings, so a step stands out as one reading.
export const DOTTED_MAX = 60

interface Team {
  id: number
  name: string
}

/** A team's line on the chart: its drawn readings and the dates of readings known to be missing. */
export interface ChartLine {
  teamId: number
  line: Array<[number, number]>
  gaps: number[]
}

/**
 * The missing readings that matter to a team's line: those between its first and last drawn reading. One
 * before or after them changes nothing drawn, so it does not stretch the date axis either.
 */
function innerGaps({ line, gaps }: ChartLine): number[] {
  if (!line.length) return []
  const first = line[0][0]
  const last = line[line.length - 1][0]
  return gaps.filter((gap) => gap > first && gap < last)
}

// Half a millisecond after a missing reading: Kiva's dates are whole milliseconds, so no reading falls here,
// and a row here, empty for the team, breaks its line even when its next reading is a millisecond later.
const breakAfter = (gap: number) => gap + 0.5

/**
 * The chart's rows, one per date any line has a reading or a missing reading on, with each team's value under
 * `team-<id>`, so each team is one series:
 * - on a row of its own reading, that reading's total, flagged `#reading`;
 * - on a row between two of its readings with none missing between, the earlier total (its step holds);
 * - on the row of a reading known to be missing, the total before it (the hold reaches it), and nothing from
 *   half a millisecond later until its next reading, so the line breaks across what is not known;
 * - nothing before its first reading or after its last.
 */
export function chartRows(lines: ChartLine[]): ChartRow[] {
  const xs = new Set<number>()
  for (const chartLine of lines) {
    chartLine.line.forEach(([x]) => xs.add(x))
    innerGaps(chartLine).forEach((gap) => {
      xs.add(gap)
      xs.add(breakAfter(gap))
    })
  }
  const rows: ChartRow[] = [...xs].sort((a, b) => a - b).map((x) => ({ x }))
  for (const chartLine of lines) fillTeamRows(rows, chartLine)
  return rows
}

function fillTeamRows(rows: ChartRow[], chartLine: ChartLine) {
  const { teamId, line } = chartLine
  const key = `team-${teamId}`
  if (!line.length) return
  const events = [
    ...line.map(([x, total]) => ({ x, total: total as number | null })),
    ...innerGaps(chartLine).map((x) => ({ x, total: null as number | null })),
  ].sort((a, b) => a.x - b.x)
  const first = line[0][0]
  const last = line[line.length - 1][0]
  let e = -1
  let holding: number | null = null
  let heldToGap: number | null = null
  for (const row of rows) {
    const x = row.x as number
    while (e + 1 < events.length && events[e + 1].x <= x) {
      const event = events[++e]
      if (event.total !== null) holding = event.total
      else {
        heldToGap = holding
        holding = null
      }
    }
    if (e < 0 || x < first || x > last) continue
    const event = events[e]
    if (event.total !== null) {
      row[key] = event.total
      if (event.x === x) row[key + READING] = true
    } else if (event.x === x && heldToGap !== null) row[key] = heldToGap
  }
}

/**
 * The readings of a team's line drawn as dots: every reading of a sparse line, and on any line each reading
 * that is the only one in its stretch (a missing reading or the line's end on both sides), whose step alone
 * may be too short to see.
 */
export function dottedReadings(chartLine: ChartLine): Array<[number, number]> {
  const { line } = chartLine
  if (line.length <= DOTTED_MAX) return line
  const gaps = innerGaps(chartLine)
  let g = 0
  // For each reading, whether a missing reading comes before it since the reading before.
  const gapBefore = line.map(([x]) => {
    let crossed = false
    while (g < gaps.length && gaps[g] < x) {
      g++
      crossed = true
    }
    return crossed
  })
  return line.filter((_, i) => (i === 0 || gapBefore[i]) && (i === line.length - 1 || gapBefore[i + 1]))
}

/**
 * Each team's name, made unique: a name two teams share gets the team's id, and again until no two labels
 * match, so a made-up label never equals another team's own name.
 */
export function labelsOf(teams: Team[]): Map<number, string> {
  const labels = new Map(teams.map((team) => [team.id, team.name]))
  for (;;) {
    const uses = new Map<string, number>()
    labels.forEach((label) => uses.set(label, (uses.get(label) ?? 0) + 1))
    const clashing = teams.filter((team) => (uses.get(labels.get(team.id)!) ?? 0) > 1)
    if (!clashing.length) return labels
    clashing.forEach((team) => labels.set(team.id, `${labels.get(team.id)} (${team.id})`))
  }
}

/** The rows with at least one of the given teams' readings, in date order, for `readingRowNear`. */
export function readingRows(rows: ChartRow[], keys: string[]): ChartRow[] {
  return rows.filter((row) => keys.some((key) => row[key + READING]))
}

/**
 * The row the tooltip describes for a pointer on row `x`: that row when it has a reading, otherwise the
 * nearest row that has one. A row for a missing reading has none, and must not hide a reading beside it.
 * `withReadings` is `readingRows` of the chart, searched by halves, since this runs as the pointer moves.
 */
export function readingRowNear(withReadings: ChartRow[], x: number): ChartRow | undefined {
  let low = 0
  let high = withReadings.length
  while (low < high) {
    const mid = (low + high) >> 1
    if ((withReadings[mid].x as number) < x) low = mid + 1
    else high = mid
  }
  const after = withReadings[low]
  const before = withReadings[low - 1]
  if (!before) return after
  if (!after) return before
  return (after.x as number) - x < x - (before.x as number) ? after : before
}
