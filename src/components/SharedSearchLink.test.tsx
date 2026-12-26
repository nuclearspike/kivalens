// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it } from 'vitest'
import { expectProblemReports } from '../test/expectProblemReports'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SavedSearches } from './SavedSearches'
import DialogHost from './DialogHost'
import { useCriteriaStore } from '../stores'
import { useDialogStore } from '../lib/dialog'
import en from '../i18n/locales/en'

/**
 * Sharing has produced `?import=` links for years with nothing on this side to
 * read them: the consumer existed in the 2015 app and the rewrite kept only the
 * producer, so every link sent since did nothing at all.
 */

const shared = [
  { name: 'Kenya farms', loan: { country_code: 'KE', sector: 'Agriculture' }, partner: {}, portfolio: {} },
  { name: 'Quick repay', loan: { repaid_in_max: 6 }, partner: {}, portfolio: {} },
]

const open = (search: string) =>
  render(
    <MemoryRouter initialEntries={[`/saved${search}`]}>
      <DialogHost />
      <Routes>
        <Route path="/saved" element={<SavedSearches />} />
      </Routes>
    </MemoryRouter>,
  )

const link = (searches: unknown) => `?import=${encodeURIComponent(JSON.stringify(searches))}`

afterEach(() => {
  cleanup()
  // A dialog outlives the component that opened it, so the next test would see
  // the previous one still on screen.
  useDialogStore.setState({ current: null, queue: [] })
  const store = useCriteriaStore.getState()
  for (const name of ['Kenya farms', 'Quick repay', 'Shared search']) store.deleteSearch(name)
})

describe('a shared saved-search link', () => {
  it('asks before adding, naming what it would add', async () => {
    open(link(shared))
    await screen.findByText(en.shared_searches)
    expect(document.body.textContent).toContain('Kenya farms, Quick repay')
    expect(useCriteriaStore.getState().getSavedSearch('Kenya farms')).toBeUndefined()
  })

  it('adds them on yes', async () => {
    open(link(shared))
    fireEvent.click(await screen.findByRole('button', { name: en.add_them }))
    await waitFor(() => {
      // Read as loading it puts it in force (asLoaded), with its mode written in.
      expect(useCriteriaStore.getState().getSavedSearch('Kenya farms')).toEqual({
        loan: { country_code: 'KE', sector: 'Agriculture' },
        partner: { direct: 'both' },
        portfolio: {},
      })
    })
    expect(useCriteriaStore.getState().getSavedSearchNames()).toContain('Quick repay')
  })

  it('stores them where a reload would find them', async () => {
    // Writing into savedSearches directly leaves the browser's copy untouched
    // until some unrelated action happens to save, so the searches a lender
    // accepted would be gone the next time they opened the page.
    window.localStorage.removeItem('kivalens-criteria')
    open(link(shared))
    fireEvent.click(await screen.findByRole('button', { name: en.add_them }))
    await waitFor(() => {
      const stored = window.localStorage.getItem('kivalens-criteria') ?? ''
      expect(stored).toContain('Kenya farms')
      expect(stored).toContain('Quick repay')
    })
  })

  it('adds nothing on no', async () => {
    open(link(shared))
    fireEvent.click(await screen.findByRole('button', { name: en.cancel }))
    await waitFor(() => expect(screen.queryByText(en.shared_searches)).not.toBeInTheDocument())
    expect(useCriteriaStore.getState().getSavedSearch('Kenya farms')).toBeUndefined()
  })

  it('warns when a name would replace one the lender already has', async () => {
    useCriteriaStore.getState().importSearches({
      'Kenya farms': { loan: { country_code: 'ZZ' }, partner: {}, portfolio: {} } as never,
    })
    open(link(shared))
    await screen.findByText(en.shared_searches)
    expect(document.body.textContent).toMatch(/would replace/)
  })

  it('keeps every search in the link when a number given to a search with no name is a name another has', async () => {
    // Codex round 4 on 3186d57d: the second search took "Shared search 2", and the third, named
    // "Shared search 2" in the link, replaced it.
    open(link([{ loan: { sector: 'Food' } }, { loan: { sector: 'Tea' } }, { name: `${en.shared_search} 2`, loan: { sector: 'Retail' } }]))
    fireEvent.click(await screen.findByRole('button', { name: en.add_them }))
    const loanOf = (name: string) => useCriteriaStore.getState().getSavedSearch(name)?.loan
    await waitFor(() => expect(loanOf(en.shared_search)).toEqual({ sector: 'Food' }))
    expect([loanOf(`${en.shared_search} 2`), loanOf(`${en.shared_search} 3`)]).toEqual([{ sector: 'Retail' }, { sector: 'Tea' }])
    for (const n of [2, 3]) useCriteriaStore.getState().deleteSearch(`${en.shared_search} ${n}`)
  })

  it('names a search with no name clear of the saved searches, so the link replaces none (Codex round 5)', async () => {
    useCriteriaStore.getState().importSearches({ [en.shared_search]: { loan: { sector: 'Mine' }, partner: {}, portfolio: {} } as never })
    open(link({ loan: { sector: 'Food' } }))
    fireEvent.click(await screen.findByRole('button', { name: en.add_them }))
    const loanOf = (name: string) => useCriteriaStore.getState().getSavedSearch(name)?.loan
    await waitFor(() => expect(loanOf(`${en.shared_search} 2`)).toEqual({ sector: 'Food' }))
    expect(loanOf(en.shared_search)).toEqual({ sector: 'Mine' })
    useCriteriaStore.getState().deleteSearch(`${en.shared_search} 2`)
  })

  it('adds the searches it can keep and names the one it cannot', async () => {
    expectProblemReports('saved searches: an imported search could not be copied:')
    // Codex round 4 on 3186d57d: a search nested 4,000 levels deep threw while the searches were
    // stored, so none was added and the page said nothing.
    let deep: unknown = 'Retail'
    for (let i = 0; i < 4_000; i++) deep = { a: deep }
    open(link([{ name: 'Too deep', loan: { sector: deep } }, shared[0]]))
    fireEvent.click(await screen.findByRole('button', { name: en.add_them }))
    await screen.findByText(en.searches_not_added_too_deep_one.replace('{names}', 'Too deep'))
    expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: Kenya farms.')
    expect(useCriteriaStore.getState().getSavedSearch('Kenya farms')?.loan).toEqual(shared[0].loan)
    expect(useCriteriaStore.getState().getSavedSearch('Too deep')).toBeUndefined()
  })

  it('names a search whose name cannot be read as text the way it names one with no name', async () => {
    // Codex round 3 on 12945252: a name String() refuses threw while the searches were collected,
    // and the import was reported as unreadable.
    open(link([{ name: { toString: null }, loan: { sector: 'Retail' } }, { name: '', loan: { sector: 'Food' } }, { name: {}, loan: { sector: 'Tea' } }]))
    fireEvent.click(await screen.findByRole('button', { name: en.add_them }))
    await waitFor(() => expect(useCriteriaStore.getState().getSavedSearch(en.shared_search)?.loan).toEqual({ sector: 'Retail' }))
    expect(useCriteriaStore.getState().getSavedSearch(`${en.shared_search} 2`)?.loan).toEqual({ sector: 'Food' })
    expect(useCriteriaStore.getState().getSavedSearch(`${en.shared_search} 3`)?.loan).toEqual({ sector: 'Tea' })
    expect(useCriteriaStore.getState().getSavedSearch('[object Object]')).toBeUndefined()
    for (const n of [2, 3]) useCriteriaStore.getState().deleteSearch(`${en.shared_search} ${n}`)
  })

  it('says so plainly when the link carries nothing it can read', async () => {
    open('?import=not-json')
    await screen.findByText(en.shared_link_not_readable)
  })

  it('takes the parameter out of the address, so a reload cannot ask twice', async () => {
    open(link(shared))
    fireEvent.click(await screen.findByRole('button', { name: en.add_them }))
    await waitFor(() => expect(window.location.search).not.toContain('import='))
  })

  it('takes the parameter out of the address before the lender answers', async () => {
    // They may navigate away while the dialog is open; clearing it afterwards
    // would write this page's query over whatever page they moved to.
    open(link(shared))
    await screen.findByText(en.shared_searches)
    expect(window.location.search).not.toContain('import=')
  })
})
