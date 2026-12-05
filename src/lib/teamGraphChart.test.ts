import { describe, expect, it } from 'vitest'
import { READING, chartRows, dottedReadings, labelsOf, readingRowNear, readingRows, type ChartRow } from './teamGraphChart'

const values = (rows: ChartRow[], key = 'team-1') => rows.map((row) => [row.x, row[key] ?? null])

describe("a team's values on the chart's rows", () => {
  it('holds a total from one reading to the next, across rows of other teams, and only flags its own readings', () => {
    const rows = chartRows([
      { teamId: 1, line: [[10, 1], [20, 2], [30, 3]], gaps: [] },
      { teamId: 2, line: [[15, 7], [25, 8]], gaps: [] },
    ])
    expect(values(rows)).toEqual([[10, 1], [15, 1], [20, 2], [25, 2], [30, 3]])
    expect(rows.map((row) => row[`team-1${READING}`] === true)).toEqual([true, false, true, false, true])
  })

  it('nothing before its first reading or after its last', () => {
    const rows = chartRows([
      { teamId: 1, line: [[10, 1], [20, 2]], gaps: [] },
      { teamId: 2, line: [[5, 7], [25, 8]], gaps: [] },
    ])
    expect(values(rows)).toEqual([[5, null], [10, 1], [20, 2], [25, null]])
  })

  it('holds up to a reading known to be missing, then has nothing until the next reading, a millisecond later too', () => {
    const rows = chartRows([{ teamId: 1, line: [[10, 1], [21, 3]], gaps: [20] }])
    expect(values(rows)).toEqual([[10, 1], [20, 1], [20.5, null], [21, 3]])
  })

  it('two missing readings in a row leave nothing held between them', () => {
    const rows = chartRows([{ teamId: 1, line: [[10, 1], [40, 4]], gaps: [20, 30] }])
    expect(values(rows)).toEqual([[10, 1], [20, 1], [20.5, null], [30, null], [30.5, null], [40, 4]])
  })

  it("a missing reading before a team's first reading or after its last adds no row, so the date axis does not stretch", () => {
    const rows = chartRows([{ teamId: 1, line: [[10, 1], [20, 2]], gaps: [5, 1_000_000] }])
    expect(rows.map((row) => row.x)).toEqual([10, 20])
  })
})

describe('the readings drawn as dots', () => {
  const dense = (n: number) => Array.from({ length: n }, (_, i) => [i * 10, i] as [number, number])

  it('every reading of a sparse line', () => {
    expect(dottedReadings({ teamId: 1, line: dense(60), gaps: [] })).toHaveLength(60)
  })

  it('on a dense line, only a reading alone in its stretch, however short its step', () => {
    const line = dense(100)
    // Missing readings just before and just after the reading of 400.
    expect(dottedReadings({ teamId: 1, line, gaps: [399, 401] })).toEqual([[400, 40]])
    expect(dottedReadings({ teamId: 1, line, gaps: [] })).toEqual([])
  })

  it("a dense line's last reading after a missing one", () => {
    expect(dottedReadings({ teamId: 1, line: dense(100), gaps: [985] })).toEqual([[990, 99]])
  })
})

describe('the row the tooltip describes', () => {
  const rows = chartRows([
    { teamId: 1, line: [[10, 1], [30, 3]], gaps: [20] },
    { teamId: 2, line: [[20.25, 5], [40, 6]], gaps: [] },
  ])
  const withReadings = readingRows(rows, ['team-1', 'team-2'])

  it('only rows with a reading are searched', () => {
    expect(withReadings.map((row) => row.x)).toEqual([10, 20.25, 30, 40])
  })

  it('a row with a reading is itself', () => {
    expect(readingRowNear(withReadings, 30)?.x).toBe(30)
  })

  it("a missing reading's row gives way to the nearest reading, on either side", () => {
    expect(readingRowNear(withReadings, 20.5)?.x).toBe(20.25)
    expect(readingRowNear(withReadings, 5)?.x).toBe(10)
    expect(readingRowNear(withReadings, 99)?.x).toBe(40)
    expect(readingRowNear([], 1)).toBeUndefined()
  })
})

describe('team labels', () => {
  it('a unique name is the label', () => {
    expect([...labelsOf([{ id: 1, name: 'A' }, { id: 2, name: 'B' }]).values()]).toEqual(['A', 'B'])
  })

  it('shared names carry ids, and a made-up label never equals another team’s own name', () => {
    const labels = labelsOf([{ id: 191, name: 'Twin' }, { id: 2, name: 'Twin' }, { id: 5, name: 'Twin (2)' }])
    expect(new Set(labels.values()).size).toBe(3)
    expect(labels.get(191)).toBe('Twin (191)')
  })
})
