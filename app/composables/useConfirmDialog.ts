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
