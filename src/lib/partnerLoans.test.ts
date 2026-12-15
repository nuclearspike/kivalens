import { describe, expect, it } from 'vitest'
import { countBySector, partnerLoansSearch } from './partnerLoans'
import { freshThen } from './freshCriteria'
import type { KivaLoan } from '../types'

const loan = (sector: unknown) => ({ sector }) as unknown as KivaLoan

describe('partnerLoansSearch', () => {
  it('is the partner in MFI Only, and Reset under it leaves nothing else set', () => {
    expect(freshThen(partnerLoansSearch(655))).toEqual({
      loan: { name: '', use: '' },
      partner: { direct: 'mfi', partners: '655' },
      portfolio: freshThen().portfolio,
    })
  })

  it('adds the sector a bar names, as the sector filter reads it', () => {
    expect(freshThen(partnerLoansSearch(655, 'Services')).loan).toEqual({ name: '', use: '', sector: 'Services' })
  })
})

describe('countBySector', () => {
  it('counts each sector once, most first, ties by name', () => {
    const rows = countBySector(['Retail', 'Food', 'Services', 'Food', 'Agriculture', 'Retail', 'Food'].map(loan))
    expect(rows).toEqual([
      { sector: 'Food', count: 3 },
      { sector: 'Retail', count: 2 },
      { sector: 'Agriculture', count: 1 },
      { sector: 'Services', count: 1 },
    ])
  })

  it('puts a loan without a sector in its own row, which no sector search finds', () => {
    expect(countBySector([loan(undefined), loan(null), loan('Food')])).toEqual([
      { sector: '', count: 2 },
      { sector: 'Food', count: 1 },
    ])
  })

  it('names an object-prototype word like any other sector', () => {
    expect(countBySector([loan('constructor'), loan('constructor')])).toEqual([{ sector: 'constructor', count: 2 }])
  })
})
