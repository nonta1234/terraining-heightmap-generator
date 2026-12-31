// State of the fixed-order pipeline stages (ADR 0015): the settings of every stage, the depth points' range, and the
// viewer handed over by the preview session. Module level, so it survives tab switches. usePipelineStages.ts puts
// the pieces together; the session never needs this file directly.

import { EFFECT_DEFAULTS } from '~/core/effects/params'
import { EROSION_DEFAULTS } from '~/core/effects/erosion'
import { PROFILE_PRESETS } from '~/core/water/profile'
import { defaultDepthPoints } from '~/core/water/depthCorrection'
import type { TerrainView } from '~/core/preview/TerrainView'
import type { EffectParams, ErosionParams } from '~/types/effects'
import type { SampleGrid } from '~/types/grid'
import type { ProjectPipeline } from '~/types/project'
import type { DepthPoint, PointRange, WaterLevelOptions, WaterStageParams } from '~/types/water'

/** Water stage defaults from Ver2: depth 40 m, littoral 160 m, riparian 10 m, sine */
export const defaultWaterStage = (): WaterStageParams => ({
  depthOcean: 40,
  depthFresh: 40,
  ocean: { waterWidth: 160, landWidth: 50, water: PROFILE_PRESETS.sine.map(p => ({ ...p })), land: [] },
  fresh: { waterWidth: 10, landWidth: 20, water: PROFILE_PRESETS.sine.map(p => ({ ...p })), land: [] },
  landOffset: 0,
})
/** Water lines width like Ver2 streamWidth (m) */
export const DEFAULT_LINE_WIDTH = 10
/** Thin water channels and water lines off; seabed gullies low, seabed noise none (user decisions 2026-12-09) */
export const defaultWaterOptions = (): ProjectPipeline['water'] => ({ thinWater: true, waterLines: false, lineWidth: DEFAULT_LINE_WIDTH, seabedDetail: 'low', seabedNoise: 'none' })
export const defaultCorrection = () => ({ enabled: true, points: defaultDepthPoints() as DepthPoint[], contours: true })

// Stages 2–3: Blur / Sharpen and Noise (GPU, real time)
export const effects = reactive<EffectParams>(clone(EFFECT_DEFAULTS))
// Stage 4: Erosion (worker, ADR 0021)
export const erosion = reactive<ErosionParams>({ ...EROSION_DEFAULTS })
// Stages 6–7: Seabed & Depth and Water Area Slope (always run; thin water channels and water lines can be turned off)
export const waterStage = reactive<WaterStageParams>(defaultWaterStage())
export const water = reactive<ProjectPipeline['water']>(defaultWaterOptions())
/**
 * Settings of the narrow water that the surface in the viewer was made with (preview/level.ts); undefined without one. The
 * drawing goes by these, so that the water changes with its ground
 */
export const shownWaterOptions = shallowRef<WaterLevelOptions>()
/** Area depth correction (ADR 0007); the points are edited on the 2D preview (DepthPoints.vue) */
export const correction = reactive(defaultCorrection())
/** Indices of the selected points in the order they were selected (the last one is shown in the depth field); empty for none */
export const selectedPoints = ref<number[]>([])
/** Range the depth points belong to: points follow the range only when Preview is pressed (ADR 0007 §4) */
export const lastRange = shallowRef<PointRange>()
/** Bumped when a project is loaded or reset: points kept before that are not put back over the new ones */
export const pipelineVersion = { value: 0 }

/**
 * The Preview in the viewer uses Bathymetry: the area depth correction is off then (user decision 2026-12-12). The
 * correction's own switch is kept, so it works again with a Preview without Bathymetry. Set by the session
 */
export const correctionBlocked = ref(false)

/** What the session gives this module: the viewer and the last Preview's grid and water mask, when there */
export interface StageContext {
  view: () => TerrainView | undefined
  grid: () => SampleGrid | undefined
  /** Water mask of the same grid (erosion leaves water alone) */
  waterMask: () => Uint8Array | null
}

let ctx: StageContext | undefined
export const bindStages = (c: StageContext) => {
  ctx = c
}
export const view = () => ctx?.view()
export const grid = () => ctx?.grid()
export const waterMask = () => ctx?.waterMask() ?? null
