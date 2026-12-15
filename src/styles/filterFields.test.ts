import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Guards the rules that keep a filter label readable in every language (Fields, in
// base/_forms.scss; the component is src/ui/Fields.tsx). The rendered panels are
// measured in a real browser by scripts/filter-label-audit.browser.js; this makes
// sure the rules they depend on are not dropped or weakened.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const forms = read('./base/_forms.scss')
const start = forms.indexOf('// Fields —')
const end = forms.indexOf('// BS3 input-group look')
const fields = forms.slice(start, end)
const withoutComments = fields.replace(/\/\/.*$/gm, '')
// Everything inside the container query, and everything outside it.
const QUERY = '@container kl-fields (min-width: #{$fields-beside-from}) {'
const queryAt = withoutComments.indexOf(QUERY)
const beside = queryAt < 0 ? '' : withoutComments.slice(queryAt + QUERY.length, withoutComments.lastIndexOf('}'))
const stacked = queryAt < 0 ? withoutComments : withoutComments.slice(0, queryAt)
/** The body of the first rule for `selector` at the start of a line, nested rules included. */
const rule = (source: string, selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`(^|\\n)[ \\t]*${escaped}\\s*\\{`).exec(source)
  if (!m) throw new Error(`no rule for ${selector}`)
  const open = m.index + m[0].length
  let depth = 1
  let i = open
  for (; i < source.length && depth > 0; i++) {
    // Sass interpolation, #{...}, is not a block.
    if (source[i] === '{' && source[i - 1] !== '#') depth++
    else if (source[i] === '}') depth--
  }
  return source.slice(open, i - 1)
}
/** That body without the rules nested in it: the declarations of the selector itself. */
const own = (body: string) => {
  let out = ''
  let depth = 0
  for (const line of body.split('\n')) {
    if (depth === 0 && !line.includes('{')) out += line + '\n'
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length
  }
  return out
}
const em = (name: string) => {
  const m = fields.match(new RegExp(`\\$${name}:\\s*([\\d.]+)em;`))
  if (!m) throw new Error(`$${name} not found`)
  return Number(m[1])
}
const BASE_PX = 13 // body font size, main.scss

describe('filter fields: a label is laid out by its panel, not by the window', () => {
  it('finds the Fields rules', () => {
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    // The query is the last thing in the section, so everything after it is "beside".
    expect(queryAt).toBeGreaterThan(0)
    expect(withoutComments.slice(queryAt).trimEnd().endsWith('}')).toBe(true)
  })

  it('measures the panel itself', () => {
    expect(rule(stacked, '.kl-fields')).toMatch(/container-type:\s*inline-size;/)
    expect(rule(stacked, '.kl-fields')).toMatch(/container-name:\s*kl-fields;/)
    // A window breakpoint is what seated a label in a quarter of a 230px column.
    expect(withoutComments).not.toMatch(/@media/)
  })

  it('stacks label over control unless the panel is wide enough, so an old browser stacks too', () => {
    expect(own(rule(stacked, '.kl-fields-rows'))).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\);/)
    expect(stacked).not.toMatch(/fit-content/)
    expect(own(rule(beside, '.kl-fields-rows'))).toMatch(/grid-template-columns:\s*fit-content\(25%\) minmax\(0, 1fr\);/)
  })

  it('shares one label column between the rows, and through a wrapper', () => {
    for (const selector of ['.kl-field', '.kl-field-group']) {
      const body = own(rule(stacked, selector))
      expect(body).toMatch(/grid-column:\s*1 \/ -1;/)
      // The plain column first, for a browser without subgrid; then subgrid.
      expect(body).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\);\s*grid-template-columns:\s*subgrid;/)
    }
  })

  it('lets the longest word widen the label column: the label cell has no minimum of its own', () => {
    // fit-content() never goes below the cell's smallest size, which is its longest
    // word, unless the cell says it may be smaller. With min-width: 0 here the column
    // stayed a quarter of the panel and broke "Partnerorganisati|on" in two.
    expect(own(rule(stacked, '.kl-field-label'))).not.toMatch(/min-width/)
    expect(own(rule(beside, '.kl-field-label'))).not.toMatch(/min-width/)
    expect(rule(stacked, '.kl-field-name')).not.toMatch(/min-width/)
  })

  it('wraps a label between words and never cuts it off', () => {
    const label = own(rule(stacked, '.kl-field-label'))
    expect(label).toMatch(/overflow-wrap:\s*break-word;/)
    expect(label).not.toMatch(/overflow(-x)?:\s*(hidden|clip)|text-overflow|hyphens|white-space/)
    // overflow-wrap: anywhere would let the column shrink below a word.
    expect(withoutComments).not.toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('spaces the rows from the panel, not from each row', () => {
    expect(own(rule(stacked, '.kl-fields-rows'))).toMatch(/row-gap:\s*var\(--kl-field-gap\);/)
    expect(rule(stacked, '.kl-field')).not.toMatch(/margin/)
  })

  it('gives the note the next line rather than break a word of the label', () => {
    // The label line wraps, and what holds the label asks for no room up front (its
    // longest word is the least it takes), so the note stays beside it while that
    // word fits and drops under it when it does not.
    expect(own(rule(stacked, '.kl-field-label'))).toMatch(/flex-wrap:\s*wrap;/)
    expect(rule(stacked, '.kl-field-name')).toMatch(/flex:\s*1 1 0%;/)
    const note = rule(stacked, '.kl-field-label > .kl-field-note')
    expect(note).toMatch(/flex:\s*none;/)
    // The room it holds does not follow its words, so a dragged handle moves no row.
    expect(note).toMatch(/min-width:\s*7em;/)
    expect(note).not.toMatch(/white-space:\s*nowrap/)
  })

  it('drops a dropdown under its switch rather than squeeze its chosen value', () => {
    const pair = rule(stacked, '.kl-field-pair')
    expect(pair).toMatch(/flex-wrap:\s*wrap;/)
    expect(pair).toMatch(/>\s*\.kl-field-grow\s*\{\s*flex:\s*1 1 \$field-pair-min;\s*min-width:\s*0;/)
  })

  it('seats a label beside its control only from a width that holds the widest language', () => {
    // Measured in headless Chrome on the rendered panels, nine languages (analysis/filter-labels-2026-10-07):
    // the widest label column (Dutch "Terugbetalingsinterval", 144.2px) and the widest Any/All/None
    // switch (Dutch "een of meer", 107.2px), each rounded up.
    const WIDEST_WORD = 145
    const WIDEST_SWITCH = 108
    const COLUMN_GAP = Number(own(rule(beside, '.kl-fields-rows')).match(/column-gap:\s*(\d+)px/)![1])
    const PAIR_GAP = Number(own(rule(stacked, '.kl-field-pair')).match(/gap:\s*(\d+)px/)![1])
    const needed = WIDEST_WORD + COLUMN_GAP + WIDEST_SWITCH + PAIR_GAP + em('field-pair-min') * BASE_PX
    expect(em('fields-beside-from') * BASE_PX).toBeGreaterThanOrEqual(needed)
  })
})

describe('the criteria column on a phone', () => {
  const main = read('./main.scss')
  it('trims its right padding only beside the results, so a phone keeps the gutter and no control passes the screen edge', () => {
    const column = rule(main, '.row > .kl-search-criteria-col')
    expect(own(column)).not.toMatch(/padding/)
    expect(rule(column, '@media (min-width: 768px)')).toMatch(/padding-right:\s*5px;/)
    expect(read('../components/Search.tsx')).toContain('className="kl-search-criteria-col"')
  })
})
