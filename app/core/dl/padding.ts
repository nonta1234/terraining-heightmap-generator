/**
 * Padding of a DL from the stages that are on and their values (user decision 2026-12-06; the preview keeps the fixed
 * previewPaddingMeters so that its grid does not change with the settings). A chunk equals the whole grid when every
 * core sample sees all it depends on:
 * - heights: Blur → Sharpen → Noise → erosion. Erosion at a sample reads the noise output within its
 *   reach E; noise at a sample reads the blurred heights there (and 1 sample around for the slope) and the shoreline
 *   distance there (mask within shoreFade). So the chain is E + max(shoreFade, blur + sharpen). With
 *   erosion, the seam crossfade band (SEAM_BLEND_M) is added: the neighbour's values in the band must be complete too
 * - water stages: they read the height of the sample only, but the distance fields there need the water within the
 *   widest band (water / land side, ocean / fresh), and the shape of the fresh water beside a bank
 *   depends on that of LEVEL_REACH_PX samples around, the slope into it on the water within LEVEL_REACH_M
 * The padding is the larger of the two plus the interpolation margin
 */
import { SEAM_BLEND_M } from './plan'
import { EFFECT_MAX_RADIUS_M } from '~/core/effects/blurSharpen'
import { blurLimited, sharpenLimited, spreadReachM, WIDE_REACH_M } from '~/core/effects/slopeLimit'
import { thermalReachM } from '~/core/effects/erosion'
import { INTERPOLATION_MARGIN_M } from '~/core/grid/padding'
import { LEVEL_REACH_M, LEVEL_REACH_PX } from '~/core/water/level'
import type { ChunkEffects } from '~/types/dl'
import type { ErosionParams } from '~/types/effects'
import type { WaterProfile } from '~/types/water'

interface PaddingStages {
  effects: ChunkEffects
  erosion: ErosionParams | null
  water: { ocean: WaterProfile, fresh: WaterProfile } | null
}

/**
 * `spacing`: sample spacing (m) of the output grid; the thermal reach grows with it on coarse grids. The CS2 playable
 * map is finer, and its reach is never longer than the world map's
 */
export const dlPaddingMeters = ({ effects, erosion, water }: PaddingStages, spacing: number) => {
  const reach = (p: { enabled: boolean, amount: number, radius: number }) =>
    p.enabled && p.amount > 0 ? Math.min(Math.max(p.radius, 0), EFFECT_MAX_RADIUS_M) : 0
  // A slope limit reads further (ADR 0027)
  const blur = reach(effects.blur)
  const blurReach = blur > 0 && blurLimited(effects.blur.slopeLimit) ? spreadReachM(blur) : blur
  const sharpen = reach(effects.sharpen)
  const sharpenReach = sharpen > 0 && sharpenLimited(effects.sharpen.slopeLimit) ? Math.max(sharpen, WIDE_REACH_M) : sharpen
  const n = effects.noise
  const noise = n.enabled && n.amplitude > 0 ? Math.max(n.shoreFade, 0) : 0
  const hydraulic = erosion?.hydraulic ? erosion.maxTravel + erosion.brushRadius : 0
  const thermal = erosion?.thermal ? thermalReachM(spacing) : 0
  const eroding = hydraulic + thermal > 0
  const heights = hydraulic + thermal + (eroding ? SEAM_BLEND_M : 0) + Math.max(noise, blurReach + sharpenReach)
  const bands = water
    ? Math.max(water.ocean.waterWidth, water.ocean.landWidth, water.fresh.waterWidth, water.fresh.landWidth + LEVEL_REACH_PX * spacing, LEVEL_REACH_M)
    : 0
  return Math.max(heights, bands) + INTERPOLATION_MARGIN_M
}
