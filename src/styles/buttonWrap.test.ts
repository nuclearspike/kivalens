import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// A button's label stays on one line, so a long translation in a narrow place runs
// out of the button. Found 2026-10-07 while checking the filter labels in German and
// Dutch: "Gespeicherte Suchen" was cut off at the criteria column's edge (in Dutch at
// 768px the Saved Searches button was out of sight altogether), "Kriterien ausblenden"
// and "Mehrfach hinzufügen" were cut in the results column. Those buttons wrap now.
// The browser audit measures the rendered labels in the panels and their action rows.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const block = (source: string, selector: string) => {
  const at = source.search(new RegExp(`(^|\\n)${selector.replace(/[.]/g, '\\.')}\\s*\\{`))
  if (at < 0) throw new Error(`no rule for ${selector}`)
  const open = source.indexOf('{', at)
  let depth = 1
  let i = open + 1
  for (; i < source.length && depth > 0; i++) depth += source[i] === '{' ? 1 : source[i] === '}' ? -1 : 0
  return source.slice(open + 1, i - 1)
}

describe('a button that may be held by something narrow wraps its label', () => {
  it('.btn-wrap lets the label take more lines and keeps the button inside its holder', () => {
    const rule = block(read('./base/_buttons.scss'), '.btn-wrap')
    expect(rule).toMatch(/white-space:\s*normal;/)
    expect(rule).toMatch(/max-width:\s*100%;/)
  })

  it('the row of Reset, History and Saved Searches wraps, and Saved Searches wraps its own label', () => {
    const switcher = block(read('./main.scss'), '.kl-search-switcher')
    expect(switcher).toMatch(/flex-wrap:\s*wrap;/)
    // A basis, so it takes the next line when the row has no room, instead of shrinking to nothing.
    expect(switcher).toMatch(/align-items:\s*stretch;/)
    expect(switcher).toMatch(/> \.dropdown\s*\{\s*display:\s*flex;\s*flex:\s*1 1 max-content;\s*min-width:\s*0;/)
    expect(read('../components/Criteria.tsx')).toMatch(/<Dropdown\.Toggle size="sm" id="saved-search-dropdown" className="btn-wrap"/)
  })

  it('Hide Criteria and Bulk Add, two halves of the results column, wrap', () => {
    const header = read('../components/ResultsHeader.tsx')
    expect(header.match(/className="w-50 btn-wrap"/g)).toHaveLength(2)
  })
})
