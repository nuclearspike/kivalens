import { afterEach, describe, expect, it, vi } from 'vitest'
import { showConfirm, useDialogStore } from './dialog'

afterEach(() => useDialogStore.setState({ current: null, queue: [] }))

describe('a confirm whose message follows data still arriving (live)', () => {
  it('replaces the open message, and stops listening once answered', async () => {
    let push: ((message: string) => void) | undefined
    const stop = vi.fn()
    const answer = showConfirm('Counting…', { live: (setMessage) => ((push = setMessage), stop) })
    expect(useDialogStore.getState().current?.message).toBe('Counting…')
    push!('Switching would remove 3 loans.')
    expect(useDialogStore.getState().current?.message).toBe('Switching would remove 3 loans.')
    expect(stop).not.toHaveBeenCalled()
    useDialogStore.getState().resolveCurrent(true)
    await expect(answer).resolves.toBe(true)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('updates a queued dialog in place, and leaves the open one alone', () => {
    void showConfirm('First')
    let push: ((message: string) => void) | undefined
    void showConfirm('Second, counting…', { live: (setMessage) => void (push = setMessage) })
    push!('Second, counted.')
    expect(useDialogStore.getState().current?.message).toBe('First')
    expect(useDialogStore.getState().queue[0].message).toBe('Second, counted.')
  })
})
