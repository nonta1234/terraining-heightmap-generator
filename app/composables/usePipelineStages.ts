// Settings of the fixed-order pipeline stages (ADR 0015) edited on the Modify tab. The state lives out of any component
// (pipeline/state.ts), so it survives tab switches; usePreviewSession hands over the viewer and the data of the last
// Preview (bindStages) and calls the hooks below when they change. One direction only: this module never imports the
// session. The pieces:
// - pipeline/state.ts: the settings of every stage and the viewer binding
// - pipeline/erosionRunner.ts: stage 4 in the worker, its cache and stale state
// - pipeline/depthPoints.ts: editing the depth correction points and following the Preview range
// - pipeline/snapshot.ts: the pipeline as one value, for the project (ADR 0014)
// This file pushes the settings to the viewer, resets the parameters and puts the pieces together.

import { EFFECT_DEFAULTS } from '~/core/effects/params'
import { EROSION_DEFAULTS } from '~/core/effects/erosion'
import { correctionOnGrid } from '~/core/water/depthCorrection'
import { GULLY_STRENGTH, SEABED_NOISE_AMPLITUDE_M } from '~/core/water/seabedDetail'
import { correction, correctionBlocked, DEFAULT_LINE_WIDTH, defaultWaterStage, effects, erosion, grid, selectedPoints, shownWaterOptions, view, water, waterStage } from './pipeline/state'
import { erosionActive, erosionError, erosionOnDem, erosionOnSettled, erosionOnWater, erosionProgress, erosionRunning, erosionStale, updateErosion } from './pipeline/erosionRunner'
import { addPoint, movePoints, pointsNotice, removePoints, resetCorrection, selectedDepth, selectPoints } from './pipeline/depthPoints'
import { applyPipeline, pipelineState, resetPipeline } from './pipeline/snapshot'
import { clone } from '~/utils/clone'
import type { SeabedDetailWeights } from '~/types/water'

export { bindStages, defaultWaterStage, type StageContext } from './pipeline/state'
export { stagesOnPreviewStart, stagesRestoreRange, stagesSaveRange } from './pipeline/depthPoints'
export { defaultPipeline } from './pipeline/snapshot'

type StageId = 'blurSharpen' | 'noise' | 'erosion' | 'seabedDepth' | 'waterSlope'
/** Stage open on the Modify tab (the preview edits the depth points only on Seabed & Depth) */
const currentStage = ref<StageId>('blurSharpen')

// ---------- Pushing to the viewer ----------
const pushEffects = () => view()?.setEffects(clone(effects))
const pushWater = () => {
  const v = view()
  if (!v) return
  v.setShowCorrection(correction.contours)
  const { thinWater, waterLines, lineWidth } = shownWaterOptions.value ?? water
  v.setThinWater(thinWater)
  v.setWaterLines(waterLines, lineWidth)
  v.setWaterStage(clone(waterStage))
}
/** The correction is used: on, and the Preview in the viewer is without Bathymetry */
const correctionActive = computed(() => correction.enabled && !correctionBlocked.value)
let correctionFrame = 0
/** Correction samples of the last push, written again on the next one (17 MB at 2096², pushed on every drag frame) */
let correctionBuffer: Float32Array | undefined
const pushCorrection = () => {
  if (correctionFrame) return
  correctionFrame = requestAnimationFrame(() => {
    correctionFrame = 0
    const g = grid()
    const v = view()
    if (!v || !g) return
    const active = correctionActive.value && correction.points.some(p => p.depth !== 0)
    if (active) {
      correctionBuffer = correctionOnGrid(correction.points, g, correctionBuffer)
      v.setDepthCorrection(g, correctionBuffer)
    } else {
      v.setDepthCorrection(g, null)
    }
  })
}

watch(effects, pushEffects, { deep: true })
watch([waterStage, water, shownWaterOptions], pushWater, { deep: true })
watch(() => [correctionActive.value, correction.points], pushCorrection, { deep: true })
watch(() => correction.contours, v => view()?.setShowCorrection(v))

// ---------- Hooks called by the session ----------
/** A new viewer: give it every stage */
export const stagesOnView = () => {
  pushEffects()
  pushWater()
}
/** A new preview DEM (also the interim one): the erosion result belongs to the old input */
export const stagesOnDem = () => {
  erosionOnDem()
  pushEffects()
  pushCorrection()
}
/** Water layers of the preview DEM's grid are there: the water stages and the erosion mask */
export const stagesOnWater = () => {
  erosionOnWater()
  pushWater()
}
/** No more terrain or water is coming for the viewer (a Preview ended, or the last one was put back) */
export const stagesOnSettled = () => erosionOnSettled()

// ---------- Resets: the parameters go back to the defaults, the on / off switches stay (ADR 0015 §2) ----------
const resetBlur = () => Object.assign(effects.blur, { ...EFFECT_DEFAULTS.blur, enabled: effects.blur.enabled })
const resetSharpen = () => Object.assign(effects.sharpen, { ...EFFECT_DEFAULTS.sharpen, enabled: effects.sharpen.enabled })
const resetNoise = () => Object.assign(effects.noise, { ...EFFECT_DEFAULTS.noise, enabled: effects.noise.enabled })
const resetHydraulic = () => {
  const { rain, maxTravel, brushRadius, strength, carry, seed } = EROSION_DEFAULTS
  Object.assign(erosion, { rain, maxTravel, brushRadius, strength, carry, seed })
}
const resetThermal = () => {
  erosion.talusAngle = EROSION_DEFAULTS.talusAngle
}
/** Depths of both water kinds and the land offset */
const resetDepth = () => {
  const d = defaultWaterStage()
  waterStage.depthOcean = d.depthOcean
  waterStage.depthFresh = d.depthFresh
  waterStage.landOffset = d.landOffset
}
/** Shore profiles of both water kinds */
const resetProfile = () => {
  const d = defaultWaterStage()
  waterStage.ocean = d.ocean
  waterStage.fresh = d.fresh
}
const resetWaterLines = () => {
  water.lineWidth = DEFAULT_LINE_WIDTH
}

/** Seabed detail weights in use (both 0 = off); applied by the preview session on the seabed */
export const seabedDetailWeights = computed<SeabedDetailWeights>(() => ({
  gullies: GULLY_STRENGTH[water.seabedDetail],
  noise: SEABED_NOISE_AMPLITUDE_M[water.seabedNoise],
}))

export const usePipelineStages = () => ({
  seabedDetailWeights,
  effects,
  erosion,
  waterStage,
  water,
  correction,
  correctionActive,
  correctionBlocked: readonly(correctionBlocked),
  erosionActive,
  erosionRunning: readonly(erosionRunning),
  erosionProgress: readonly(erosionProgress),
  erosionError: readonly(erosionError),
  erosionStale,
  updateErosion,
  resetBlur,
  resetSharpen,
  resetNoise,
  resetHydraulic,
  resetThermal,
  resetDepth,
  resetCorrection,
  resetProfile,
  resetWaterLines,
  currentStage,
  selectedPoints,
  selectedDepth,
  selectPoints,
  addPoint,
  movePoints,
  removePoints,
  pointsNotice,
  pipelineState,
  applyPipeline,
  resetPipeline,
})
