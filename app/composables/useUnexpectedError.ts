// Errors nothing else catches (an uncaught exception, an unhandled rejection, an error in a component): the latest one
// is shown in the status bar until the next Preview or download starts (user decision 2026-12-14). The errors the
// Preview and the downloads catch keep their own messages. Received by plugins/unexpectedErrors.client.ts

import { isCancelled } from '~/core/fetch/scheduler'

const message = ref('')

/** Longest message kept (the status bar scrolls it; a stack in a message would run on) */
const MAX_LENGTH = 200

/** Not shown: cancels and aborts, the browser's harmless ResizeObserver notice, a cross-origin error that says nothing */
const ignored = (e: unknown, text: string) =>
  isCancelled(e)
  || (e as Error | undefined)?.name === 'AbortError'
  || /^ResizeObserver loop/.test(text)
  || text === 'Script error.'

/** Text of a thrown value: `Name: message` (the name left out when it is plain Error) */
const textOf = (e: unknown) => {
  if (e instanceof Error) {
    const m = e.message || e.name
    return e.name && e.name !== 'Error' && !m.startsWith(e.name) ? `${e.name}: ${m}` : m
  }
  return typeof e === 'string' ? e : String(e)
}

export const reportUnexpectedError = (e: unknown) => {
  const text = textOf(e).replace(/^Uncaught /, '').trim()
  if (!text || ignored(e, text)) return
  const full = `Unexpected error: ${text}`
  message.value = full.length > MAX_LENGTH ? `${full.slice(0, MAX_LENGTH - 1)}…` : full
}

/** At the start of a Preview or a download */
export const clearUnexpectedError = () => {
  message.value = ''
}

export const useUnexpectedError = () => ({ message: readonly(message) })
