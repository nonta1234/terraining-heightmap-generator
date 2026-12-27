// Terrain effects of the fixed-order pipeline: Blur / Sharpen, Noise, Erosion (ADR 0015)

import type { RasterSize } from './grid'

export interface BlurSharpenParams {
  enabled: boolean
  /** % (Blur 0–100, Sharpen 0–200) */
  amount: number
  /** Reach of the kernel (m) */
  radius: number
  /** Elevation limit (m): Blur applies below it, Sharpen above it (Ver2 get_ul_alpha / get_ll_alpha) */
  threshold: number
  fade: number
  /** Slope limit (%): Blur applies up to it (100 = all land), Sharpen from it on (0 = all land) (ADR 0027) */
  slopeLimit: number
}

/** Parameters of the Erosion stage (ADR 0021; the model: core/effects/erosion.ts and erosion.rs) */
export interface ErosionParams {
  /** Hydraulic erosion (droplets) on/off */
  hydraulic: boolean
  /** Droplets per area in % (100 = one droplet per REFERENCE_SPACING_M² square), independent of the grid */
  rain: number
  /** Maximum travel distance of a droplet (m), at most 500 (ADR 0009) */
  maxTravel: number
  /** Erosion brush radius (m), at most 30 (padding, findings/erosion-padding.md) */
  brushRadius: number
  /** Erosion speed in % of the base rate */
  strength: number
  /** Sediment capacity in % of CAPACITY_M: more carries more, so channels get deeper */
  carry: number
  seed: number
  /** Thermal erosion (talus relaxation) on/off */
  thermal: boolean
  /** Talus angle (deg): slopes steeper than this collapse, unless the reference DEM is already that steep */
  talusAngle: number
}

export interface ErosionGrid extends RasterSize {
  spacing: number
}

export interface NoiseParams {
  enabled: boolean
  /** Peak amplitude (m) */
  amplitude: number
  /** Wavelength of the coarsest octave (m) */
  scale: number
  octaves: number
  seed: number
  /** Elevation limit (m): applies above the threshold, full from threshold + fade (as Sharpen, Ver2 get_ll_alpha) */
  threshold: number
  fade: number
  /** Slope limit (deg): applies on slopes steeper than the threshold, full from threshold + fade; 0 = everywhere */
  slope: number
  slopeFade: number
  /** Distance from the shoreline (m) over which the noise fades in (0 at the shoreline, smoothstep); 0 = no fade */
  shoreFade: number
}

/**
 * threshold / fade (m) limit the stage by elevation, as Ver2 (smthThres / smthFade, shrpThres / shrpFade):
 * Blur applies below the threshold (full at threshold − fade or lower, none at the threshold or higher),
 * Sharpen above it (none at the threshold or lower, full at threshold + fade or higher).
 * slopeLimit (%) limits it by slope: Blur works on slopes up to it, Sharpen on slopes from it on (ADR 0027).
 */
export interface EffectParams {
  blur: BlurSharpenParams
  sharpen: BlurSharpenParams
  /** Stage 3 (ADR 0020) */
  noise: NoiseParams
}

/** The two parts of the Erosion stage, in their order (progress of the erosion worker) */
export type ErosionPhase = 'hydraulic' | 'thermal'
