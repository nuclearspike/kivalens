import { describe, it, expect } from 'vitest'
import { isAfter, isBefore } from './dateUtils'

describe('dateUtils', () => {
  it('isAfter / isBefore compare instants', () => {
    const earlier = new Date(2027, 0, 1)
    const later = new Date(2027, 0, 2)
    expect(isAfter(later, earlier)).toBe(true)
    expect(isBefore(earlier, later)).toBe(true)
    expect(isAfter(earlier, later)).toBe(false)
  })
})
