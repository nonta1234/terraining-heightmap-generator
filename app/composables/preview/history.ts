// The history entry of a running Preview: the map picture and the area are taken when it starts (the map is hidden right
// after), the entry is stored once the terrain came to the end, and gets its shares when the water is there too.

import { addHistory, setHistoryShares } from '~/core/storage/history'
import { captureMap } from '../map/snapshot'
import { fetchedShares, fetchedRange } from './layers'
import { mapSpec } from '~/utils/const'
import { clone } from '~/utils/clone'

/** A history that cannot be kept must not fail the Preview it is about */
const guarded = (f: () => void) => () => {
  try {
    f()
  } catch (e) {
    console.warn('Preview history:', e instanceof Error ? e.message : e)
  }
}

/** Call in the task that starts the Preview */
export const historyEntryOf = () => {
  const area = clone(useArea())
  const picture = captureMap()
  let at: number | undefined
  let storing: Promise<void> | undefined
  const shares = () => fetchedShares(mapSpec[area.preset].grid.play)
  return {
    /** The terrain is there (and is what the viewer shows) */
    terrainDone: guarded(() => {
      const range = fetchedRange()
      if (!range) return
      const id = at = Date.now()
      const now = shares()
      storing = picture.then(image => addHistory({ at: id, area, image, range, shares: now }))
    }),
    /** The water is there: the shares, when the entry was stored without them */
    waterDone: guarded(() => {
      const id = at
      if (id === undefined) return // terrainDone takes them
      const now = shares()
      if (now) void storing?.then(() => setHistoryShares(id, now))
    }),
  }
}
