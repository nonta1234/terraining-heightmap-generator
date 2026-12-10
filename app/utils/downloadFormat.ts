// Readouts of the Download tab: durations, file sizes and the states of the progress squares

/** Time as number / unit pairs, so the units get the dimmed unit style */
export const durationParts = (ms: number): { value: string, unit: string }[] => ms < 60_000
  ? [{ value: (ms / 1000).toFixed(1), unit: 's' }]
  : [{ value: String(Math.floor(ms / 60_000)), unit: 'min' }, { value: String(Math.round(ms % 60_000 / 1000)), unit: 's' }]

export const formatFileSize = (bytes: number) => bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`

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
