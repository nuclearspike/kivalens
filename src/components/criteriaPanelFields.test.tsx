// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { LoanCriteriaPanel, PartnerCriteriaPanel, PortfolioCriteriaPanel } from './CriteriaTabs'
import { FIELD_GROUP, INERT_FIELDS, listModeDefault } from '../../server/criteriaFields.mjs'
import en from '../i18n/locales/en'
import type { Criteria } from '../types'

/**
 * The criteria tabs set exactly the fields the registry (server/criteriaFields.mjs)
 * knows. criteriaSummaryCompleteness.test.ts holds the summary to the registry, so
 * together a setting the panel offers cannot go unsaid in the Criteria Summary or a
 * feed's settings: a new control fails here until the registry has its field, and
 * there until the summary says it.
 */

afterEach(cleanup)

// With the A+ Team's data merged, so its two sliders (hidden until then) are on the tab too.
vi.mock('../api/kiva', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/kiva')>()),
  getKivaLoans: () => ({
    atheistListProcessed: true,
    activePartners: [{ id: 10, name: 'Alpha Finance' }, { id: 20, name: 'Beta Microfinance' }],
    isReady: () => false,
  }),
}))

const noop = () => {}
const criteria = { loan: {}, partner: { direct: 'mfi' }, portfolio: {} } as Criteria

/** The field each control on the three tabs writes, read from its crit-<field> anchor. */
function panelFields(): string[] {
  render(
    <I18nProvider>
      <MemoryRouter>
        <LoanCriteriaPanel criteria={criteria} onUpdate={noop} onInspectSelect={noop} onInspectEnd={noop} countAanModes={() => null} />
        <PartnerCriteriaPanel
          criteria={criteria}
          onUpdate={noop}
          onInspectSelect={noop}
          onInspectEnd={noop}
          countAanModes={() => null}
          onClearPartnerFilters={noop}
          onRequestMfiOnly={async () => true}
        />
        <PortfolioCriteriaPanel criteria={criteria} onUpdate={noop} onRequestMfiOnly={async () => true} />
      </MemoryRouter>
    </I18nProvider>,
  )
  return [...document.querySelectorAll('[data-aikl^="crit-"]')].map((el) => el.getAttribute('data-aikl')!.slice('crit-'.length))
}

describe('active criterion rows', () => {
  const props = { onUpdate: noop, onInspectSelect: noop, onInspectEnd: noop, countAanModes: () => null }
  const active = () => [...document.querySelectorAll('[data-aikl^="crit-"][data-active="true"]')]
    .map(row => row.getAttribute('data-aikl')!.slice(5)).sort()

  it('marks the whole repayment row only while it filters loans, independently of focus', () => {
    const panel = (interval: string) => (
      <LoanCriteriaPanel {...props} criteria={{ ...criteria, loan: { repayment_interval: interval } }} />
    )
    const { container, rerender } = render(panel(''))
    const row = container.querySelector('[data-aikl="crit-repayment_interval"]')!
    fireEvent.focus(row.querySelector('input')!)
    expect(active()).toEqual([])
    rerender(panel('Monthly'))
    fireEvent.blur(row.querySelector('input')!)
    expect(active()).toEqual(['repayment_interval'])
    expect(row.getAttribute('data-active')).toBe('true')
    rerender(panel(''))
    expect(active()).toEqual([])
  })

  it('marks meaningful text, selections, ranges, sort and caps, and ignores empty settings', () => {
    const loan = {
      name: '   ', use: 'seed', tags_all_any_none: 'none', sector: 'Retail', sort: 'newest',
      repaid_in_max: 9, limit_to: { enabled: true, count: 1, limit_by: 'Country' }, limit_results: 10,
    }
    render(<LoanCriteriaPanel {...props} criteria={{ ...criteria, loan }} />)
    expect(active()).toEqual(['limit_results', 'limit_to', 'repaid_in', 'sector', 'sort', 'use'])
  })

  it('leaves stored partner criteria neutral until they apply to the search', () => {
    const panel = (direct: string) => (
      <PartnerCriteriaPanel {...props} onClearPartnerFilters={noop} onRequestMfiOnly={async () => true}
        criteria={{ ...criteria, partner: { direct, religion: 'Secular', partner_risk_rating_min: 3 } }} />
    )
    const { rerender } = render(panel('both'))
    expect(active()).toEqual([])
    rerender(panel('mfi'))
    expect(active()).toEqual(['direct', 'partner_risk_rating', 'religion'])
    rerender(panel('direct'))
    expect(active()).toEqual(['direct'])
  })
})

describe('the criteria tabs and the registry', () => {
  it('every control on the tabs sits in a row that names its field', () => {
    // So a control added without its crit-<field> anchor cannot escape the checks below.
    panelFields()
    const controls = [...document.querySelectorAll('input, select, textarea, [role="slider"], [role="combobox"], .dropdown-toggle')]
    expect(controls.length).toBeGreaterThan(40)
    const unanchored = controls.filter((el) => !el.closest('[data-aikl^="crit-"]')).map((el) => el.outerHTML.slice(0, 120))
    expect(unanchored).toEqual([])
  })

  it('every control writes a field the registry knows', () => {
    const fields = panelFields()
    expect(fields.length).toBeGreaterThan(40)
    expect(fields.filter((f) => !FIELD_GROUP.has(f))).toEqual([])
  })

  it("a list's any/all switch starts where the filter does", () => {
    // The summary says "all of" for a list exactly when the filter needs every value
    // (listModeDefault); the switch beside the list must show the same before it is touched.
    panelFields()
    const rows = [...document.querySelectorAll('[data-aikl^="crit-"]')].filter((row) => row.querySelector('.dropdown-toggle'))
    const shown = rows.map((row) => [row.getAttribute('data-aikl')!.slice('crit-'.length), row.querySelector('.dropdown-toggle')!.textContent])
    expect(shown.length).toBeGreaterThan(6)
    expect(shown).toEqual(shown.map(([field]) => [field, en[listModeDefault(field!)]]))
  })

  it('every field the registry knows has its control', () => {
    const fields = new Set(panelFields())
    // A list's any/all/none lives in its own control; an inert field has none on purpose.
    const expected = [...FIELD_GROUP.keys()].filter((f) => !f.endsWith('_all_any_none') && !INERT_FIELDS.includes(f))
    expect(expected.filter((f) => !fields.has(f))).toEqual([])
  })
})

describe('a search imported with values the panel cannot read as text', () => {
  it('shows the entries it can read and throws on none of them', () => {
    // Codex round 13: tags [{ toString: null }, "#Animals"] (JSON.parse gives such an object)
    // threw "Cannot convert object to primitive value" in the Tags dropdown, which took the
    // whole criteria panel down, while the filter, the chips and the address read #Animals.
    // Every control that shows a stored value reads it the same way.
    const odd = { toString: null }
    const imported = {
      loan: {
        region: [odd, 'af'], region_all_any_none: odd,
        tags: [odd, '#Animals'],
        tags_all_any_none: odd,
        repayment_interval: [odd, 'Monthly'],
        bonus_credit_eligibility: odd,
        sort: odd,
        name: odd,
        use: odd,
      },
      partner: { direct: 'mfi', charges_fees_and_interest: odd },
      portfolio: {},
    } as unknown as Criteria
    render(
      <I18nProvider>
        <MemoryRouter>
          <LoanCriteriaPanel criteria={imported} onUpdate={noop} onInspectSelect={noop} onInspectEnd={noop} countAanModes={() => null} />
          <PartnerCriteriaPanel
            criteria={imported}
            onUpdate={noop}
            onInspectSelect={noop}
            onInspectEnd={noop}
            countAanModes={() => null}
            onClearPartnerFilters={noop}
            onRequestMfiOnly={async () => true}
          />
        </MemoryRouter>
      </I18nProvider>,
    )
    const chips = (field: string) =>
      [...document.querySelectorAll(`[data-aikl="crit-${field}"] .Select__multi-value__label`)].map((el) => el.textContent)
    expect(chips('tags')).toEqual([en.animals])
    expect(chips('repayment_interval')).toEqual([en.monthly])
    expect(chips('region')).toEqual([en.africa])
    expect((document.querySelector('[data-aikl="crit-name"] input') as HTMLInputElement).value).toBe('')
  })
})

describe('the Field Partner list reads partner ids as the filter does', () => {
  function partnerTab(partners: unknown, onUpdate: (group: string, key: string, value: unknown) => void) {
    const c = { loan: {}, partner: { direct: 'mfi', partners }, portfolio: {} } as unknown as Criteria
    render(
      <I18nProvider>
        <MemoryRouter>
          <PartnerCriteriaPanel
            criteria={c}
            onUpdate={onUpdate}
            onInspectSelect={noop}
            onInspectEnd={noop}
            countAanModes={() => null}
            onClearPartnerFilters={noop}
            onRequestMfiOnly={async () => true}
          />
        </MemoryRouter>
      </I18nProvider>,
    )
    return [...document.querySelectorAll('[data-aikl="crit-partners"] .Select__multi-value__label')].map((el) => el.textContent)
  }

  it.each([
    ['a number', 10],
    ['an id written with a leading zero', '010'],
    ['a list of numbers', [10]],
  ])('shows a partner given as %s, and adding another keeps it', (_what, partners) => {
    // Codex review of fe74044c: an imported partners: 10 filtered to partner 10 while the
    // dropdown showed nothing, so adding partner 20 wrote "20" and dropped partner 10.
    const onUpdate = vi.fn()
    expect(partnerTab(partners, onUpdate)).toEqual(['Alpha Finance'])
    const input = document.querySelector('[data-aikl="crit-partners"] input') as HTMLInputElement
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.click(screen.getByText('Beta Microfinance'))
    expect(onUpdate).toHaveBeenCalledWith('partner', 'partners', '10,20')
  })
})
