// Ver3 UI: settings of the fixed-order pipeline stages (ADR 0015) edited on the Modify tab. The state lives here, out
// of any component, so it survives tab switches; usePreviewSession hands over the viewer and the data of the last
// Preview (bindStages) and calls the hooks below when they change. One direction only: this module never imports the
// session.
// Not saved yet (settings save / load, ADR 0014, comes with the Settings tab)

import { EFFECT_DEFAULTS, type EffectParams } from '~/core/preview/effects'
import { EROSION_DEFAULTS, type ErosionParams } from '~/core/effects/erosion'
import { cancelErosion, erode } from '~/core/erosionClient'
import { PROFILE_PRESETS } from '~/core/water/profile'
import { correctionOnGrid, defaultDepthPoints, type DepthPoint } from '~/core/water/depthCorrection'
import type { ProxyGrid } from '~/core/proxy/grid'
import type { TerrainView, WaterStageParams } from '~/core/preview/TerrainView'

/** What the session gives this module: the viewer and the last Preview's grid and water mask, when there */
export interface StageContext {
  view: () => TerrainView | undefined
  grid: () => ProxyGrid | undefined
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

// Stages 2–3: Blur / Sharpen and Noise (GPU, real time)
const effects = reactive<EffectParams>(clone(EFFECT_DEFAULTS))
// Stage 4: Erosion (worker, ADR 0021)
const erosion = reactive<ErosionParams>({ ...EROSION_DEFAULTS })
// Stages 6–7: Seabed & Depth and Water Area Slope (always run; thin water channels and water lines can be turned off)
const waterStage = reactive<WaterStageParams>(defaultWaterStage())
const water = reactive({ thinWater: false, waterLines: false, lineWidth: DEFAULT_LINE_WIDTH })
/** Area depth correction (ADR 0007); the points are edited on the 2D preview (next step) */
const correction = reactive({ enabled: true, points: defaultDepthPoints() as DepthPoint[] })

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
  v.setThinWater(water.thinWater)
  v.setWaterLines(water.waterLines, water.lineWidth)
  v.setWaterStage(clone(waterStage))
}
let correctionFrame = 0
const pushCorrection = () => {
  if (correctionFrame) return
  correctionFrame = requestAnimationFrame(() => {
    correctionFrame = 0
    const grid = ctx?.grid()
    const v = view()
    if (!v || !grid) return
    const active = correction.enabled && correction.points.some(p => p.depth !== 0)
    v.setDepthCorrection(grid.side, active ? correctionOnGrid(correction.points, grid) : null)
  })
}

watch(effects, pushEffects, { deep: true })
watch([waterStage, water], pushWater, { deep: true })
watch(correction, pushCorrection, { deep: true })

// ---------- Erosion (ADR 0015 §3): the toggles start it, Update recomputes a stale result ----------
/** Bumped when the input of the erosion changes outside this module (a new proxy or water mask) */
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
    if (run === erosionRun && e.name !== 'CancelledError') erosionError.value = e.message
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
/** A new proxy (also the interim one): the erosion result belongs to the old input */
export const stagesOnProxy = () => {
  stopErosion()
  erosionCache = undefined
  erosionCacheKey.value = ''
  inputVersion.value++
  view()?.setErosionDelta(1, null)
  pushEffects()
  pushCorrection()
}
/** Water layers of the proxy's grid are there: the water stages and the erosion mask */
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

export const usePipelineStages = () => ({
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
})
