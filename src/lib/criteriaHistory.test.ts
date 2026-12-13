import { describe, expect, it } from 'vitest'
import type { Criteria } from '../types'
import {
  COALESCE_MS,
  EMPTY_HISTORY,
  MAX_ENTRIES,
  changedPaths,
  criteriaKey,
  recordChange,
  recordStart,
  restoreEntry,
  type HistoryState,
} from './criteriaHistory'

/**
 * Paul, 2026-09-25: "if someone is typing 'j' 'a' 'n' 'e' our search is so fast
 * that we wouldn't want to have separate entries for each of those. each new one
 * replaces the previous so long as the text is building on it. if they delete
 * back to 'j' and then add 'jen' there would be a 'jane' entry and a 'jen' entry
 * without any in-between".
 */

const crit = (loan: Record<string, unknown> = {}, partner: Record<string, unknown> = {}): Criteria =>
  ({ loan, partner, portfolio: {} }) as Criteria

/** Plays a sequence of searches through the recorder, one second apart unless told otherwise. */
function play(steps: Array<Criteria | [Criteria, number]>, start: HistoryState = EMPTY_HISTORY, t0 = 1_000_000) {
  let state = start
  let previous: Criteria = crit()
  let now = t0
  for (const step of steps) {
    const [next, gap] = Array.isArray(step) ? step : [step, 1000]
    now += gap
    state = recordChange(state, previous, next, now)
    previous = next
  }
  return state
}

const names = (state: HistoryState) => state.entries.map((e) => (e.criteria.loan as Record<string, unknown>).name ?? '')

describe('typing a name', () => {
  it('is one entry while the text grows', () => {
    const state = play(['j', 'ja', 'jan', 'jane'].map((name) => crit({ name })))
    expect(names(state)).toEqual(['jane'])
  })

  it('records nothing while deleting, and a new entry when typing again: jane, then jen, nothing between', () => {
    const state = play(['j', 'ja', 'jan', 'jane', 'jan', 'ja', 'j', 'je', 'jen'].map((name) => crit({ name })))
    expect(names(state)).toEqual(['jen', 'jane'])
  })

  it('replaces its entry however long the pause, while the text builds on it', () => {
    const state = play([crit({ name: 'jane' }), [crit({ name: 'jane d' }), 10 * 60_000], crit({ name: 'jane doe' })])
    expect(names(state)).toEqual(['jane doe'])
  })

  it('starts a new entry for text that does not build on the last (a paste over it)', () => {
    const state = play([crit({ name: 'jane' }), crit({ name: 'maria' })])
    expect(names(state)).toEqual(['maria', 'jane'])
  })

  it('starts a new entry for the same text after another control was changed', () => {
    const state = play([crit({ name: 'jane' }), crit({ name: 'jane', sector: 'Food' }), crit({ name: 'jane doe', sector: 'Food' })])
    expect(state.entries).toHaveLength(3)
  })

  it('treats Use the same way as Name', () => {
    const state = play(['f', 'fa', 'far', 'farm'].map((use) => crit({ use })))
    expect(state.entries).toHaveLength(1)
  })
})

describe('other controls', () => {
  it('make one entry of one gesture: a slider dragged', () => {
    const drag = [100, 200, 300, 450].map((min) => [crit({ loan_amount_min: min }), 50] as [Criteria, number])
    expect(play(drag).entries).toHaveLength(1)
  })

  it('make separate entries when changed again after a pause', () => {
    const state = play([crit({ loan_amount_min: 100 }), [crit({ loan_amount_min: 500 }), COALESCE_MS + 1]])
    expect(state.entries).toHaveLength(2)
  })

  it('never merge a change to one control into a change to another', () => {
    const state = play([[crit({ sector: 'Food' }), 50], [crit({ sector: 'Food', country_code: 'KE' }), 50]])
    expect(state.entries).toHaveLength(2)
  })

  it('always record a change to several things at once as its own entry (a saved search, Reset, a link)', () => {
    const state = play([[crit({ sector: 'Food' }), 50], [crit({ sector: 'Retail', country_code: 'KE' }), 50]])
    expect(state.entries).toHaveLength(2)
  })
})

describe('the list', () => {
  it('holds each search once: coming back to one moves it to the top', () => {
    const food = crit({ sector: 'Food' })
    const retail = crit({ sector: 'Retail' })
    const state = play([food, [retail, COALESCE_MS + 1], [food, COALESCE_MS + 1]])
    expect(state.entries.map((e) => (e.criteria.loan as Record<string, unknown>).sector)).toEqual(['Food', 'Retail'])
  })

  it('keeps the newest fifty', () => {
    const steps = Array.from({ length: 60 }, (_, i) => [crit({ loan_amount_min: i + 1 }), COALESCE_MS + 1] as [Criteria, number])
    const state = play(steps)
    expect(state.entries).toHaveLength(MAX_ENTRIES)
    expect((state.entries[0].criteria.loan as Record<string, unknown>).loan_amount_min).toBe(60)
  })

  it('starts with the search the lender arrived with, so there is a way back to it', () => {
    const start = recordStart(EMPTY_HISTORY, crit({ sector: 'Food' }), 1)
    expect(start.entries).toHaveLength(1)
    expect(recordStart(start, crit({ sector: 'Food' }), 2)).toBe(start)
  })

  it('makes a search it goes back to the newest, dated now', () => {
    const state = play([crit({ sector: 'Food' }), [crit({ sector: 'Retail' }), COALESCE_MS + 1]])
    const older = state.entries[1]
    const restored = restoreEntry(state, older.id, 9_999_999)
    expect(restored.entries[0]).toMatchObject({ id: older.id, at: 9_999_999 })
    expect(restored.entries).toHaveLength(2)
    // And applying it adds nothing: the top already is that search.
    expect(recordChange(restored, state.entries[0].criteria, older.criteria, 10_000_000).entries).toEqual(restored.entries)
  })

  it('takes a search with its mode unset and the same search with the mode written in as one', () => {
    // A first visit: the store starts with no mode and then writes Both in (withPartnerMode).
    const start = recordStart(EMPTY_HISTORY, crit({}, {}), 1)
    const state = recordChange(start, crit({}, {}), crit({}, { direct: 'both' }), 2)
    expect(state.entries).toHaveLength(1)
    // A partner filter with no mode is MFI Only, not Both: those stay two searches.
    const withPartner = recordStart(EMPTY_HISTORY, crit({}, { partners: '246' }), 1)
    expect(recordChange(withPartner, crit({}, { partners: '246' }), crit({}, { direct: 'both', partners: '246' }), 2).entries).toHaveLength(2)
  })

  it('goes back to a search as it runs, recorded that way, and keeps it listed once', () => {
    // Recorded in Both with a partner filter; it runs in MFI Only (inSavedSearchMode).
    const recorded = crit({ sector: 'Food' }, { direct: 'both', partners: '246' })
    const runsAs = crit({ sector: 'Food' }, { direct: 'mfi', partners: '246' })
    const state = play([recorded, [crit({ sector: 'Retail' }), COALESCE_MS + 1], [runsAs, COALESCE_MS + 1], [crit({ sector: 'Arts' }), COALESCE_MS + 1]])
    expect(state.entries).toHaveLength(4)
    const old = state.entries[3]
    const restored = restoreEntry(state, old.id, 9_999_999, runsAs)
    expect(restored.entries[0]).toMatchObject({ id: old.id, at: 9_999_999, criteria: runsAs })
    // The MFI copy already listed goes: each search once.
    expect(restored.entries.map((e) => [(e.criteria.loan as Record<string, unknown>).sector, (e.criteria.partner as Record<string, unknown>).direct])).toEqual([
      ['Food', 'mfi'],
      ['Arts', undefined],
      ['Retail', undefined],
    ])
    // And applying it adds nothing: the top already is that search as it runs.
    expect(recordChange(restored, state.entries[0].criteria, runsAs, 10_000_000).entries).toEqual(restored.entries)
  })
})

describe('what counts as a change', () => {
  it('is what a search sets, not how it is written down', () => {
    expect(criteriaKey(crit({ sector: 'Food', name: '' }, { region: undefined }))).toBe(criteriaKey(crit({ sector: 'Food' })))
    expect(criteriaKey({ portfolio: {}, partner: {}, loan: { b: 1, a: 2 } } as unknown as Criteria)).toBe(criteriaKey(crit({ a: 2, b: 1 })))
    expect(changedPaths(crit({ sector: 'Food' }), crit({ sector: 'Food', name: '' }))).toEqual([])
    expect(changedPaths(crit({ sector: 'Food' }), crit({ sector: 'Retail' }, { partners: '5' }))).toEqual(['loan.sector', 'partner.partners'])
    expect(criteriaKey(crit({ use: ';,', use_all_any_none: 'none' }))).toBe(criteriaKey(crit({})))
    expect(criteriaKey(crit({ name: 'ana maria', name_all_any_none: 'all' }))).toBe(criteriaKey(crit({ name: 'ana maria' })))
    expect(criteriaKey(crit({ name: 'ana maria', name_all_any_none: 'retired' }))).toBe(criteriaKey(crit({ name: 'ana maria' })))
    expect(criteriaKey(crit({ name: 'ana maria', name_all_any_none: 'any' }))).not.toBe(criteriaKey(crit({ name: 'ana maria' })))
  })
})

describe('History tells searches apart as the filter does', () => {
  it('keeps a number in digits, so a partner given as 1e21 is not the text "1e+21"', () => {
    // Codex round 3 on 12945252: [1e21] (partner 1e21) and ["1e+21"] (partner 1) had one key,
    // so History kept one entry for two searches that matched different loans.
    const mfi = (partners: unknown) => crit({}, { direct: 'mfi', partners })
    expect(criteriaKey(mfi([1e21]))).not.toBe(criteriaKey(mfi(['1e+21'])))
    expect(changedPaths(mfi([1e21]), mfi(['1e+21']))).toEqual(['partner.partners'])
    expect(criteriaKey(mfi(1e21))).not.toBe(criteriaKey(mfi('1e+21')))
    // The same id however it is written is the same search.
    expect(criteriaKey(mfi([1e21]))).toBe(criteriaKey(mfi(['1000000000000000000000'])))
    expect(criteriaKey(mfi(1e21))).toBe(criteriaKey(mfi('1000000000000000000000')))
  })

  it('reads an object nested however deep without overflowing the stack', () => {
    // An imported search can hold any JSON, and JSON.parse reads objects nested far deeper than
    // a recursive walk can follow.
    const deep = (leaf: number) => JSON.parse('{"a":'.repeat(100_000) + leaf + '}'.repeat(100_000))
    // A cap per group is an object the filter reads, so History walks it.
    const search = (leaf: number) => crit({ limit_to: deep(leaf) })
    expect(criteriaKey(search(1))).toBe(criteriaKey(search(1)))
    expect(criteriaKey(search(1))).not.toBe(criteriaKey(search(2)))
  })

  it('reads a list nested however deep without overflowing the stack', () => {
    let nested: unknown = 10
    for (let i = 0; i < 100_000; i++) nested = [nested]
    expect(criteriaKey(crit({}, { direct: 'mfi', partners: nested }))).toBe(criteriaKey(crit({}, { direct: 'mfi', partners: [10] })))
  })
})

describe('History reads a list as the filter does (Codex round 4)', () => {
  it('leaves out an entry String() refuses, rather than read the list inside it', () => {
    // [[{toString: null}, "Agriculture"]] matches no sector on the page (String() refuses the
    // nested list, and the filter leaves it out), so it is not the search ["Agriculture"].
    const refused = crit({ sector: [[{ toString: null }, 'Agriculture']] })
    expect(criteriaKey(refused)).not.toBe(criteriaKey(crit({ sector: ['Agriculture'] })))
    expect(criteriaKey(refused)).toBe(criteriaKey(crit({})))
    // A nested list String() reads is the text it joins to, as the filter reads it.
    expect(criteriaKey(crit({ sector: [['Agriculture', 'Food']] }))).toBe(criteriaKey(crit({ sector: 'Agriculture,Food' })))
  })

  it('reads a list nested too deeply for String() as no list', () => {
    let nested: unknown = 'Agriculture'
    for (let i = 0; i < 100_000; i++) nested = [nested]
    expect(criteriaKey(crit({ sector: [nested] }))).toBe(criteriaKey(crit({})))
    expect(criteriaKey(crit({ sector: [nested, 'Food'] }))).toBe(criteriaKey(crit({ sector: 'Food' })))
  })
})

describe('History reads an object as the filter does (round 5 review)', () => {
  it('reads an object in a list, a range or a name as unset', () => {
    // The filter reads none of these as a value (listEntries, rangeBound, searchTerms), so two
    // searches that differ only there run the same, and are one entry.
    for (const field of ['sector', 'loan_amount_min', 'name']) {
      expect([field, criteriaKey(crit({ [field]: { a: 1 } }))]).toEqual([field, criteriaKey(crit({ [field]: { b: 2 } }))])
      expect([field, criteriaKey(crit({ [field]: { a: 1 } }))]).toEqual([field, criteriaKey(crit({}))])
    }
    expect(criteriaKey(crit({}, { direct: 'mfi', region: { a: 1 } }))).toBe(criteriaKey(crit({}, { direct: 'mfi' })))
  })

  it('still tells apart a cap per group and a balancer by what they set', () => {
    const cap = (limit_by: string) => crit({ limit_to: { enabled: true, count: 1, limit_by } })
    expect(criteriaKey(cap('Country'))).not.toBe(criteriaKey(cap('Sector')))
    const balanced = (percent: number) => ({ ...crit(), portfolio: { pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent } } }) as Criteria
    expect(criteriaKey(balanced(0))).not.toBe(criteriaKey(balanced(5)))
  })
})

describe("History reads a list's mode as the filter applies it (Codex round 5)", () => {
  it('tells apart a list under a mode the filter does not know, which applies no list, and the list alone', () => {
    // The filter finds every loan for the first and only Agriculture loans for the second.
    const unknownMode = crit({ sector: 'Agriculture', sector_all_any_none: { retired: true } })
    expect(criteriaKey(unknownMode)).not.toBe(criteriaKey(crit({ sector: 'Agriculture' })))
    // Any mode the filter does not know is the same, whatever it holds.
    expect(criteriaKey(unknownMode)).toBe(criteriaKey(crit({ sector: 'Agriculture', sector_all_any_none: 'retired' })))
  })

  it('reads a mode left out and its default written out as one search', () => {
    expect(criteriaKey(crit({ sector: 'Agriculture', sector_all_any_none: 'any' }))).toBe(criteriaKey(crit({ sector: 'Agriculture' })))
    expect(criteriaKey(crit({ sector: 'Agriculture', sector_all_any_none: 'all' }))).not.toBe(criteriaKey(crit({ sector: 'Agriculture' })))
    expect(criteriaKey(crit({}, { direct: 'mfi', region: 'af', region_all_any_none: 'none' }))).not.toBe(criteriaKey(crit({}, { direct: 'mfi', region: 'af' })))
  })

  it('reads as a mode only the mode key of a list, in its group, as the filter does', () => {
    // A key the filter reads as no mode is kept as written, as History keeps any other value.
    expect(criteriaKey(crit({ sector: 'Agriculture', fake_all_any_none: 'any' }))).not.toBe(criteriaKey(crit({ sector: 'Agriculture' })))
    expect(criteriaKey(crit({}, { direct: 'mfi', sector: 'Retail', sector_all_any_none: 'any' }))).not.toBe(criteriaKey(crit({}, { direct: 'mfi', sector: 'Retail' })))
  })

  it('reads a mode with no list to apply it to as unset, as the filter applies nothing', () => {
    expect(criteriaKey(crit({ sector: 'Agriculture', tags_all_any_none: 'none' }))).toBe(criteriaKey(crit({ sector: 'Agriculture' })))
    expect(criteriaKey(crit({ sector_all_any_none: 'all', sector: '' }))).toBe(criteriaKey(crit({})))
    expect(criteriaKey(crit({}, { direct: 'mfi', partners_all_any_none: 'none', partners: 'x' }))).toBe(criteriaKey(crit({}, { direct: 'mfi' })))
    expect(criteriaKey(crit({}, { direct: 'mfi', partners_all_any_none: 'none', partners: [12] }))).not.toBe(criteriaKey(crit({}, { direct: 'mfi', partners: [12] })))
  })
})
