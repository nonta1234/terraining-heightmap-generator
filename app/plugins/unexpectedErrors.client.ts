// Errors nothing else catches, to the status bar (useUnexpectedError.ts). The console keeps them as before. Errors from
// browser extensions (their scripts run in the page) are not the app's and are left out
import { reportUnexpectedError } from '~/composables/useUnexpectedError'

const EXTENSION = /^(chrome|moz|safari-web|ms-browser)-extension:\/\//

const fromExtension = (file: string | undefined, e: unknown) =>
  EXTENSION.test(file ?? '') || /(chrome|moz|safari-web|ms-browser)-extension:\/\//.test((e as Error | undefined)?.stack ?? '')

export default defineNuxtPlugin((nuxtApp) => {
  window.addEventListener('error', (e) => {
    // A resource that failed to load (an <img>, a <script>) also comes here, without an error: not shown
    if (!(e instanceof ErrorEvent) || fromExtension(e.filename, e.error)) return
    reportUnexpectedError(e.error ?? e.message)
  })
  window.addEventListener('unhandledrejection', (e) => {
    if (fromExtension(undefined, e.reason)) return
    reportUnexpectedError(e.reason)
  })
  // Errors in components (render, watchers, hooks): Nuxt's errorHandler calls this hook
  nuxtApp.hook('vue:error', (error) => {
    reportUnexpectedError(error)
  })
})
