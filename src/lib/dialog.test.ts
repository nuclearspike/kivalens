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

describe('a live message that fails', () => {
  it('still opens, answers and closes when it throws as it starts', async () => {
    const answer = showConfirm('Counting…', {
      live: () => {
        throw new Error('no store')
      },
    })
    expect(useDialogStore.getState().current?.message).toBe('Counting…')
    useDialogStore.getState().resolveCurrent(false)
    await expect(answer).resolves.toBe(false)
  })

  it('still answers, and shows the next dialog, when it throws as it stops', async () => {
    const answer = showConfirm('First', {
      live: () => () => {
        throw new Error('already gone')
      },
    })
    void showConfirm('Second')
    useDialogStore.getState().resolveCurrent(true)
    await expect(answer).resolves.toBe(true)
    expect(useDialogStore.getState().current?.message).toBe('Second')
  })

  it('keeps an update to the next dialog made while the open one closes', () => {
    let pushSecond: ((message: string) => void) | undefined
    void showConfirm('First', { live: () => () => pushSecond?.('Second, counted.') })
    void showConfirm('Second, counting…', { live: (setMessage) => void (pushSecond = setMessage) })
    useDialogStore.getState().resolveCurrent(true)
    expect(useDialogStore.getState().current?.message).toBe('Second, counted.')
  })

  it('changes nothing when the message is the same', () => {
    let push: ((message: string) => void) | undefined
    void showConfirm('Same', { live: (setMessage) => void (push = setMessage) })
    const before = useDialogStore.getState()
    push!('Same')
    expect(useDialogStore.getState()).toBe(before)
  })
})
