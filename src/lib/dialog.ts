import { create } from 'zustand'
import { reasonOf, reportProblem } from './reportProblem'

// ---------------------------------------------------------------------------
// Reusable imperative dialogs — styled-modal replacements for the browser's
// window.alert / window.confirm / window.prompt. Call the helpers anywhere
// (they return promises); a single <DialogHost> at the app root renders them.
// ---------------------------------------------------------------------------

export type DialogKind = 'alert' | 'confirm' | 'prompt'

export interface DialogRequest {
  id: number
  kind: DialogKind
  title?: string
  message: string
  /** prompt only */
  defaultValue?: string
  /** prompt only: textarea instead of a single-line input */
  multiline?: boolean
  confirmLabel: string
  cancelLabel: string
  /** confirm/danger styling for the primary button */
  danger?: boolean
  /** confirm only: the primary button takes focus, so Enter chooses it */
  focusConfirm?: boolean
  resolve: (value: string | boolean | null) => void
}

interface DialogStore {
  current: DialogRequest | null
  queue: DialogRequest[]
  enqueue: (req: DialogRequest) => void
  resolveCurrent: (value: string | boolean | null) => void
  /** Replaces the message of the dialog with this id, whether it is open or queued. */
  setMessage: (id: number, message: string) => void
}

let nextId = 1

export const useDialogStore = create<DialogStore>((set, get) => ({
  current: null,
  queue: [],
  enqueue: (req) =>
    set((s) =>
      s.current ? { queue: [...s.queue, req] } : { current: req },
    ),
  resolveCurrent: (value) => {
    get().current?.resolve(value)
    // Read the queue after resolving: what resolving runs (a live message stopping)
    // can update a queued dialog, and an earlier read would put back the old copy.
    const [next, ...rest] = get().queue
    set({ current: next ?? null, queue: rest })
  },
  setMessage: (id, message) =>
    set((s) => {
      const changed = (req: DialogRequest) => req.id === id && req.message !== message
      if (!(s.current && changed(s.current)) && !s.queue.some(changed)) return s
      return {
        current: s.current && changed(s.current) ? { ...s.current, message } : s.current,
        queue: s.queue.map((req) => (changed(req) ? { ...req, message } : req)),
      }
    }),
}))

/**
 * Keeps a dialog's message current while it is open or queued: called once as the
 * dialog is requested, with a function that replaces its message; what it returns
 * is called when the dialog closes.
 */
export type LiveMessage = (setMessage: (message: string) => void) => (() => void) | void

function request(
  partial: Omit<DialogRequest, 'id' | 'resolve'>,
  live?: LiveMessage,
): Promise<string | boolean | null> {
  return new Promise((resolve) => {
    const id = nextId++
    let closed = false
    let stop: (() => void) | void
    // A live message is a convenience: if it fails to start or to stop, the dialog
    // still opens, answers and closes, and the failure is reported.
    const stopLive = (unsubscribe: (() => void) | void) => {
      try {
        unsubscribe?.()
      } catch (error) {
        reportProblem(`dialog live message did not stop: ${reasonOf(error)}`)
      }
    }
    useDialogStore.getState().enqueue({
      ...partial,
      id,
      resolve: (value) => {
        closed = true
        stopLive(stop)
        resolve(value)
      },
    })
    if (live) {
      try {
        const unsubscribe = live((message) => useDialogStore.getState().setMessage(id, message))
        if (closed) stopLive(unsubscribe)
        else stop = unsubscribe
      } catch (error) {
        reportProblem(`dialog live message did not start: ${reasonOf(error)}`)
      }
    }
  })
}

export interface AlertOptions {
  title?: string
  confirmLabel?: string
}

export function showAlert(message: string, options: AlertOptions = {}): Promise<void> {
  return request({
    kind: 'alert',
    message,
    title: options.title,
    confirmLabel: options.confirmLabel ?? 'OK',
    cancelLabel: '',
  }).then(() => undefined)
}

export interface ConfirmOptions {
  title?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  /**
   * Focus the primary button, making it the default choice. Off unless asked:
   * a confirm that guards a destructive action must not be one keypress away.
   */
  focusConfirm?: boolean
  /** Message text that depends on data still arriving (see LiveMessage). */
  live?: LiveMessage
}

export function showConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  return request({
    kind: 'confirm',
    message,
    title: options.title,
    confirmLabel: options.confirmLabel ?? 'OK',
    cancelLabel: options.cancelLabel ?? 'Cancel',
    danger: options.danger,
    focusConfirm: options.focusConfirm,
  }, options.live).then((v) => v === true)
}

export interface PromptOptions {
  title?: string
  defaultValue?: string
  confirmLabel?: string
  cancelLabel?: string
  multiline?: boolean
}

/** Resolves to the entered string, or null if cancelled (like window.prompt). */
export function showPrompt(message: string, options: PromptOptions = {}): Promise<string | null> {
  return request({
    kind: 'prompt',
    message,
    title: options.title,
    defaultValue: options.defaultValue ?? '',
    multiline: options.multiline,
    confirmLabel: options.confirmLabel ?? 'OK',
    cancelLabel: options.cancelLabel ?? 'Cancel',
  }).then((v) => (typeof v === 'string' ? v : null))
}
