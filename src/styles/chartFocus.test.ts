import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BAR_ROW_PX } from '../lib/lendingBreakdown'

// Paul, 2026-12-15: a click on a chart rang the whole plot "as if every element of
// the graph" were selected. The chart library (Recharts 3) gives each drawing layer
// tabindex="-1", so a click focuses the layer under the pointer and the browser draws
// its focus ring round all of it. jsdom draws no charts and has no focus rings, so
// this guards the style; the rings were measured in a real browser.

const main = readFileSync(fileURLToPath(new URL('./main.scss', import.meta.url)), 'utf8')

function block(selector: string): string {
  const start = main.indexOf(`${selector} {`)
  if (start < 0) return ''
  let depth = 0
  for (let i = main.indexOf('{', start); i < main.length; i++) {
    if (main[i] === '{') depth++
    if (main[i] === '}' && --depth === 0) return main.slice(start, i + 1)
  }
  return ''
}

describe('a click on a chart never rings the whole chart', () => {
  const charts = block('.recharts-wrapper')

  it('shows no ring on a drawing layer, which is never a keyboard target', () => {
    expect(charts).toMatch(/g\[tabindex='-1'\]:focus\s*\{\s*outline:\s*none;/)
  })

  it('shows no ring on the chart itself after a click, and keeps it for the keyboard', () => {
    expect(charts).toMatch(/\.recharts-surface:focus:not\(:focus-visible\)\s*\{\s*outline:\s*none;/)
    expect(charts).not.toMatch(/\.recharts-surface:focus-visible\s*\{\s*outline:\s*none/)
  })
})

describe('a chart’s bars (a partner’s sectors, Your Lending)', () => {
  const bars = block('.btn.kl-bar')

  it('ring the one bar reached by keyboard', () => {
    expect(bars).toMatch(/&:focus-visible\s*\{\s*outline:\s*2px solid var\(--kl-focus-ring\)/)
  })

  it('tint the bar pointed at and the bar whose action is open, never with a chosen fill', () => {
    expect(bars).toMatch(/&:hover,\s*&\[aria-expanded='true'\]\s*\{\s*background-color:\s*var\(--kl-green-light\);/)
    expect(bars).not.toMatch(/--kl-on-accent|\$flatly-primary/)
  })
})

describe('a chart’s bar rows', () => {
  it('are as high as the room a Your Lending chart holds for each bar while it loads', () => {
    expect(block('.kl-bar')).toMatch(new RegExp(`\\n\\s*height: ${BAR_ROW_PX}px;`))
  })
})
