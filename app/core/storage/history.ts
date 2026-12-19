/**
 * The preview history in localStorage, newest first. Every change starts from the stored list, so that two browser tabs
 * do not drop each other's entries
 */
import { readStored } from './persist'
import { historyEntrySchema, type HistoryEntry } from '~/types/history'
import type { Area } from '~/types/area'

const STORAGE_KEY = 'terraining-history'
/** The oldest entries beyond this are dropped; pinned ones stay and do not count */
export const HISTORY_LIMIT = 20

/** The stored entries; those that do not read as one are left out */
export const readHistory = (): HistoryEntry[] => {
  const stored = readStored(STORAGE_KEY)
  if (!Array.isArray(stored)) return []
  return stored.flatMap((v) => {
    const r = historyEntrySchema.safeParse(v)
    return r.success ? [r.data] : []
  })
}

interface HistoryWrite {
  /** What is stored afterwards */
  entries: HistoryEntry[]
  /** false: storage full or blocked (private mode), the stored history stayed as it was */
  saved: boolean
}

const write = (entries: HistoryEntry[]): HistoryWrite => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
    return { entries, saved: true }
  } catch {
    return { entries: readHistory(), saved: false }
  }
}

/** The same place and shape, whatever the sources */
export const sameArea = (a: Area, b: Area) =>
  a.lng === b.lng && a.lat === b.lat && a.sizeKm === b.sizeKm && a.angle === b.angle && a.preset === b.preset
  && a.resolution === b.resolution && a.resolutionH === b.resolutionH

// Each returns the new list and whether it could be saved

/** Put an entry first, in place of an earlier one of the same area, whose picture and pin it takes over */
export const addHistory = (entry: HistoryEntry) => {
  const stored = readHistory()
  const last = stored.find(e => sameArea(e.area, entry.area))
  const next = { ...entry, image: entry.image ?? last?.image, pinned: last?.pinned }
  let count = 0
  return write([next, ...stored.filter(e => !sameArea(e.area, entry.area))].filter(e => e.pinned || ++count <= HISTORY_LIMIT))
}

/** What came after the entry was stored: the shares (the water is fetched apart from the terrain) or the picture; or the pin */
export const updateHistory = (at: number, patch: Partial<Pick<HistoryEntry, 'shares' | 'image' | 'pinned'>>) =>
  write(readHistory().map(e => (e.at === at ? { ...e, ...patch } : e)))

/** Remove one entry, or all that are not pinned */
export const removeHistory = (at?: number) =>
  write(readHistory().filter(e => (at === undefined ? e.pinned : e.at !== at)))
