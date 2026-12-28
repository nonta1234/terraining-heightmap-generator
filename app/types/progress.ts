// Progress lines (ProgressLine.vue)

/**
 * Where a progress line is, 0–1: `at` is what is known to be done; until the next report the line moves slowly toward
 * `upTo`, for the steps that cannot tell how far they are. The next report must not be below `upTo`
 */
export interface BarPosition {
  at: number
  upTo: number
}
