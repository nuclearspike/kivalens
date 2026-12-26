// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expectProblemReports } from '../test/expectProblemReports'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SavedSearches } from './SavedSearches'
import DialogHost from './DialogHost'
import { useCriteriaStore } from '../stores'
import { useDialogStore } from '../lib/dialog'
import en from '../i18n/locales/en'
import fr from '../i18n/locales/fr'
import { I18nProvider } from '../i18n'

// A file and a pasted document go through the same steps as a shared link (SharedSearchLink.test.tsx):
// every search in the document is kept under a name of its own, and a search the store cannot hold
// is named rather than lost without a word (Codex round 4 on 3186d57d). The page then says what each
// search came to, under the import buttons, without a dialog to close.

const open = () =>
  render(
    <I18nProvider>
      <MemoryRouter initialEntries={['/saved']}>
        <DialogHost />
        <Routes>
          <Route path="/saved" element={<SavedSearches />} />
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  )

let deep: unknown = 'Retail'
for (let i = 0; i < 4_000; i++) deep = { a: deep }

const loanOf = (name: string) => useCriteriaStore.getState().getSavedSearch(name)?.loan
const made: string[] = []

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  useDialogStore.setState({ current: null, queue: [] })
  for (const name of made.splice(0)) useCriteriaStore.getState().deleteSearch(name)
})

function importFile(name: string, searches: unknown) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [new File([JSON.stringify(searches)], name, { type: 'application/json' })] } })
}

describe('importing a file of saved searches', () => {
  it('keeps every search in it when a number given to one with no name is a name another has', async () => {
    made.push('mine', 'mine 2', 'mine 3')
    open()
    importFile('mine.json', [{ loan: { sector: 'Food' } }, { loan: { sector: 'Tea' } }, { name: 'mine 2', loan: { sector: 'Retail' } }])
    expect((await screen.findByRole('status')).textContent).toBe('Added 3 searches: mine, mine 3, mine 2.')
    expect([loanOf('mine'), loanOf('mine 2'), loanOf('mine 3')]).toEqual([{ sector: 'Food' }, { sector: 'Retail' }, { sector: 'Tea' }])
    expect(useDialogStore.getState().current).toBeNull()
  })

  it('adds the searches it can keep and names the one it cannot', async () => {
    expectProblemReports('saved searches: an imported search could not be copied:')
    made.push('File kept', 'File too deep')
    open()
    importFile('mine.json', [{ name: 'File kept', loan: { sector: 'Food' } }, { name: 'File too deep', loan: { sector: deep } }])
    await screen.findByText(en.searches_not_added_too_deep_one.replace('{names}', 'File too deep'))
    expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: File kept.')
    expect([loanOf('File kept'), loanOf('File too deep')]).toEqual([{ sector: 'Food' }, undefined])
  })

  it('lets a report of searches all kept go after a moment, and keeps one that names a search not kept', async () => {
    expectProblemReports('saved searches: an imported search could not be copied:')
    made.push('File kept', 'File too deep')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    open()
    importFile('mine.json', [{ name: 'File kept', loan: { sector: 'Food' } }])
    await screen.findByRole('status')
    act(() => vi.advanceTimersByTime(8000))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    importFile('mine.json', [{ name: 'File too deep', loan: { sector: deep } }])
    await screen.findByRole('status')
    act(() => vi.advanceTimersByTime(60_000))
    expect(screen.getByRole('status')).toHaveTextContent(en.searches_not_added_too_deep_one.replace('{names}', 'File too deep'))
  })

  it('says which searches replaced one of the same name', async () => {
    made.push('File kept', 'File new')
    useCriteriaStore.getState().importSearches({ 'File kept': { loan: { sector: 'Tea' }, partner: {}, portfolio: {} } as never })
    open()
    importFile('mine.json', [{ name: 'File kept', loan: { sector: 'Food' } }, { name: 'File new', loan: { sector: 'Retail' } }])
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: File new.Replaced 1 saved search of the same name: File kept.'))
    expect(loanOf('File kept')).toEqual({ sector: 'Food' })
  })
})

describe('importing pasted saved searches', () => {
  it('adds the searches it can keep and names the one it cannot', async () => {
    expectProblemReports('saved searches: an imported search could not be copied:')
    made.push('Pasted kept', 'Pasted too deep')
    open()
    fireEvent.click(screen.getByRole('button', { name: en.import_json_ellipsis }))
    const searches = [{ name: 'Pasted kept', loan: { sector: 'Food' } }, { name: 'Pasted too deep', loan: { sector: deep } }]
    fireEvent.change(await screen.findByPlaceholderText(en.paste_json_here_ellipsis), { target: { value: JSON.stringify(searches) } })
    fireEvent.click(screen.getByRole('button', { name: en.import }))
    await screen.findByText(en.searches_not_added_too_deep_one.replace('{names}', 'Pasted too deep'))
    await waitFor(() => expect(loanOf('Pasted kept')).toEqual({ sector: 'Food' }))
    expect(loanOf('Pasted too deep')).toBeUndefined()
    // The pasted text stays open beside the report, to be changed or closed.
    expect(screen.getByPlaceholderText(en.paste_json_here_ellipsis)).toHaveValue(JSON.stringify(searches))
    expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: Pasted kept.')
  })

  it('closes when every search is kept, and says so on the page', async () => {
    made.push('Pasted kept')
    open()
    fireEvent.click(screen.getByRole('button', { name: en.import_json_ellipsis }))
    fireEvent.change(await screen.findByPlaceholderText(en.paste_json_here_ellipsis), { target: { value: JSON.stringify([{ name: 'Pasted kept', loan: { sector: 'Food' } }]) } })
    fireEvent.click(screen.getByRole('button', { name: en.import }))
    await waitFor(() => expect(screen.queryByPlaceholderText(en.paste_json_here_ellipsis)).not.toBeInTheDocument())
    expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: Pasted kept.')
  })
})

describe('naming imported searches (Codex round 5)', () => {
  const paste = async (value: unknown) => {
    fireEvent.click(screen.getByRole('button', { name: en.import_json_ellipsis }))
    fireEvent.change(await screen.findByPlaceholderText(en.paste_json_here_ellipsis), { target: { value: JSON.stringify(value) } })
  }
  const saved = (name: string, sector: string) => {
    made.push(name)
    useCriteriaStore.getState().importSearches({ [name]: { loan: { sector }, partner: {}, portfolio: {} } as never })
  }

  it('never replaces a saved search with a name it made', async () => {
    // The second "Q2" was named "Q2 2", and replaced the saved "Q2 2".
    saved('Q2 2', 'Retail')
    made.push('Q2', 'Q2 3')
    open()
    await paste([{ name: 'Q2', loan: { sector: 'Food' } }, { name: 'Q2', loan: { sector: 'Agriculture' } }])
    fireEvent.click(screen.getByRole('button', { name: en.import }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Added 2 searches: Q2, Q2 3.'))
    expect([loanOf('Q2'), loanOf('Q2 2'), loanOf('Q2 3')]).toEqual([{ sector: 'Food' }, { sector: 'Retail' }, { sector: 'Agriculture' }])
  })

  it('names a search with no name of its own clear of the saved searches, file name and all', async () => {
    saved('mine', 'Retail')
    made.push('mine 2')
    open()
    importFile('mine.json', { loan: { sector: 'Food' } })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: mine 2.'))
    expect([loanOf('mine'), loanOf('mine 2')]).toEqual([{ sector: 'Retail' }, { sector: 'Food' }])
  })

  it('names a pasted search by the name field, which the lender may change', async () => {
    // The import used the name in the document and replaced "Original".
    saved('Original', 'Retail')
    made.push('My copy')
    open()
    await paste({ name: 'Original', loan: { sector: 'Food' } })
    const field = screen.getByPlaceholderText(en.enter_name_ellipsis)
    expect(field).toHaveValue('Original')
    fireEvent.change(field, { target: { value: 'My copy' } })
    fireEvent.click(screen.getByRole('button', { name: en.import }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: My copy.'))
    expect([loanOf('Original'), loanOf('My copy')]).toEqual([{ sector: 'Retail' }, { sector: 'Food' }])
  })

  it('reads a backup that holds a search named "loan" as the searches it holds', async () => {
    // Export All writes searches by name; the import read this one as a single search, "backup".
    made.push('loan', 'Plan', 'backup')
    open()
    importFile('backup.json', { loan: { loan: { sector: 'Agriculture' } }, Plan: { loan: { sector: 'Food' } } })
    // (The page shows a saved name through the catalog, so "loan" reads "Loan".)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^Added 2 searches: Loan, Plan\.$/))
    expect([loanOf('loan'), loanOf('Plan'), loanOf('backup')]).toEqual([{ sector: 'Agriculture' }, { sector: 'Food' }, undefined])
  })

  it('shows a search named as every object names something ("constructor")', async () => {
    // The page threw "templateFor(...).replace is not a function" showing the name.
    made.push('constructor', 'toString')
    open()
    importFile('mine.json', [{ name: 'constructor', loan: { sector: 'Agriculture' } }, { name: 'toString', loan: { sector: 'Food' } }])
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Added 2 searches: constructor, toString.'))
    expect(screen.getAllByText('constructor').length).toBeGreaterThan(0)
    expect([loanOf('constructor'), loanOf('toString')]).toEqual([{ sector: 'Agriculture' }, { sector: 'Food' }])
  })

  it('names a search called "__proto__", which cannot be a saved name, as one with no name', async () => {
    made.push('mine')
    open()
    importFile('mine.json', [{ name: '__proto__', loan: { sector: 'Agriculture' } }])
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: mine.'))
    expect(loanOf('mine')).toEqual({ sector: 'Agriculture' })
  })
})

describe('an import the browser will not store (Codex round 5)', () => {
  it('says which searches the browser would not store, keeps the rest, and keeps the pasted text', async () => {
    expectProblemReports(
      'Storing imported searches together failed:',
      'saved searches: an imported search could not be kept:',
    )
    made.push('Room needed', 'Small')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const realSetItem = Storage.prototype.setItem
    const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === 'kivalens-criteria' && value.includes('x'.repeat(500))) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      realSetItem.call(this, key, value)
    })
    try {
      open()
      fireEvent.click(screen.getByRole('button', { name: en.import_json_ellipsis }))
      const searches = [{ name: 'Room needed', loan: { use: 'x'.repeat(500) } }, { name: 'Small', loan: { sector: 'Agriculture' } }]
      fireEvent.change(await screen.findByPlaceholderText(en.paste_json_here_ellipsis), { target: { value: JSON.stringify(searches) } })
      fireEvent.click(screen.getByRole('button', { name: en.import }))
      await screen.findByText(en.searches_not_saved_storage_one.replace('{names}', 'Room needed'))
      expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: Small.')
      expect(screen.getByRole('status')).not.toHaveTextContent(en.searches_not_added_too_deep_one.replace('{names}', 'Room needed'))
      expect(screen.getByPlaceholderText(en.paste_json_here_ellipsis)).toHaveValue(JSON.stringify(searches))
      expect([loanOf('Room needed'), loanOf('Small')]).toEqual([undefined, { sector: 'Agriculture' }])
      // A report that names a search not kept is a warning, and stays.
      expect(screen.getByRole('status')).toHaveClass('alert-warning')
      act(() => vi.advanceTimersByTime(60_000))
      expect(screen.getByRole('status')).toHaveTextContent(en.searches_not_saved_storage_one.replace('{names}', 'Room needed'))
    } finally {
      quota.mockRestore()
    }
    // With room made, Try again stores exactly the search not stored, and the paste is done.
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: en.try_again }))
    expect(loanOf('Room needed')).toEqual({ use: 'x'.repeat(500) })
    expect(screen.getByRole('status')).toHaveTextContent(/^Added 1 search: Room needed\.$/)
    await waitFor(() => expect(screen.queryByPlaceholderText(en.paste_json_here_ellipsis)).not.toBeInTheDocument())
  })

  it('offers no Try again for a search too deep to keep, which would fail again', async () => {
    expectProblemReports('saved searches: an imported search could not be copied:')
    made.push('File too deep')
    open()
    importFile('mine.json', [{ name: 'File too deep', loan: { sector: deep } }])
    await screen.findByText(en.searches_not_added_too_deep_one.replace('{names}', 'File too deep'))
    expect(within(screen.getByRole('status')).queryByRole('button', { name: en.try_again })).not.toBeInTheDocument()
  })

  it('names several searches not stored in the plural, each as the page shows its name', async () => {
    expectProblemReports(
      'Storing imported searches together failed:',
      'saved searches: an imported search could not be kept:',
    )
    // One search read "This browser would not store them." (browser check, 2026-12-18).
    made.push('loan', 'Room too')
    const realSetItem = Storage.prototype.setItem
    const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === 'kivalens-criteria' && value.includes('x'.repeat(500))) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      realSetItem.call(this, key, value)
    })
    try {
      open()
      importFile('mine.json', [{ name: 'loan', loan: { use: 'x'.repeat(500) } }, { name: 'Room too', loan: { use: 'x'.repeat(500) } }])
      // (The page shows a saved name through the catalog, so "loan" reads "Loan", as Added does.)
      await screen.findByText(en.searches_not_saved_storage.replace('{names}', 'Loan, Room too'))
      expect([loanOf('loan'), loanOf('Room too')]).toEqual([undefined, undefined])
    } finally {
      quota.mockRestore()
    }
  })
})

describe('in French', () => {
  it('agrees each report line with the number of searches it names', async () => {
    expectProblemReports('saved searches: an imported search could not be copied:')
    made.push('Trop profond', 'Profond aussi', 'Encore')
    window.localStorage.setItem('KivaLensLocale', 'fr')
    try {
      open()
      importFile('un.json', [{ name: 'Trop profond', loan: { sector: deep } }])
      await screen.findByText(fr.searches_not_added_too_deep_one.replace('{names}', 'Trop profond'))
      cleanup()
      open()
      importFile('deux.json', [{ name: 'Profond aussi', loan: { sector: deep } }, { name: 'Encore', loan: { sector: deep } }])
      await screen.findByText(fr.searches_not_added_too_deep.replace('{names}', 'Profond aussi, Encore'))
    } finally {
      window.localStorage.removeItem('KivaLensLocale')
    }
  })
})
