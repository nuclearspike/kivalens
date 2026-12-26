// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { CriteriaTabs } from './CriteriaTabs'
import { Component as PartnersRoute } from './Partners'
import KLSelect from './KLSelect'

/**
 * 2026-10-06, the Partners page in German in an 800px window: "Risikobewertung
 * (Sterne)" and "Portfoliorendite (%)" ran under their sliders and the Status chip
 * was squeezed to a sliver. Each row gave its label a quarter of the row from 768px
 * of WINDOW up (Col md={3}), while the filter column is itself a third of the window:
 * 35px for the label. Search's criteria tabs were built the same way.
 *
 * Every row of both pages is now a Field of one Fields panel (src/ui/Fields.tsx),
 * which is laid out by the panel's own width. jsdom draws nothing, so this file
 * holds the structure the layout depends on; the layout itself is measured in a
 * real browser by scripts/filter-label-audit.browser.js, in nine languages
 * (analysis/filter-labels-2026-10-07).
 */

afterEach(cleanup)

const filterLabels = (root: Element) => [...root.querySelectorAll('label.form-label, .form-check > label')]

/** Each label is the label cell of a field, and that field is a row of a panel. */
function expectFields(root: Element, atLeast: number) {
  const labels = filterLabels(root).filter((label) => !label.closest('.kl-field-control'))
  expect(labels.length).toBeGreaterThanOrEqual(atLeast)
  for (const label of labels) {
    const cell = label.closest('.kl-field-label')
    expect(cell, `"${label.textContent}" is not in a field's label cell`).not.toBeNull()
    expect(label.closest('.kl-field-name')?.parentElement).toBe(cell)
    const field = cell!.parentElement!
    expect(field).toHaveClass('kl-field')
    expect(field.querySelector(':scope > .kl-field-control')).not.toBeNull()
    // Whatever stands between the field and its panel passes the panel's columns on,
    // or the field would lose the label column its neighbours share.
    let up = field.parentElement!
    while (!up.classList.contains('kl-fields-rows')) {
      expect(
        up.classList.contains('kl-field-group') || up.classList.contains('kl-unavailable-host'),
        `"${label.textContent}" sits inside <${up.tagName.toLowerCase()} class="${up.className}">, which does not pass the columns on`,
      ).toBe(true)
      up = up.parentElement!
    }
    // The rows are laid out by a panel that measures itself.
    expect(up.closest('.kl-fields'), `"${label.textContent}" is in rows that no panel measures`).not.toBeNull()
  }
  // No label column sized from the window is left inside the panel.
  expect(root.querySelector('[class*="col-md-"], [class*="col-sm-"], [class*="col-lg-"]')).toBeNull()
  return labels
}

describe('the Partners page filters', () => {
  const renderPartners = () =>
    render(
      <I18nProvider>
        <MemoryRouter initialEntries={['/partners']}>
          <Routes>
            <Route path="/partners" element={<PartnersRoute />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>,
    )
  const filterColumn = () => document.querySelector('.kl-filter-actions')!.parentElement!

  it('are fields of one panel: six dropdowns and the ranges', () => {
    renderPartners()
    const labels = expectFields(filterColumn(), 16)
    expect(labels.map((label) => label.textContent)).toEqual(expect.arrayContaining(['Status', 'Countries', 'Region', 'Risk Rating (stars)', 'Portfolio Yield (%)']))
    expect(filterColumn().querySelectorAll('.kl-fields')).toHaveLength(1)
  })

  it('give each range its span with the label, and its slider the control cell', () => {
    renderPartners()
    const ranges = [...filterColumn().querySelectorAll('.kl-field-range')]
    expect(ranges.length).toBeGreaterThanOrEqual(10)
    for (const range of ranges) {
      expect(range.querySelector(':scope > .kl-field-label > .kl-field-note')).toHaveTextContent(/Min - Max/)
      expect(range.querySelector(':scope > .kl-field-control .rc-slider')).not.toBeNull()
      expect(range.querySelector(':scope > .kl-field-label .rc-slider')).toBeNull()
    }
  })

  it('seat the Any / None switch and its dropdown as a pair, the dropdown taking the room', () => {
    renderPartners()
    const status = screen.getByText('Status').closest('.kl-field')!
    const pair = status.querySelector(':scope > .kl-field-control > .kl-field-pair')!
    expect(pair.querySelector(':scope > .dropdown')).not.toBeNull()
    expect(pair.querySelector(':scope > .kl-field-grow .Select__control')).not.toBeNull()
  })
})

describe("Search's criteria tabs", () => {
  afterEach(() => localStorage.removeItem('kl_criteria_layout_v1'))
  const renderTabs = () => {
    localStorage.setItem('kl_criteria_layout_v1', '{"choice":"all"}')
    return render(
      <I18nProvider>
        <MemoryRouter>
          <CriteriaTabs />
        </MemoryRouter>
      </I18nProvider>,
    )
  }
  const pane = () => document.querySelector('.tab-pane.active')!

  it.each([
    ['Borrower', 22, ['Use or Description', 'Region', 'Countries', 'Limit to top', 'Repaid In (months)']],
    ['Partner', 15, ['MFI or Direct', 'Field Partner', 'Risk Rating (stars)', 'Portfolio Yield (%)']],
    ['Your Portfolio', 7, ['Exclude My Loans', 'Partners', 'Gender']],
  ])('%s: every row is a field of a panel', (tab, atLeast, some) => {
    renderTabs()
    fireEvent.click(screen.getByRole('tab', { name: tab }))
    const labels = expectFields(pane(), atLeast)
    expect(labels.map((label) => label.textContent)).toEqual(expect.arrayContaining(some))
    // One panel a tab: rows boxed off in a card are measured by the panel around the card,
    // so they never stack while the rows outside the card sit beside their controls.
    expect(pane().querySelectorAll('.kl-fields')).toHaveLength(1)
  })

  it('Partner: the greyed filters keep the label column of the row above them', () => {
    renderTabs()
    fireEvent.click(screen.getByRole('tab', { name: 'Partner' }))
    // The search opens in Both, where partner filters are kept, greyed, in a wrapper.
    const greyed = pane().querySelector('.kl-unavailable-body')!
    expect(greyed).toHaveClass('kl-field-group')
    expect(greyed.parentElement).toHaveClass('kl-field-group')
    expect(greyed.querySelectorAll(':scope > .kl-field').length).toBeGreaterThanOrEqual(14)
    expect(greyed.querySelector('[data-aikl="crit-region"]')).toBeNull()
    expect(screen.getByText('MFI or Direct').closest('.kl-field')!.parentElement).toHaveClass('kl-fields-rows')
  })

  it('keeps the anchor the assistant points at on the row itself', () => {
    renderTabs()
    expect(document.querySelector('[data-aikl="crit-country_code"]')).toHaveClass('kl-field')
  })
})

describe('a label column is never sized from the window', () => {
  // A column that holds a label and takes its width from a window breakpoint is the
  // defect itself, wherever it is written. Page layouts (three panes) are not labels.
  const LABEL_IN_A_COLUMN = /<Col\b[^>]*\b(xs|sm|md|lg|xl)=\{\d+\}[^>]*>\s*(\{labelEl\}|<Form\.Label|<Form\.Check|<label)/
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) return sources(file)
      return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [file] : []
    })

  it('in any component', () => {
    const files = sources(path.join(process.cwd(), 'src'))
    expect(files.length).toBeGreaterThan(50)
    const offenders = files.filter((file) => LABEL_IN_A_COLUMN.test(readFileSync(file, 'utf8')))
    expect(offenders.map((file) => path.relative(process.cwd(), file))).toEqual([])
  })

  it('and the check recognises the rows as they were written', () => {
    expect('<Col md={3}>{labelEl}</Col>').toMatch(LABEL_IN_A_COLUMN)
    expect('<Col md={3}>\n        <Form.Label>{t(label)}</Form.Label>').toMatch(LABEL_IN_A_COLUMN)
    expect('<Col md={3}>\n        <Form.Check\n          type="checkbox"').toMatch(LABEL_IN_A_COLUMN)
    expect('<Col md={4} data-aikl="results" className="results-col">\n          <FilteringProgress />').not.toMatch(LABEL_IN_A_COLUMN)
  })
})

describe('a chosen value says its whole name on hover', () => {
  const OPTIONS = [
    { value: '1', label: 'Fokus auf Armutsbekämpfung' },
    { value: '2', label: 'Fokus auf gefährdete Gruppen' },
  ]

  it('on each chip of a multi-select, which is shortened when the dropdown is narrower than the name', () => {
    render(<KLSelect isMulti options={OPTIONS} value={OPTIONS} />)
    const chips = [...document.querySelectorAll('.Select__multi-value__label')]
    expect(chips.map((chip) => chip.getAttribute('title'))).toEqual(OPTIONS.map((option) => option.label))
  })

  it('on a single select, and with the option graphs drawn', () => {
    render(<KLSelect options={OPTIONS} value={OPTIONS[1]} />)
    expect(document.querySelector('.Select__single-value')).toHaveAttribute('title', OPTIONS[1].label)
    cleanup()
    render(<KLSelect isMulti options={OPTIONS} value={[OPTIONS[0]]} distribution={{ 1: 4, 2: 9 }} />)
    expect(document.querySelector('.Select__multi-value__label')).toHaveAttribute('title', OPTIONS[0].label)
  })
})
