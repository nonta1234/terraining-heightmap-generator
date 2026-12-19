// The preview history: its list, and the entry of a running Preview. The entry is stored once the terrain came to the
// end; its shares and its map picture may come later.

import { addHistory, HISTORY_LIMIT, readHistory, removeHistory, sameArea, updateHistory } from '~/core/storage/history'
import { makeThumbnail } from '~/core/mapImage/thumbnail'
import { fetchedShares, fetchedRange } from './layers'
import { areaHeightKm, mapSpec } from '~/utils/const'
import { clone } from '~/utils/clone'
import type { Area } from '~/types/area'
import type { HistoryEntry } from '~/types/history'

/** The stored entries, newest first (replaced as a whole) */
const entries = shallowRef<HistoryEntry[]>(readHistory())

/** The last change could not be saved (storage full or blocked) */
const unsaved = ref(false)

/**
 * Show what is stored after a change. `late`: a part that came after its entry, which does not take back the notice of
 * an earlier failure
 */
const keep = (r: ReturnType<typeof addHistory>, late = false) => {
  entries.value = r.entries
  if (!r.saved || !late) unsaved.value = !r.saved
  return r.saved
}

/** What the list can be ordered by */
const SORT_VALUES = {
  date: e => e.at,
  lng: e => e.area.lng,
  lat: e => e.area.lat,
  water: e => e.shares?.water,
  flat: e => e.shares?.flat,
  hilly: e => e.shares?.hilly,
  steep: e => e.shares?.steep,
} satisfies Record<string, (e: HistoryEntry) => number | undefined>
export type HistorySortKey = keyof typeof SORT_VALUES

/** Newest first when the page opens; kept while it is open (the panel goes away with its tab) */
const sortKey = ref<HistorySortKey>('date')
/** Lowest first */
const sortUp = ref(false)

/**
 * The entries on top: those pinned when the tab was opened or the order was last changed. One pinned or unpinned since
 * then stays where it is: if it moved at once, the next one would come up under the pointer and the click would seem to do nothing
 */
const onTop = shallowRef(new Set<number>())
const gatherPinned = () => {
  onTop.value = new Set(entries.value.filter(e => e.pinned).map(e => e.at))
}
watch([sortKey, sortUp], gatherPinned, { flush: 'sync' })

/** Pinned entries first (onTop). Entries without the value (no shares) go last both ways; equal ones stay newest first */
const sorted = computed(() => {
  const value: (e: HistoryEntry) => number | undefined = SORT_VALUES[sortKey.value]
  return [...entries.value].sort((a, b) => {
    const top = Number(onTop.value.has(b.at)) - Number(onTop.value.has(a.at))
    if (top) return top
    const [x, y] = [value(a), value(b)]
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined)
    return sortUp.value ? x - y : y - x
  })
})

/** A history that cannot be kept must not fail the Preview it is about */
const guarded = (f: () => void) => () => {
  try {
    f()
  } catch (e) {
    console.warn('Preview history:', e instanceof Error ? e.message : e)
  }
}

/** The map picture of an entry, unless it took over the one of an earlier Preview of the same area */
const addPicture = async (at: number, area: Area) => {
  if (entries.value.find(e => e.at === at)?.image) return
  try {
    const image = await makeThumbnail({ ...area, heightKm: areaHeightKm(area) })
    keep(updateHistory(at, { image }), true)
  } catch (e) {
    console.warn('Preview history: no map picture:', e instanceof Error ? e.message : e)
  }
}

/** Call when a Preview starts: the area may be edited while it runs */
export const historyEntryOf = () => {
  const area = clone(useArea())
  let at: number | undefined
  const shares = () => fetchedShares(mapSpec[area.preset].grid.play)
  return {
    /** The terrain is there (and is what the viewer shows) */
    terrainDone: guarded(() => {
      const range = fetchedRange()
      if (!range) return
      const now = Date.now()
      // Not stored: nothing to add the shares and the picture to
      if (!keep(addHistory({ at: now, area, range, shares: shares() }))) return
      at = now
      void addPicture(now, area)
    }),
    /** The water is there: the shares, when the entry was stored without them */
    waterDone: guarded(() => {
      if (at === undefined) return // terrainDone takes them, or could not store the entry
      const now = shares()
      if (now) keep(updateHistory(at, { shares: now }), true)
    }),
  }
}

/** The history for the History tab */
export const usePreviewHistory = () => {
  const area = useArea()
  const hc = useHeightConversion()
  const areaEdit = useAreaEdit()
  // Another browser tab may have added some
  onBeforeMount(() => {
    entries.value = readHistory()
    gatherPinned()
  })

  return {
    /** In the chosen order */
    entries: sorted,
    sortKey,
    sortUp,
    limit: HISTORY_LIMIT,
    unsaved: readonly(unsaved),
    /** The area on the map is the one of this entry */
    isCurrent: (e: HistoryEntry) => sameArea(e.area, area),
    /** Put the area back on the map; nothing is fetched until Preview */
    open: (e: HistoryEntry) => {
      // As a change of the preset on the Map tab
      if (e.area.preset !== area.preset) hc.elevationScale = mapSpec[e.area.preset].defaultEs
      Object.assign(area, clone(e.area))
      areaEdit.applyArea()
    },
    /** Something is there for clear() */
    clearable: computed(() => entries.value.some(e => !e.pinned)),
    setPinned: (at: number, on: boolean) => {
      keep(updateHistory(at, { pinned: on || undefined }))
    },
    remove: (at: number) => {
      keep(removeHistory(at))
    },
    clear: async () => {
      if (!await confirmDialog({
        title: 'Clear the history?',
        message: entries.value.some(e => e.pinned)
          ? 'Every entry that is not pinned is removed. This cannot be undone.'
          : 'Every entry is removed. This cannot be undone.',
        confirmLabel: 'Clear',
      })) return
      keep(removeHistory())
    },
  }
}
