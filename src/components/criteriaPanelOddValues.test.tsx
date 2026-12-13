// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { I18nProvider } from '../i18n'
import { LoanCriteriaPanel, PartnerCriteriaPanel, PortfolioCriteriaPanel } from './CriteriaTabs'
import { ODD_VALUES, searchOddEverywhere } from '../test/oddCriteria'
import type { Criteria } from '../types'

/**
 * The criteria panel opens a search holding values no control writes (src/test/oddCriteria.ts),
 * an imported or saved one, without taking the page down: each of its three tabs reads every
 * field, range end, cap setting and balancer setting at once holding each such value. The other
 * readers of a search are held to the same in src/lib/criteriaOddValues.test.ts.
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

function renderTabs(criteria: Criteria) {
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
}

describe('the criteria panel opens a search holding values no control writes', () => {
  it.each(ODD_VALUES)('every field holding %s', (_what, value) => {
    for (const oddMode of [false, true]) {
      expect(() => renderTabs(searchOddEverywhere(value, oddMode))).not.toThrow()
      cleanup()
    }
  })

  it('a range end the filter cannot read shows as open, as the filter applies it', () => {
    // The filter reads a blank end as no bound (rangeBound); the slider showed a blank minimum as 0.
    renderTabs({ loan: { borrower_count_min: '' }, partner: { direct: 'mfi' }, portfolio: {} } as unknown as Criteria)
    expect(document.querySelector('[data-aikl="crit-borrower_count"]')!.textContent).toMatch(/min\s*–\s*max/i)
  })
})
