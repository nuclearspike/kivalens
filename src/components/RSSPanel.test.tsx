// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RSSPanel } from './CriteriaTabs'
import { useUtilsStore } from '../stores'
import en from '../i18n/locales/en'
import { MAX_STRING_LENGTH } from '../../server/criteriaFields.mjs'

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
    loan: { sector: 'Food', region: 'af,na', still_needed_max: 500, limit_to: { enabled: true, count: 1, limit_by: 'Partner' } },
    partner: { direct: 'mfi' },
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
      `${en.region_2}: ${en.africa}, ${en.north_america}`,
      `${en.still_needed_dollar}: up to 500`,
      'Limit to 1 per Partner',
      'Only the first 100 results',
      `${en.mfi_direct}: ${en.mfi_only}`,
    ])
    const sections = [...settings().querySelectorAll('h5')].map((h) => h.textContent)
    expect(sections).toEqual([en.rss_feed, en.borrower, en.partner_2])
    // The card's title is a heading over its sections, so heading navigation reaches it.
    expect(screen.getByRole('heading', { level: 4, name: en.settings })).toBeInTheDocument()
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
    // The cap the server puts on every feed is the one setting it still has.
    expect(lines()).toEqual([`${en.feed_name}: KivaLens Feed`, `${en.links_rss_go}: Kiva`, 'Only the first 100 results'])
  })
})

describe('RSS: the card says what the copied address applies', () => {
  // Codex review, 2026-12-05: the card described the search before it was written into
  // the address, so it could list a setting the feed drops.
  const url = () => (screen.getByRole('textbox', { name: en.rss_link }) as HTMLTextAreaElement).value
  const settings = () => screen.getByText(en.settings).closest('.card') as HTMLElement
  const summaryLines = () => [...settings().querySelectorAll('.kl-criteria-summary li')].map((li) => li.textContent)
  const leftOut = () => [...settings().querySelectorAll('.kl-criteria-summary-left-out li')].map((li) => li.textContent)

  it('lists the search the address carries, read back as the server reads it', () => {
    useUtilsStore.setState({ lenderId: '' })
    const search = { loan: { sector: 'Food', limit_to: { enabled: true, count: 0, limit_by: 'Country' } }, partner: {}, portfolio: {} }
    render(<RSSPanel criteria={search} />)
    expect(url()).toContain('limit_to=1:Country')
    expect(summaryLines()).toContain('Limit to 1 per Country')
    expect(leftOut()).toEqual([])
  })

  it('names what the address cannot carry instead of listing it as applied', () => {
    useUtilsStore.setState({ lenderId: '' })
    const long = 'word '.repeat(Math.ceil(MAX_STRING_LENGTH / 5) + 1).trim()
    render(<RSSPanel criteria={{ loan: { use: long, sector: 'Food' }, partner: {}, portfolio: {} }} />)
    expect(url()).not.toContain('use=')
    expect(summaryLines().some((l) => l?.startsWith(en.use_description_2))).toBe(false)
    expect(screen.getByText(en.rss_feed_leaves_out)).toBeInTheDocument()
    expect(leftOut()).toEqual([`${en.use_description_2}: all of ${long.split(' ').join(', ')}`])
  })

  it('names a partner-country filter left out, apart from the borrower country it carries', () => {
    useUtilsStore.setState({ lenderId: '' })
    render(<RSSPanel criteria={{ loan: { country_code: 'KE' }, partner: { direct: 'mfi', country_code: 'KE' }, portfolio: {} }} />)
    expect(summaryLines()).toContain(`${en.country_2}: ${en.kenya}`)
    expect(leftOut()).toEqual([`${en.partner_countries}: ${en.kenya}`])
  })

  it('names an imported result cap the feed replaces with its own, and no other', () => {
    useUtilsStore.setState({ lenderId: '' })
    render(<RSSPanel criteria={{ loan: { limit_results: 20 }, partner: {}, portfolio: {} }} />)
    expect(summaryLines()).toContain('Only the first 100 results')
    expect(leftOut()).toEqual(['Only the first 20 results'])
    cleanup()
    render(<RSSPanel criteria={{ loan: { limit_results: 100 }, partner: {}, portfolio: {} }} />)
    expect(leftOut()).toEqual([])
  })

  it('does not report a blank balancer percent the feed carries as 0', () => {
    useUtilsStore.setState({ lenderId: 'examplelender' })
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'lt', percent: '', allactive: 'all' }
    render(<RSSPanel criteria={{ loan: {}, partner: {}, portfolio: { pb_sector: pb } }} />)
    fireEvent.click(screen.getByRole('checkbox', { name: en.include_my_portfolio_balancing_exclude }))
    expect(url()).toContain('pb_sector=hide:lt:0:all')
    expect(summaryLines()).toContain(`${en.balancer_sector} — hide those already in my total portfolio, at less than 0% of it`)
    expect(leftOut()).toEqual([])
  })

  it('leaves a balancer that applies to nothing out of the feed', () => {
    useUtilsStore.setState({ lenderId: 'examplelender' })
    const pb = { enabled: true, hideshow: 'hide', ltgt: 'gt', percent: 0, allactive: 'all' }
    render(<RSSPanel criteria={{ loan: {}, partner: { direct: 'both' }, portfolio: { pb_partner: pb, pb_country: pb } }} />)
    fireEvent.click(screen.getByRole('checkbox', { name: en.include_my_portfolio_balancing_exclude }))
    expect(url()).toContain('pb_country=')
    expect(url()).not.toContain('pb_partner')
    expect(summaryLines().some((l) => l?.startsWith(en.balancer_partner))).toBe(false)
    expect(leftOut()).toEqual([])
  })
})
