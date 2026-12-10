// The app's confirm dialog (replaces window.confirm, user decision 2026-12-09: M3 basic dialog). One dialog for the
// whole app, mounted in AppShell; callers await the answer. A second request while one is open answers the first "no"

export interface ConfirmRequest {
  /** Headline, a question ("Discard the file?") */
  title: string
  /** What happens, and what cannot be undone */
  message: string
  /** The action button ("Discard", "Load", "Reset") */
  confirmLabel: string
}

interface Pending extends ConfirmRequest {
  resolve: (ok: boolean) => void
}

const pending = shallowRef<Pending>()

/** Ask before an action; resolves true when the user picks the action, false on Cancel / Esc */
export const confirmDialog = (request: ConfirmRequest) => new Promise<boolean>((resolve) => {
  pending.value?.resolve(false)
  pending.value = { ...request, resolve }
})

export const useConfirmDialog = () => {
  const answer = (ok: boolean) => {
    const p = pending.value
    pending.value = undefined
    p?.resolve(ok)
  }
  return { request: readonly(pending), answer }
}

/** A downloaded file not saved yet: no undo, the download would have to run again */
export const confirmDiscardFile = (name: string) => confirmDialog({
  title: 'Discard the file?',
  message: `${name} is not saved yet; getting it back needs another download.`,
  confirmLabel: 'Discard',
})
/** A new download replaces the files of the last one: asks only when some are not saved yet */
export const confirmReplaceFiles = async (names: string[]) => names.length === 0 || confirmDialog({
  title: names.length > 1 ? 'Replace the unsaved files?' : 'Replace the unsaved file?',
  message: `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} not saved yet. A new download discards ${names.length > 1 ? 'them' : 'it'}.`,
  confirmLabel: 'Download',
})
