/**
 * The preview history in localStorage, newest first. Every change starts from the stored list, so that two browser tabs
 * do not drop each other's entries
 */
import { readStored } from './persist'
import { historyEntrySchema, type HistoryEntry } from '~/types/history'
import type { Area } from '~/types/area'

const STORAGE_KEY = 'terraining-history'
/** The oldest entries beyond this are dropped */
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

const write = (entries: HistoryEntry[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // Storage full or blocked (private mode): the stored history stays as it was
  }
}

/** The same place and shape, whatever the sources */
const sameArea = (a: Area, b: Area) =>
  a.lng === b.lng && a.lat === b.lat && a.sizeKm === b.sizeKm && a.angle === b.angle && a.preset === b.preset
  && a.resolution === b.resolution && a.resolutionH === b.resolutionH

/** Put an entry first, in place of an earlier one of the same area */
export const addHistory = (entry: HistoryEntry) =>
  write([entry, ...readHistory().filter(e => !sameArea(e.area, entry.area))].slice(0, HISTORY_LIMIT))

/** The shares of an entry, which may come after it (the water is fetched apart from the terrain) */
export const setHistoryShares = (at: number, shares: HistoryEntry['shares']) =>
  write(readHistory().map(e => (e.at === at ? { ...e, shares } : e)))
