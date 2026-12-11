/**
 * The id of this page's DL folder (opfs.ts), main thread only. The page holds a Web Lock named by the id while it
 * lives (the browser releases it when the tab closes, reloads or crashes), so that the cleanup at the start of another
 * page can tell the folders still in use from the ones left behind
 */
import { removeGoneDlDirs } from './opfs'

const LOCK_PREFIX = 'terraining-dl:'
let id: string | undefined

/** This page's id; the first call takes the lock, which is never released here */
export const dlStorageId = () => {
  if (!id) {
    id = crypto.randomUUID()
    void navigator.locks?.request(LOCK_PREFIX + id, () => new Promise<never>(() => {}))
  }
  return id
}

/**
 * Remove the DL folders of pages that are gone. Without Web Locks nothing is removed (a folder in use could not be
 * told), and a storage that cannot be opened (private mode) is left alone
 */
export const cleanupDlStorage = async () => {
  const locks = navigator.locks
  if (!locks || !navigator.storage?.getDirectory) return
  const mine = dlStorageId()
  try {
    await removeGoneDlDirs(async (page) => {
      if (page === mine) return true
      const { held = [] } = await locks.query()
      return held.some(l => l.name === LOCK_PREFIX + page)
    })
  } catch {
    // The storage could not be read: try again on the next start
  }
}
