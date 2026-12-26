import { describe, expect, it } from 'vitest'
import { cardHeight, defaultCard, deleteDesign, maxCardHeight, nameInUse, nextName, saveDesign, minimumHeight, parseResultLayout, visibleDetails } from './resultLayout'

describe('result layout preferences', () => {
  it('uses the browser default only if there is no saved layout', () => {
    expect(parseResultLayout(null, 'basic', 'Mine')).toEqual({ mode: 'basic', layouts: [] })
    expect(parseResultLayout(null, 'detailed', 'Mine')).toEqual({ mode: 'detailed', layouts: [] })
    expect(parseResultLayout('{"mode":"detailed"}', 'basic', 'Mine')).toEqual({ mode: 'detailed', layouts: [] })
    expect(parseResultLayout('{"mode":"basic"}', 'detailed', 'Mine')).toEqual({ mode: 'basic', layouts: [] })
  })

  it('retains custom choices while another layout is active', () => {
    const saved = { mode: 'basic', custom: { ...defaultCard, columns: 2, height: 220 } }
    const parsed = parseResultLayout(JSON.stringify(saved), 'basic', 'Mine')
    expect(parsed).toEqual({ mode: 'basic', layouts: [{ name: 'Mine', card: saved.custom }], selected: 'Mine' })
    expect(parseResultLayout(JSON.stringify(parsed), 'detailed', 'Other')).toEqual(parsed)
  })

  it('keeps the preferred order, discards duplicates and appends missing fields once', () => {
    const custom = { ...defaultCard, order: ['sector', 'removed', 'name', 'sector'], hidden: ['name', 'removed'] }
    const parsed = parseResultLayout(JSON.stringify({ mode: 'custom', custom }), 'basic', 'Mine').layouts[0].card
    expect(parsed.order.slice(0, 2)).toEqual(['sector', 'name'])
    expect(parsed.order).toHaveLength(defaultCard.order.length)
    expect(visibleDetails(parsed)).not.toContain('name')
    expect(parsed.hidden).toEqual(['name'])
  })

  it.each([{ height: -1 }, { columns: 3 }, { hidden: defaultCard.order }, { photo: 'bad' }])(
    'rejects unusable cards before the list measures them', patch => {
      expect(() => parseResultLayout(JSON.stringify({ mode: 'custom', custom: { ...defaultCard, ...patch } }), 'basic', 'Mine')).toThrow()
    },
  )

  it('copies, renames and deletes individual layouts without disturbing the others', () => {
    const original = saveDesign([], { name: ' Café ', card: defaultCard })
    const copy = saveDesign(original.layouts, { name: 'Photos', card: { ...defaultCard, photo: 'cover' } })
    expect(nameInUse(copy.layouts, ' CAFE\u0301 ')).toBe(true)
    expect(nextName(copy.layouts, 'Photos')).toBe('Photos 2')
    expect(() => saveDesign(copy.layouts, { name: 'Photos', card: defaultCard }, 'Café')).toThrow()
    const renamed = saveDesign(copy.layouts, { name: 'New', card: defaultCard }, 'Café')
    expect(renamed.layouts.map(item => item.name)).toEqual(['New', 'Photos'])
    expect(parseResultLayout(JSON.stringify(renamed), 'basic', 'Mine')).toEqual(renamed)
    const remaining = deleteDesign(renamed, 'New')
    expect(remaining.selected).toBe('Photos')
    expect(remaining.layouts[0].card.photo).toBe('cover')
    expect(deleteDesign(remaining, 'Photos')).toEqual({ mode: 'detailed', layouts: [] })
    expect(deleteDesign({ ...remaining, mode: 'basic' }, 'Photos').mode).toBe('basic')
  })

  it('reserves room for added details and restores a shorter preferred height when they disappear', () => {
    const full = { ...defaultCard, photo: 'top' as const, hidden: [] }
    expect(cardHeight(full)).toBeGreaterThan(defaultCard.height)
    expect(cardHeight(full)).toBeLessThanOrEqual(maxCardHeight)
    expect(minimumHeight(full)).toBe(cardHeight(full))
    expect(cardHeight(defaultCard)).toBe(defaultCard.height)
  })
})
