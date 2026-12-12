// The DL folders of pages that are gone (closed, reloaded, crashed) are removed at the start (core/dl/tabStorage.ts):
// their files could no longer be saved, and they can be hundreds of MB. Not awaited: the app does not wait for it
import { cleanupDlStorage } from '~/core/dl/tabStorage'

export default defineNuxtPlugin(() => {
  void cleanupDlStorage()
})
