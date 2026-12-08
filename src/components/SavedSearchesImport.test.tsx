// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SavedSearches } from './SavedSearches'
import DialogHost from './DialogHost'
import { useCriteriaStore } from '../stores'
import { useDialogStore } from '../lib/dialog'
import en from '../i18n/locales/en'

// A file and a pasted document go through the same steps as a shared link (SharedSearchLink.test.tsx):
// every search in the document is kept under a name of its own, and a search the store cannot hold
// is named rather than lost without a word (Codex round 4 on 3186d57d). The page then says what each
// search came to, under the import buttons, without a dialog to close.

const open = () =>
  render(
    <MemoryRouter initialEntries={['/saved']}>
      <DialogHost />
      <Routes>
        <Route path="/saved" element={<SavedSearches />} />
      </Routes>
    </MemoryRouter>,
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
    made.push('File kept', 'File too deep')
    open()
    importFile('mine.json', [{ name: 'File kept', loan: { sector: 'Food' } }, { name: 'File too deep', loan: { sector: deep } }])
    await screen.findByText(en.searches_not_added_too_deep.replace('{names}', 'File too deep'))
    expect(screen.getByRole('status')).toHaveTextContent('Added 1 search: File kept.')
    expect([loanOf('File kept'), loanOf('File too deep')]).toEqual([{ sector: 'Food' }, undefined])
  })

  it('lets a report of searches all kept go after a moment, and keeps one that names a search not kept', async () => {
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
    expect(screen.getByRole('status')).toHaveTextContent(en.searches_not_added_too_deep.replace('{names}', 'File too deep'))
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
    made.push('Pasted kept', 'Pasted too deep')
    open()
    fireEvent.click(screen.getByRole('button', { name: en.import_json_ellipsis }))
    const searches = [{ name: 'Pasted kept', loan: { sector: 'Food' } }, { name: 'Pasted too deep', loan: { sector: deep } }]
    fireEvent.change(await screen.findByPlaceholderText(en.paste_json_here_ellipsis), { target: { value: JSON.stringify(searches) } })
    fireEvent.click(screen.getByRole('button', { name: en.import }))
    await screen.findByText(en.searches_not_added_too_deep.replace('{names}', 'Pasted too deep'))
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
