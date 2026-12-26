// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AskKivaLens from './AskKivaLens'
import { streamChat } from '../../api/aiChat'
import { useUtilsStore } from '../../stores'
import en from '../../i18n/locales/en'
import { escapesWithNoWindow } from '../../test/lateWork'

vi.mock('../../api/aiChat', async (original) => ({ ...(await original<typeof import('../../api/aiChat')>()), streamChat: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.mocked(streamChat).mockReset()
  vi.useRealTimers()
  useUtilsStore.setState({ askKlOpen: false, aiServerEnabled: null, aiWidgetDisabled: false })
})

describe('Ask KivaLens', () => {
  it('keeps the draft, pauses the Hide notice on focus and never sends a chat', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: true })))
    useUtilsStore.setState({ askKlOpen: true, aiServerEnabled: true })
    await act(async () => { render(<MemoryRouter><AskKivaLens /></MemoryRouter>) })
    fireEvent.change(screen.getByLabelText(en.message_kivalens_assistant), { target: { value: 'Unsent question' } })
    fireEvent.click(screen.getByRole('button', { name: en.minimize }))
    fireEvent.click(screen.getByRole('button', { name: en.hide }))
    const link = screen.getByRole('link', { name: 'Options → AI Assistant' })
    expect(screen.getByRole('status')).toHaveTextContent('You can show Ask KivaLens again in Options → AI Assistant.')
    act(() => link.focus())
    act(() => { vi.advanceTimersByTime(12000) })
    expect(link).toHaveFocus()
    act(() => link.blur())
    act(() => { vi.advanceTimersByTime(10000) })
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    act(() => useUtilsStore.getState().setAiWidgetDisabled(false))
    fireEvent.click(screen.getByRole('button', { name: en.open_kivalens_ai_assistant }))
    expect(screen.getByLabelText(en.message_kivalens_assistant)).toHaveValue('Unsent question')
    expect(streamChat).not.toHaveBeenCalled()
  })

  it('a chat closed while text is streaming in sets nothing afterwards, and nothing throws', async () => {
    // The page's frames, run when the test says.
    const frames: Array<FrameRequestCallback | null> = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames[id - 1] = null })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ enabled: true }), { status: 200 })))
    // The assistant starts answering, and is still answering when the chat goes.
    vi.mocked(streamChat).mockImplementation(async (_request, { onEvent }) => {
      onEvent({ type: 'token', text: 'Here are some loans' })
      await new Promise(() => {})
    })
    useUtilsStore.setState({ askKlOpen: true, aiServerEnabled: true })
    const { unmount } = render(
      <MemoryRouter>
        <AskKivaLens />
      </MemoryRouter>,
    )
    fireEvent.change(screen.getByLabelText(en.message_kivalens_assistant), { target: { value: 'Find me farming loans' } })
    act(() => { fireEvent.click(screen.getByRole('button', { name: en.send })) })
    expect(streamChat).toHaveBeenCalledTimes(1)
    unmount()
    expect(await escapesWithNoWindow(() => { for (const frame of frames) frame?.(0) })).toEqual([])
  })
})
