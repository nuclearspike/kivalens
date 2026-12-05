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

/** What a live dialog may rewrite while it is open or queued. */
export type DialogText = Partial<Pick<DialogRequest, 'message' | 'title' | 'confirmLabel' | 'cancelLabel'>>

interface DialogStore {
  current: DialogRequest | null
  queue: DialogRequest[]
  enqueue: (req: DialogRequest) => void
  resolveCurrent: (value: string | boolean | null) => void
  /** Answers the dialog with this id, open or queued; a dialog already answered is left alone. */
  resolveById: (id: number, value: string | boolean | null) => void
  /** Rewrites the text of the dialog with this id, open or queued; the same text changes nothing. */
  setText: (id: number, text: DialogText) => void
  /** Replaces the message of the dialog with this id, open or queued. */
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
    const answered = get().current
    if (!answered) return
    answered.resolve(value)
    // What resolving runs (a live message stopping) may already have moved the queue
    // on (an answer from inside it) or updated a queued dialog: read it afterwards, and
    // promote only if the answered dialog is still the one shown (by id: rewriting its
    // text makes a new object for the same dialog).
    if (get().current?.id !== answered.id) return
    const [next, ...rest] = get().queue
    set({ current: next ?? null, queue: rest })
  },
  resolveById: (id, value) => {
    const { current, queue } = get()
    if (current?.id === id) return get().resolveCurrent(value)
    const queued = queue.find((req) => req.id === id)
    if (!queued) return
    set({ queue: queue.filter((req) => req !== queued) })
    queued.resolve(value)
  },
  setText: (id, text) =>
    set((s) => {
      const fields = Object.entries(text) as [keyof DialogText, string | undefined][]
      const changed = (req: DialogRequest) => req.id === id && fields.some(([key, value]) => req[key] !== value)
      if (!(s.current && changed(s.current)) && !s.queue.some(changed)) return s
      return {
        current: s.current && changed(s.current) ? { ...s.current, ...text } : s.current,
        queue: s.queue.map((req) => (changed(req) ? { ...req, ...text } : req)),
      }
    }),
  setMessage: (id, message) => get().setText(id, { message }),
}))

/** What a live dialog's setup can do while the dialog is open or queued. */
export interface LiveControls {
  /** Rewrites the title, message or button labels. */
  setText: (text: DialogText) => void
  /** Answers the dialog, for a question the page has settled meanwhile. */
  close: (value: boolean) => void
}

/**
 * Keeps a dialog's text current while it is open or queued: called once as the
 * dialog is requested, with a function that replaces its message and the controls
 * above; what it returns is called when the dialog closes, however it closes.
 */
export type LiveMessage = (setMessage: (message: string) => void, controls: LiveControls) => (() => void) | void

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
      // Answered once: a second answer (from inside the first, say) is ignored.
      resolve: (value) => {
        if (closed) return
        closed = true
        stopLive(stop)
        resolve(value)
      },
    })
    if (live) {
      try {
        const store = useDialogStore.getState()
        const unsubscribe = live((message) => store.setMessage(id, message), {
          setText: (text) => store.setText(id, text),
          close: (value) => store.resolveById(id, value),
        })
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
