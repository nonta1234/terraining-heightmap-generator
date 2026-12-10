// Saving to localStorage (ADR 0022 §3): one way for the app settings and the last project. A saved value is read once
// at the start (the caller checks it and merges it over its defaults); later changes are written 300 ms after the
// last one, and at once when the page goes away, so a change made just before closing the tab is not lost.

import { watch, type WatchSource } from 'vue'

export const SAVE_DELAY_MS = 300

/** The parsed value under a key; undefined when there is none or it is not JSON */
export const readStored = (key: string): unknown => {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? undefined : JSON.parse(raw) as unknown
  } catch {
    return undefined
  }
}

/**
 * Write `snapshot()` under the key whenever `source` (a reactive object, or a getter of several) changes; deep.
 * Returns saveNow, for a value that must be written before any change (a carried-over Ver2 setting)
 */
export const autoSave = (key: string, snapshot: () => unknown, source: WatchSource | object) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const saveNow = () => {
    clearTimeout(timer)
    timer = undefined
    try {
      localStorage.setItem(key, JSON.stringify(snapshot()))
    } catch {
      // Storage full or blocked (private mode): the value lives until the tab closes
    }
  }
  watch(source as WatchSource, () => {
    clearTimeout(timer)
    timer = setTimeout(saveNow, SAVE_DELAY_MS)
  }, { deep: true })
  window.addEventListener('pagehide', () => {
    if (timer !== undefined) saveNow()
  })
  return { saveNow }
}
