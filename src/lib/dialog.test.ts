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

describe('a live dialog the page answers or rewrites', () => {
  it('closes itself when the page settles the question, open or queued', async () => {
    let closeFirst: ((value: boolean) => void) | undefined
    let closeSecond: ((value: boolean) => void) | undefined
    const first = showConfirm('First', { live: (_set, { close }) => void (closeFirst = close) })
    const second = showConfirm('Second', { live: (_set, { close }) => void (closeSecond = close) })
    closeSecond!(true)
    await expect(second).resolves.toBe(true)
    expect(useDialogStore.getState().current?.message).toBe('First')
    expect(useDialogStore.getState().queue).toHaveLength(0)
    closeFirst!(false)
    await expect(first).resolves.toBe(false)
    expect(useDialogStore.getState().current).toBeNull()
  })

  it('rewrites its title and button labels', () => {
    let setText: ((text: { title?: string; cancelLabel?: string }) => void) | undefined
    void showConfirm('Body', { title: 'Old', cancelLabel: 'Keep Direct Only', live: (_set, controls) => void (setText = controls.setText) })
    setText!({ title: 'New', cancelLabel: 'Keep MFI and Direct' })
    expect(useDialogStore.getState().current).toMatchObject({ title: 'New', cancelLabel: 'Keep MFI and Direct', message: 'Body' })
  })

  it('is answered once, and an answer from inside the first moves the queue on once', async () => {
    const stop = vi.fn(() => useDialogStore.getState().resolveCurrent(false))
    const a = showConfirm('A', { live: () => stop })
    const b = showConfirm('B')
    void showConfirm('C')
    useDialogStore.getState().resolveCurrent(true)
    await expect(a).resolves.toBe(true)
    expect(stop).toHaveBeenCalledTimes(1)
    // The answer from inside A's stop reached A again (ignored) and showed B; B is not skipped.
    expect(useDialogStore.getState().current?.message).toBe('B')
    expect(useDialogStore.getState().queue.map((r) => r.message)).toEqual(['C'])
    useDialogStore.getState().resolveCurrent(true)
    await expect(b).resolves.toBe(true)
  })
})

describe('a dialog that rewrites itself as it closes', () => {
  it('still moves the queue on, and an answered dialog is not rewritten', async () => {
    let push: ((message: string) => void) | undefined
    // The stop rewrites the dialog still shown, through the store (a new object, the same dialog).
    const rewriteShown = () => {
      const shown = useDialogStore.getState().current!
      useDialogStore.getState().setMessage(shown.id, `${shown.message}, closing`)
    }
    const a = showConfirm('A', { live: (setMessage) => ((push = setMessage), rewriteShown) })
    void showConfirm('B')
    useDialogStore.getState().resolveCurrent(true)
    await expect(a).resolves.toBe(true)
    expect(useDialogStore.getState().current?.message).toBe('B')
    push!('A again')
    expect(useDialogStore.getState().current?.message).toBe('B')
  })
})
