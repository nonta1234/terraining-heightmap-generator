// Settings of the fixed-order pipeline stages (ADR 0015) edited on the Modify tab. The state lives here, out
// of any component, so it survives tab switches; usePreviewSession hands over the viewer and the data of the last
// Preview (bindStages) and calls the hooks below when they change. One direction only: this module never imports the
// session.
// Saved as the pipeline part of the last project (ADR 0014; the area is in the map settings), and exported / imported
// with the project file (useProject)

import { EFFECT_DEFAULTS, type EffectParams } from '~/core/effects/params'
import { EROSION_DEFAULTS, type ErosionParams } from '~/core/effects/erosion'
import { cancelErosion, erode } from '~/core/clients/erosionClient'
import { PROFILE_PRESETS } from '~/core/water/profile'
import { CORNER_COUNT, correctionOnGrid, defaultDepthPoints, DEPTH_CORRECTION_LIMIT, updatePointsForRange, type DepthPoint, type PointRange } from '~/core/water/depthCorrection'
import type { SampleGrid } from '~/core/grid/sampleGrid'
import type { TerrainView, WaterStageParams } from '~/core/preview/TerrainView'
import { parsePipeline, pipelineFromVer2, type ProjectPipeline } from '~/core/project/projectFile'
import { GULLY_STRENGTH, SEABED_NOISE_AMPLITUDE_M, type SeabedDetailWeights } from '~/core/water/seabedDetail'

/** What the session gives this module: the viewer and the last Preview's grid and water mask, when there */
export interface StageContext {
  view: () => TerrainView | undefined
  grid: () => SampleGrid | undefined
  /** Water mask of the same grid (erosion leaves water alone) */
  waterMask: () => Uint8Array | null
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/** Water stage defaults from Ver2: depth 40 m, littoral 160 m, riparian 10 m, sine */
export const defaultWaterStage = (): WaterStageParams => ({
  depthOcean: 40,
  depthFresh: 40,
  ocean: { waterWidth: 160, landWidth: 50, water: PROFILE_PRESETS.sine.map(p => ({ ...p })), land: [] },
  fresh: { waterWidth: 10, landWidth: 20, water: PROFILE_PRESETS.sine.map(p => ({ ...p })), land: [] },
  landOffset: 0,
})
/** Water lines width like Ver2 streamWidth (m) */
const DEFAULT_LINE_WIDTH = 10
/** Thin water channels and water lines off; seabed gullies low, seabed noise none (user decisions 2026-12-09) */
const defaultWaterOptions = (): ProjectPipeline['water'] => ({ thinWater: false, waterLines: false, lineWidth: DEFAULT_LINE_WIDTH, seabedDetail: 'low', seabedNoise: 'none' })

// Stages 2–3: Blur / Sharpen and Noise (GPU, real time)
const effects = reactive<EffectParams>(clone(EFFECT_DEFAULTS))
// Stage 4: Erosion (worker, ADR 0021)
const erosion = reactive<ErosionParams>({ ...EROSION_DEFAULTS })
// Stages 6–7: Seabed & Depth and Water Area Slope (always run; thin water channels and water lines can be turned off)
const waterStage = reactive<WaterStageParams>(defaultWaterStage())
const water = reactive<ProjectPipeline['water']>(defaultWaterOptions())
/** Area depth correction (ADR 0007); the points are edited on the 2D preview (DepthPoints.vue) */
const correction = reactive({ enabled: true, points: defaultDepthPoints() as DepthPoint[], contours: true })
/** Index of the selected point, −1 for none */
const selectedPoint = ref(-1)

export type StageId = 'blurSharpen' | 'noise' | 'erosion' | 'seabedDepth' | 'waterSlope'
/** Stage open on the Modify tab (the preview edits the depth points only on Seabed & Depth) */
const currentStage = ref<StageId>('blurSharpen')

let ctx: StageContext | undefined
export const bindStages = (c: StageContext) => {
  ctx = c
}
const view = () => ctx?.view()

// ---------- Pushing to the viewer ----------
const pushEffects = () => view()?.setEffects(clone(effects))
const pushWater = () => {
  const v = view()
  if (!v) return
  v.setShowCorrection(correction.contours)
  v.setThinWater(water.thinWater)
  v.setWaterLines(water.waterLines, water.lineWidth)
  v.setWaterStage(clone(waterStage))
}
let correctionFrame = 0
/** Correction samples of the last push, written again on the next one (17 MB at 2096², pushed on every drag frame) */
let correctionBuffer: Float32Array | undefined
const pushCorrection = () => {
  if (correctionFrame) return
  correctionFrame = requestAnimationFrame(() => {
    correctionFrame = 0
    const grid = ctx?.grid()
    const v = view()
    if (!v || !grid) return
    const active = correction.enabled && correction.points.some(p => p.depth !== 0)
    if (active) {
      correctionBuffer = correctionOnGrid(correction.points, grid, correctionBuffer)
      v.setDepthCorrection(grid.side, correctionBuffer)
    } else {
      v.setDepthCorrection(grid.side, null)
    }
  })
}

watch(effects, pushEffects, { deep: true })
watch([waterStage, water], pushWater, { deep: true })
watch(() => [correction.enabled, correction.points], pushCorrection, { deep: true })
watch(() => correction.contours, v => view()?.setShowCorrection(v))

// ---------- Erosion (ADR 0015 §3): the toggles start it, Update recomputes a stale result ----------
/** Bumped when the input of the erosion changes outside this module (a new preview DEM or water mask) */
const inputVersion = ref(0)
const erosionActive = computed(() => erosion.hydraulic || erosion.thermal)
/** Identifies a result: the input and the settings of the kinds that are on */
const erosionKey = computed(() => {
  const { hydraulic, thermal, talusAngle, ...h } = erosion
  return JSON.stringify([inputVersion.value, effects.blur, effects.sharpen, effects.noise, hydraulic ? h : null, thermal ? talusAngle : null])
})
let erosionCache: { key: string, side: number, delta: Float32Array } | undefined
const erosionCacheKey = ref('')
const erosionRunning = ref(false)
/** Progress while computing, the time taken after */
const erosionProgress = ref('')
const erosionError = ref('')
let erosionRun = 0
/** The shown result is older than the input or the settings: Update is enabled and the tab gets the orange dot */
const erosionStale = computed(() => erosionActive.value && !erosionRunning.value && erosionCacheKey.value !== erosionKey.value)

/**
 * User-facing text for a failed erosion preview: what went wrong and what to do. The download computes the erosion in
 * its own workers (Rust), so a preview that cannot run it does not stop the download from applying it
 */
const describeErosionError = (e: Error) => {
  const m = e.message ?? String(e)
  if (/float textures/i.test(m)) return 'This device cannot hand the preview to the erosion, so it cannot be previewed. The download still applies it.'
  if (/memory|allocation|out of bounds/i.test(m)) return 'Not enough memory for the erosion. Lower the preview resolution in Settings, or close other tabs, then press Update.'
  return `The erosion stopped unexpectedly (${m}). Press Update to try again.`
}

const runErosion = async () => {
  const v = view()
  const grid = ctx?.grid()
  if (!v || !grid) return
  const run = ++erosionRun
  const key = erosionKey.value
  erosionRunning.value = true
  erosionError.value = ''
  erosionProgress.value = '0%'
  try {
    const read = v.readErosionInput()
    if (!read) return
    const out = await erode(read.input, read.reference, { side: grid.side, spacing: grid.spacing }, clone(erosion), ctx!.waterMask(), (phase, done, total) => {
      if (run === erosionRun) erosionProgress.value = `${phase === 'hydraulic' ? 'Hydraulic' : 'Thermal'} ${Math.floor(done / total * 100)}%`
    })
    if (run !== erosionRun) return
    erosionCache = { key, side: grid.side, delta: out.delta }
    erosionCacheKey.value = key
    erosionProgress.value = `${(out.ms / 1000).toFixed(1)} s`
    if (erosionActive.value) view()?.setErosionDelta(grid.side, out.delta)
  } catch (error) {
    const e = error as Error
    if (run === erosionRun && e.name !== 'CancelledError') erosionError.value = describeErosionError(e)
  } finally {
    if (run === erosionRun) erosionRunning.value = false
  }
}
const stopErosion = () => {
  erosionRun++
  erosionRunning.value = false
  erosionProgress.value = ''
  void cancelErosion()
}
/** A toggle: the cached result if it matches, else compute; both off takes the delta away (instant) */
watch(() => [erosion.hydraulic, erosion.thermal], () => {
  if (!erosionActive.value) {
    stopErosion()
    view()?.setErosionDelta(1, null)
    return
  }
  if (erosionCache && erosionCache.key === erosionKey.value) view()?.setErosionDelta(erosionCache.side, erosionCache.delta)
  else void runErosion()
})
/** Update: recompute from the latest input (an update, not a second pass); pressing it while computing cancels */
const updateErosion = () => {
  if (erosionRunning.value) stopErosion()
  else void runErosion()
}

// ---------- Hooks called by the session ----------
/** A new viewer: give it every stage */
export const stagesOnView = () => {
  pushEffects()
  pushWater()
}
/** A new preview DEM (also the interim one): the erosion result belongs to the old input */
export const stagesOnDem = () => {
  stopErosion()
  erosionCache = undefined
  erosionCacheKey.value = ''
  inputVersion.value++
  view()?.setErosionDelta(1, null)
  pushEffects()
  pushCorrection()
}
/** Water layers of the preview DEM's grid are there: the water stages and the erosion mask */
export const stagesOnWater = () => {
  inputVersion.value++
  pushWater()
}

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
const resetDepth = () => {
  const d = defaultWaterStage()
  waterStage.depthOcean = d.depthOcean
  waterStage.depthFresh = d.depthFresh
}
const resetCorrection = () => {
  correction.points = defaultDepthPoints()
  selectedPoint.value = -1
}
/** Shore profiles of both water kinds and the land offset */
const resetProfile = () => {
  const d = defaultWaterStage()
  waterStage.ocean = d.ocean
  waterStage.fresh = d.fresh
  waterStage.landOffset = d.landOffset
}
const resetWaterLines = () => {
  water.lineWidth = DEFAULT_LINE_WIDTH
}

// ---------- Depth points (ADR 0007): edited in the 2D view only, corners stay at the corners ----------
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
/** Depth of the selected point; a new point takes it too */
const selectedDepth = computed({
  get: () => correction.points[selectedPoint.value]?.depth ?? 0,
  set: (v: number) => {
    const p = correction.points[selectedPoint.value]
    if (p) p.depth = Math.min(Math.max(Math.round(v || 0), 0), DEPTH_CORRECTION_LIMIT)
  },
})
/** Add a point at normalized coordinates (x right, y down, 0..1) and select it */
const addPoint = (x: number, y: number) => {
  if (x < 0 || x > 1 || y < 0 || y > 1) return
  correction.points.push({ x, y, depth: selectedDepth.value })
  selectedPoint.value = correction.points.length - 1
}
const movePoint = (i: number, x: number, y: number) => {
  const p = correction.points[i]
  if (!p || i < CORNER_COUNT) return
  p.x = clamp01(x)
  p.y = clamp01(y)
}
/** Corners cannot be removed (no undo or confirmation, ADR 0015 §2) */
const removePoint = (i: number) => {
  if (i < CORNER_COUNT || i >= correction.points.length) return
  correction.points.splice(i, 1)
  selectedPoint.value = -1
}

// Points follow the range only when Preview is pressed (ADR 0007 §4)
const lastRange = shallowRef<PointRange>()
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
/** Bumped when a project is loaded or reset: points kept before that are not put back over the new ones */
let pipelineVersion = 0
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
  version: pipelineVersion,
})
export const stagesRestoreRange = (state: StagesRangeState) => {
  // A project loaded or reset meanwhile wins: its points stay
  if (state.version !== pipelineVersion) return
  correction.points = state.points
  selectedPoint.value = state.selected
  lastRange.value = state.range
}
/** What the next Preview will do to the points (shown on the Map tab before pressing it): a warning when points are lost */
const pointsNotice = (range: PointRange): { text: string, warning: boolean } | undefined => {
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

// ---------- Project (ADR 0014): the whole pipeline as one value ----------
const PIPELINE_STORAGE_KEY = 'terraining-project'
const SAVE_DELAY_MS = 300

export const defaultPipeline = (): ProjectPipeline => ({
  effects: clone(EFFECT_DEFAULTS),
  erosion: { ...EROSION_DEFAULTS },
  waterStage: defaultWaterStage(),
  water: defaultWaterOptions(),
  correction: { enabled: true, points: defaultDepthPoints(), contours: true },
})
/** The current settings of every stage and the range the depth points belong to */
const pipelineState = (): ProjectPipeline => clone({
  effects,
  erosion,
  waterStage,
  water,
  correction,
  pointsRange: lastRange.value,
})
/** Replace every stage's settings (a loaded project) */
const applyPipeline = (p: ProjectPipeline) => {
  const v = clone(p)
  Object.assign(effects.blur, v.effects.blur)
  Object.assign(effects.sharpen, v.effects.sharpen)
  Object.assign(effects.noise, v.effects.noise)
  Object.assign(erosion, v.erosion)
  Object.assign(waterStage, v.waterStage)
  Object.assign(water, v.water)
  Object.assign(correction, v.correction)
  lastRange.value = v.pointsRange
  selectedPoint.value = -1
  pipelineVersion++
}
/** Project reset (user decision 2026-12-07): every stage back to the defaults, switches included; the area stays */
const resetPipeline = () => applyPipeline({ ...defaultPipeline(), pointsRange: lastRange.value })

// The last project: loaded at the start, saved shortly after each change
if (import.meta.client) {
  try {
    const raw = localStorage.getItem(PIPELINE_STORAGE_KEY)
    if (raw) {
      applyPipeline(parsePipeline(JSON.parse(raw), defaultPipeline()))
    } else {
      // First start: carry over the Ver2 water values and depth points, saved at once so it happens once
      const ver2 = localStorage.getItem('map-settings')
      if (ver2) {
        applyPipeline(pipelineFromVer2(JSON.parse(ver2), defaultPipeline()))
        localStorage.setItem(PIPELINE_STORAGE_KEY, JSON.stringify(pipelineState()))
      }
    }
  } catch {
    // Broken JSON: keep the defaults
  }
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  watch([effects, erosion, waterStage, water, correction, lastRange], () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => localStorage.setItem(PIPELINE_STORAGE_KEY, JSON.stringify(pipelineState())), SAVE_DELAY_MS)
  }, { deep: true })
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
  selectedPoint,
  selectedDepth,
  addPoint,
  movePoint,
  removePoint,
  pointsNotice,
  pipelineState,
  applyPipeline,
  resetPipeline,
})
