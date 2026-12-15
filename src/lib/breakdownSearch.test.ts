import { describe, expect, it } from 'vitest'
import { breakdownLookups, breakdownSearch } from './breakdownSearch'
import type { KivaLoan, Partner } from '../types'

const loan = (country: string, country_code: string) => ({ location: { country, country_code } }) as unknown as KivaLoan
const partner = (countries: Array<{ iso_code: string; region: string }>) => ({ countries }) as unknown as Partner

describe('the lookups a Your Lending bar’s search reads', () => {
  it('reads a country’s code from the loans that carry its name, then from the platform’s English names', () => {
    const lookups = breakdownLookups([loan('Kosovo', 'XK'), loan('Congo (DRC)', 'CD')], [])
    expect(lookups.countryCode('Kosovo')).toBe('XK')
    expect(lookups.countryCode('Congo (DRC)')).toBe('CD')
    // No loan names it today: a past loan's country still has its code.
    expect(lookups.countryCode('Bulgaria')).toBe('BG')
    expect(lookups.countryCode('Atlantis')).toBeUndefined()
  })

  it('puts a country in each region its partners list it in, every country once, in order', () => {
    const lookups = breakdownLookups([], [
      partner([{ iso_code: 'UG', region: 'Africa' }, { iso_code: 'KE', region: 'Africa' }]),
      partner([{ iso_code: 'KE', region: 'Africa' }, { iso_code: 'PE', region: 'South America' }]),
      partner([{ iso_code: '', region: 'Africa' }]),
    ])
    expect(lookups.regionCountries('Africa')).toEqual(['KE', 'UG'])
    expect(lookups.regionCountries('South America')).toEqual(['PE'])
    expect(lookups.regionCountries('Antarctica')).toEqual([])
  })
})

describe('the search a Your Lending bar opens', () => {
  const lookups = breakdownLookups([loan('Kenya', 'KE')], [partner([{ iso_code: 'KE', region: 'Africa' }])])
  const search = (sliceBy: Parameters<typeof breakdownSearch>[0], id: string, slice: string) => breakdownSearch(sliceBy, id, slice, lookups)

  it('matches the bar’s own kind, and nothing else', () => {
    expect(search('sector', '12', 'Food')).toEqual({ loan: { sector: 'Food' }, partner: {}, portfolio: {} })
    expect(search('activity', '169', 'Fruits & Vegetables')).toEqual({ loan: { activity: 'Fruits & Vegetables' }, partner: {}, portfolio: {} })
    expect(search('country', '2', 'Kenya')).toEqual({ loan: { country_code: 'KE' }, partner: {}, portfolio: {} })
    expect(search('region', 'Africa', 'Africa')).toEqual({ loan: { country_code: 'KE' }, partner: {}, portfolio: {} })
    expect(search('partner', '-1', '-1')).toEqual({ loan: {}, partner: { direct: 'direct' }, portfolio: {} })
    expect(search('partner', '655', 'Conserva')).toEqual({ loan: {}, partner: { direct: 'mfi', partners: '655' }, portfolio: {} })
  })

  it('reads a region Kiva names after its countries as those countries', () => {
    expect(search('region', 'Australia/New Zealand', 'Australia/New Zealand')).toEqual({ loan: { country_code: 'AU,NZ' }, partner: {}, portfolio: {} })
  })

  it('counts a loan by the gender of most of its borrowers, as the chart does', () => {
    expect(search('gender', 'female', 'Female')).toEqual({ loan: { percent_female_min: 51 }, partner: {}, portfolio: {} })
    expect(search('gender', 'male', 'Male')).toEqual({ loan: { percent_female_max: 49 }, partner: {}, portfolio: {} })
  })

  it('has none for a bar no search can single out', () => {
    expect(search('gender', 'unspecified', 'Unspecified')).toBeNull()
    expect(search('country', '999', 'Atlantis')).toBeNull()
    expect(search('region', 'Lemuria', 'Lemuria')).toBeNull()
    expect(search('region', 'Atlantis/Lemuria', 'Atlantis/Lemuria')).toBeNull()
    expect(search('partner', 'abc', 'abc')).toBeNull()
    expect(search('partner', '0', '0')).toBeNull()
    expect(search('sector', '12', '')).toBeNull()
  })
})
