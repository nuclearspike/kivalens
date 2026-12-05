/**
 * The Stats tab's breakdowns, built from what Kiva really answers for a lender's
 * portfolio (src/test/fixtures/upstream/kiva-supergraph-*.json), read through the
 * same KivaLoans.loadBalancerData the page uses.
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createKivaLoans, type Loans } from '../api/kiva'
import { recorded, recordedResponse } from '../test/upstream'
import { translate, translateData, type Locale } from '../i18n'
import en from '../i18n/locales/en'
import de from '../i18n/locales/de'
import { BREAKDOWN_ROWS, DIRECT_PARTNER_ID, FIRST_SHAPES, LENDING_BREAKDOWNS, expectedShape, lendingBreakdown, rememberShape } from './lendingBreakdown'

let kl: Loans
let originalFetch: typeof globalThis.fetch

beforeEach(() => {
  originalFetch = globalThis.fetch
  kl = createKivaLoans()
  kl.lenderId = 'somelender'
})
afterEach(() => {
  kl.kill()
  globalThis.fetch = originalFetch
})

/** The lender's slices for one breakdown, as the page reads them from Kiva's recorded answer. */
async function portfolio(sliceBy: string) {
  const fixture = sliceBy === 'partner' ? 'kiva-supergraph-partner-all.json' : `kiva-supergraph-${sliceBy}-all.json`
  globalThis.fetch = vi.fn(async () => recordedResponse(fixture)) as unknown as typeof fetch
  return (await kl.loadBalancerData(sliceBy, 'all')).slices
}

const catalogs: Partial<Record<Locale, Record<string, string>>> = { de }
const namesIn = (locale: Locale) => ({
  data: (english: string) => translateData(locale, english, catalogs[locale]),
  direct: translate(locale, 'direct_loans_no_partner', {}, catalogs[locale]),
})

/** Every name Kiva's recorded answer can give a slice of this kind, not only the ones this lender has. */
const kivaNames = (fixture: string) => Object.values(JSON.parse(recorded(fixture).body!).lookup as Record<string, string | null>)

describe('the Stats tab’s six breakdowns', () => {
  it('are laid out sector, country, activity, then region, gender, partner', () => {
    expect(LENDING_BREAKDOWNS).toEqual(['sector', 'country', 'activity', 'region', 'gender', 'partner'])
  })

  it('count each loan once in every chart, so region, gender and activity all add up to the same loans', async () => {
    const totals = []
    for (const sliceBy of ['activity', 'region', 'gender']) totals.push((await portfolio(sliceBy)).reduce((sum, s) => sum + s.value, 0))
    expect(totals[0]).toBeGreaterThan(0)
    expect(new Set(totals).size).toBe(1)
  })
})

describe('by gender', () => {
  it('shows Kiva’s three buckets as Kiva counts them: a group split evenly stays Unspecified', async () => {
    const { rows, sliceCount } = lendingBreakdown('gender', await portfolio('gender'), namesIn('en'))
    // Kiva counts a mixed group under the gender of most of its borrowers; one with as many
    // women as men is "unspecified" (checked against all 3,897 of the recorded lender's loans,
    // whose 26 even splits are exactly its 26 unspecified). The chart must not fold those
    // into Female the way a "50% or more women" rule would.
    expect(rows.map((r) => [r.id, r.name, r.value])).toEqual([
      ['female', 'Female', 3021],
      ['male', 'Male', 850],
      ['unspecified', 'Unspecified', 26],
    ])
    expect(sliceCount).toBe(3)
  })

  it('names every gender Kiva can send in the lender’s language', async () => {
    const { rows } = lendingBreakdown('gender', await portfolio('gender'), namesIn('de'))
    expect(rows.map((r) => r.name)).toEqual(['Weiblich', 'Männlich', 'Nicht angegeben'])
    const english = new Set(Object.values(en))
    expect(kivaNames('kiva-supergraph-gender-all.json').filter((name) => !english.has(name!))).toEqual([])
  })
})

describe('by region', () => {
  it('names the lender’s regions in their language, largest first', async () => {
    const { rows, sliceCount } = lendingBreakdown('region', await portfolio('region'), namesIn('de'))
    expect(rows.map((r) => r.name)).toEqual(['Südamerika', 'Afrika', 'Nordamerika', 'Asien', 'Mittelamerika', 'Naher Osten', 'Osteuropa', 'Ozeanien'])
    expect(sliceCount).toBe(rows.length)
  })

  it('can name every region Kiva lists, including ones this lender has no loans in', () => {
    const regions = kivaNames('kiva-supergraph-region-all.json')
    expect(regions).toContain('Australia/New Zealand')
    const english = new Set(Object.values(en))
    expect(regions.filter((name) => !english.has(name!))).toEqual([])
    expect(translateData('de', 'Australia/New Zealand', de)).toBe('Australien/Neuseeland')
  })
})

describe('by partner', () => {
  it('names a lender’s loans without a field partner as Direct loans, never Kiva’s "-1"', async () => {
    const slices = await portfolio('partner')
    expect(slices.find((s) => String(s.id) === DIRECT_PARTNER_ID)?.name).toBe('-1')
    const { rows } = lendingBreakdown('partner', slices, namesIn('en'))
    const direct = rows.find((r) => r.id === DIRECT_PARTNER_ID)
    expect(direct).toMatchObject({ name: en.direct_loans_no_partner, value: 456 })
    expect(rows.map((r) => r.name)).not.toContain('-1')
  })

  it('keeps each partner’s name exactly as Kiva gives it, in every language', async () => {
    const slices = await portfolio('partner')
    const lookup = JSON.parse(recorded('kiva-supergraph-partner-all.json').body!).lookup as Record<string, string | null>
    const { rows } = lendingBreakdown('partner', slices, namesIn('de'))
    for (const row of rows.filter((r) => r.id !== DIRECT_PARTNER_ID)) expect(row.name).toBe(lookup[row.id])
    expect(rows.find((r) => r.id === DIRECT_PARTNER_ID)?.name).toBe(de.direct_loans_no_partner)
  })
})

describe('a breakdown with more slices than a chart has bars', () => {
  it('keeps the largest, largest first, and says how many there were', async () => {
    const slices = await portfolio('activity')
    const { rows, sliceCount } = lendingBreakdown('activity', slices, namesIn('en'))
    expect(slices.length).toBeGreaterThan(BREAKDOWN_ROWS)
    expect(sliceCount).toBe(slices.length)
    expect(rows).toHaveLength(BREAKDOWN_ROWS)
    const values = rows.map((r) => r.value)
    expect(values).toEqual([...values].sort((a, b) => b - a))
    expect(values[0]).toBe(Math.max(...slices.map((s) => s.value)))
    expect(Math.min(...values)).toBeGreaterThanOrEqual([...slices.map((s) => s.value)].sort((a, b) => b - a)[BREAKDOWN_ROWS - 1])
  })
})

describe('the shapes remembered for the next visit', () => {
  beforeEach(() => localStorage.clear())

  it('are written afresh over anything unreadable stored under their key', () => {
    for (const stored of ['not json', '[1,2]', 'null', '"text"']) {
      localStorage.setItem('kl_your_lending_shapes', stored)
      expect(expectedShape('gender')).toEqual(FIRST_SHAPES.gender)
      rememberShape('gender', { rows: 2, cut: false })
      expect(expectedShape('gender'), stored).toEqual({ rows: 2, cut: false })
    }
  })

  it('keep the other charts’ shapes when one is written', () => {
    rememberShape('region', { rows: 8, cut: false })
    rememberShape('gender', { rows: 3, cut: false })
    expect(expectedShape('region')).toEqual({ rows: 8, cut: false })
  })
})
