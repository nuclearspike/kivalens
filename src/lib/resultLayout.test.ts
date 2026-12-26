import { describe, expect, it } from 'vitest'
import { cardHeight, defaultCard, maxCardHeight, minimumHeight, parseResultLayout, visibleDetails } from './resultLayout'

describe('result layout preferences', () => {
  it('uses the visit default only if there is no saved layout', () => {
    expect(parseResultLayout(null, 'basic')).toEqual({ mode: 'basic' })
    expect(parseResultLayout(null, 'detailed')).toEqual({ mode: 'detailed' })
    expect(parseResultLayout('{"mode":"detailed"}', 'basic')).toEqual({ mode: 'detailed' })
    expect(parseResultLayout('{"mode":"basic"}', 'detailed')).toEqual({ mode: 'basic' })
  })

  it('retains custom choices while another layout is active', () => {
    const saved = { mode: 'basic', custom: { ...defaultCard, columns: 2, height: 220 } }
    expect(parseResultLayout(JSON.stringify(saved))).toEqual(saved)
  })

  it('keeps the preferred order, discards duplicates and appends missing fields once', () => {
    const custom = { ...defaultCard, order: ['sector', 'removed', 'name', 'sector'], hidden: ['name', 'removed'] }
    const parsed = parseResultLayout(JSON.stringify({ mode: 'custom', custom })).custom!
    expect(parsed.order.slice(0, 2)).toEqual(['sector', 'name'])
    expect(parsed.order).toHaveLength(defaultCard.order.length)
    expect(visibleDetails(parsed)).not.toContain('name')
    expect(parsed.hidden).toEqual(['name'])
  })

  it.each([{ height: -1 }, { columns: 3 }, { hidden: defaultCard.order }, { photo: 'bad' }])(
    'rejects unusable cards before the list measures them', patch => {
      expect(() => parseResultLayout(JSON.stringify({ mode: 'custom', custom: { ...defaultCard, ...patch } }))).toThrow()
    },
  )

  it('reserves room for added details and restores a shorter preferred height when they disappear', () => {
    const full = { ...defaultCard, photo: 'top' as const, hidden: [] }
    expect(cardHeight(full)).toBeGreaterThan(defaultCard.height)
    expect(cardHeight(full)).toBeLessThanOrEqual(maxCardHeight)
    expect(minimumHeight(full)).toBe(cardHeight(full))
    expect(cardHeight(defaultCard)).toBe(defaultCard.height)
  })
})
