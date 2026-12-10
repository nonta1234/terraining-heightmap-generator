// Area depth correction points (ADR 0007): edited in the 2D view only, corners stay at the corners. The points follow
// the range only when Preview is pressed (§4), and are put back when that Preview is cancelled or fails.

import { CORNER_COUNT, defaultDepthPoints, DEPTH_CORRECTION_LIMIT, updatePointsForRange, type DepthPoint, type PointRange } from '~/core/water/depthCorrection'
import { correction, lastRange, pipelineVersion, selectedPoint } from './state'

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
/** Depth of the selected point; a new point takes it too */
export const selectedDepth = computed({
  get: () => correction.points[selectedPoint.value]?.depth ?? 0,
  set: (v: number) => {
    const p = correction.points[selectedPoint.value]
    if (p) p.depth = Math.min(Math.max(Math.round(v || 0), 0), DEPTH_CORRECTION_LIMIT)
  },
})
/** Add a point at normalized coordinates (x right, y down, 0..1) and select it */
export const addPoint = (x: number, y: number) => {
  if (x < 0 || x > 1 || y < 0 || y > 1) return
  correction.points.push({ x, y, depth: selectedDepth.value })
  selectedPoint.value = correction.points.length - 1
}
export const movePoint = (i: number, x: number, y: number) => {
  const p = correction.points[i]
  if (!p || i < CORNER_COUNT) return
  p.x = clamp01(x)
  p.y = clamp01(y)
}
/** Corners cannot be removed (no undo or confirmation, ADR 0015 §2) */
export const removePoint = (i: number) => {
  if (i < CORNER_COUNT || i >= correction.points.length) return
  correction.points.splice(i, 1)
  selectedPoint.value = -1
}
export const resetCorrection = () => {
  correction.points = defaultDepthPoints()
  selectedPoint.value = -1
}

/** Called by Preview with its range: rotate the points with it, or reset them for another center or size */
export const stagesOnPreviewStart = (range: PointRange) => {
  if (lastRange.value) {
    const u = updatePointsForRange(lastRange.value, range, correction.points)
    if (u.kind !== 'same') {
      correction.points = u.points
      selectedPoint.value = -1
    }
  }
  lastRange.value = range
}
/** The points and their range before a Preview moves them, to put back when that Preview is cancelled or fails */
export interface StagesRangeState {
  points: DepthPoint[]
  selected: number
  range: PointRange | undefined
  version: number
}
export const stagesSaveRange = (): StagesRangeState => ({
  points: correction.points.map(p => ({ ...p })),
  selected: selectedPoint.value,
  range: lastRange.value,
  version: pipelineVersion.value,
})
export const stagesRestoreRange = (state: StagesRangeState) => {
  // A project loaded or reset meanwhile wins: its points stay
  if (state.version !== pipelineVersion.value) return
  correction.points = state.points
  selectedPoint.value = state.selected
  lastRange.value = state.range
}
/** What the next Preview will do to the points (shown on the Map tab before pressing it): a warning when points are lost */
export const pointsNotice = (range: PointRange): { text: string, warning: boolean } | undefined => {
  if (!lastRange.value) return undefined
  const u = updatePointsForRange(lastRange.value, range, correction.points)
  if (u.kind === 'cleared') {
    return u.lost > 0
      ? { text: `The center or size changed: Preview will reset the depth correction points (${u.lost} lost).`, warning: true }
      : undefined
  }
  if (u.kind === 'rotated' && u.dropped > 0) {
    return { text: `The rotation changed: Preview will drop ${u.dropped} depth correction point(s) that fall outside the area.`, warning: true }
  }
  return undefined
}
