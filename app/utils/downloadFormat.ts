// Readouts of the Download tab: durations, file sizes and the states of the progress squares

/**
 * Time as number / unit pairs, so the units get the dimmed unit style. Rounded before choosing the unit, so 59.96 s
 * reads 1 min 0 s and 119.7 s 2 min 0 s (not 60.0 s, 1 min 60 s)
 */
export const durationParts = (ms: number): { value: string, unit: string }[] => {
  const tenths = Math.round(ms / 100)
  if (tenths < 600) return [{ value: (tenths / 10).toFixed(1), unit: 's' }]
  const s = Math.round(ms / 1000)
  return [{ value: String(Math.floor(s / 60)), unit: 'min' }, { value: String(s % 60), unit: 's' }]
}

/** KB below 1 MB, else MB; rounded before choosing the unit, so just under 1 MB reads 1.0 MB (not 1024 KB) */
export const formatFileSize = (bytes: number) => Math.round(bytes / 1024) < 1024
  ? `${Math.round(bytes / 1024)} KB`
  : `${(bytes / 1024 ** 2).toFixed(1)} MB`

/** Tooltip of a progress square (a heightmap chunk or a map image tile) */
export const PROGRESS_STATE_LABEL: Record<string, string> = {
  waiting: 'Waiting',
  fetching: 'Fetching',
  processing: 'Processing',
  retrying: 'Retrying',
  done: 'Done',
  retried: 'Done after a retry',
}

/** Squares finished, with or without a retry */
export const countDone = (states: readonly string[]) => states.filter(c => c === 'done' || c === 'retried').length

/** Icon paths of the Download tab's buttons */
export const DOWNLOAD_ICONS = {
  save: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  discard: 'M5 7h14M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3',
  recheck: 'M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4',
} as const
