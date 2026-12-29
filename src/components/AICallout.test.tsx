// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import AICallout from './AICallout'
import { useUtilsStore } from '../stores/utilsStore'

afterEach(() => {
  cleanup()
  useUtilsStore.getState().clearCallout()
})

it('shows the Religion callout when the Search page mounts after the chat event', async () => {
  const { container } = render(<AICallout />)
  act(() => useUtilsStore.getState().showCallout('crit-religion', 'Set the Religion filter here.'))
  expect(screen.queryByText('Set the Religion filter here.')).toBeNull()

  const hidden = document.createElement('div')
  hidden.dataset.aikl = 'crit-religion'
  hidden.hidden = true
  hidden.scrollIntoView = vi.fn()
  container.append(hidden)
  const target = document.createElement('div')
  target.dataset.aikl = 'crit-religion'
  target.getClientRects = () => ({ length: 1 }) as DOMRectList
  target.scrollIntoView = vi.fn()
  container.append(target)

  const callout = await screen.findByText('Set the Religion filter here.')
  expect(hidden.scrollIntoView).not.toHaveBeenCalled()
  expect(target.scrollIntoView).toHaveBeenCalledOnce()
  fireEvent.click(callout)
  expect(screen.queryByText('Set the Religion filter here.')).toBeNull()
})
