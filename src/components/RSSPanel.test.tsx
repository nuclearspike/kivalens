// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RSSPanel } from './CriteriaTabs'
import { useUtilsStore } from '../stores'
import en from '../i18n/locales/en'

const criteria = { loan: {}, partner: {}, portfolio: {} }

afterEach(() => {
  cleanup()
  useUtilsStore.setState({ lenderModalOpen: false })
})

describe('RSS: portfolio-aware feeds and the lender ID', () => {
  it('without an ID, the note links straight to the lender-ID dialog', () => {
    useUtilsStore.setState({ lenderId: '' })
    render(<RSSPanel criteria={criteria} />)
    expect(screen.getByRole('checkbox', { name: en.include_my_portfolio_balancing_exclude })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: en.set_lender_id_2 }))
    expect(useUtilsStore.getState().lenderModalOpen).toBe(true)
  })

  it('with an ID, the portfolio option is available and the note is gone', () => {
    useUtilsStore.setState({ lenderId: 'examplelender' })
    render(<RSSPanel criteria={criteria} />)
    expect(screen.getByRole('checkbox', { name: en.include_my_portfolio_balancing_exclude })).toBeEnabled()
    expect(screen.queryByRole('button', { name: en.set_lender_id_2 })).toBeNull()
  })
})

describe('RSS: the feed settings in words', () => {
  // The Saved tab's Criteria Summary, plus the feed's own settings (Paul, 2026-12-04:
  // "rather than showing raw JSON here for the criteria ... more like what's shown on
  // Criteria Summary on the Saved Search tab").
  const search = {
    loan: { sector: 'Food', still_needed_max: 500, limit_to: { enabled: true, count: 1, limit_by: 'Partner' } },
    partner: { direct: 'mfi', region: 'af,na' },
    portfolio: { exclude_portfolio_loans: 'true', pb_country: { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' } },
  }
  const settings = () => screen.getByText(en.settings).closest('.card') as HTMLElement
  const lines = () => [...settings().querySelectorAll('li')].map((li) => li.textContent)

  it('lists the feed and the search it carries, by name, with no JSON', () => {
    useUtilsStore.setState({ lenderId: '' })
    render(<RSSPanel criteria={search} />)
    expect(settings().querySelector('pre')).toBeNull()
    expect(settings().textContent).not.toMatch(/[{}"]/)
    expect(lines()).toEqual([
      `${en.feed_name}: KivaLens Feed`,
      `${en.links_rss_go}: Kiva`,
      `${en.sector_2}: ${en.food}`,
      `${en.still_needed_dollar}: up to 500`,
      'Limit to 1 per Partner',
      `${en.mfi_direct}: ${en.mfi_only}`,
      `${en.region_2}: ${en.africa}, ${en.north_america}`,
    ])
    const sections = [...settings().querySelectorAll('h5')].map((h) => h.textContent)
    expect(sections).toEqual([en.rss_feed, en.borrower, en.partner_2])
  })

  it('follows the name and link choice as they change', () => {
    useUtilsStore.setState({ lenderId: '' })
    render(<RSSPanel criteria={search} />)
    fireEvent.change(screen.getByLabelText(en.name_appear_rss_feed_reader), { target: { value: 'Kenya farmers' } })
    fireEvent.change(screen.getByLabelText(en.links_rss_go), { target: { value: 'kivalens' } })
    expect(lines().slice(0, 2)).toEqual([`${en.feed_name}: Kenya farmers`, `${en.links_rss_go}: KivaLens`])
  })

  it('leaves the portfolio out until it is included, then says all of it', () => {
    useUtilsStore.setState({ lenderId: 'examplelender' })
    render(<RSSPanel criteria={search} />)
    expect(screen.getByText(new RegExp(en.anything_related_portfolio_has_been))).toBeInTheDocument()
    expect(lines().some((l) => /Balancer|Exclude|examplelender/.test(l ?? ''))).toBe(false)

    fireEvent.click(screen.getByRole('checkbox', { name: en.include_my_portfolio_balancing_exclude }))
    expect(screen.getByText(new RegExp(en.portfolio_settings_included))).toBeInTheDocument()
    expect(lines()).toEqual(expect.arrayContaining([
      `${en.lender_id}: examplelender`,
      en.exclude_loans_i_funded,
      `${en.balancer_country} — hide those already in my total portfolio`,
    ]))
  })

  it('says when the search sets nothing', () => {
    useUtilsStore.setState({ lenderId: '' })
    render(<RSSPanel criteria={criteria} />)
    expect(screen.getByText(en.no_specific_criteria_set_matches)).toBeInTheDocument()
    expect(lines()).toEqual([`${en.feed_name}: KivaLens Feed`, `${en.links_rss_go}: Kiva`])
  })
})
