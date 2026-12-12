/**
 * Oversampling by Gradient-Based Subdivision (GBS, ADR 0011): pseudo-detail for sources that are interpolated from
 * 30 m / 90 m data. The DEM is fetched n zooms below the target and subdivided n times (x2 each), so the grid noise
 * of the provider's interpolation is not in the input. DL only (ADR 0015). The steps run in
 * wasm/pipeline_lib/src/gbs.rs (subdivideMosaicWasm in resampleWasm.ts); this file holds the parameters.
 *
 * One step (from the research branch, src/processes/subdivideTile.ts):
 * - At each corner shared by 4 pixels, every pixel is extrapolated to the corner by half its central gradient; the
 *   corner value is their mean plus noise, clamped to [min − tri × margin, max + tri × margin] of the extrapolations,
 *   where tri is the mean absolute difference of the 4 pixels (6 pairs).
 * - Each pixel becomes 2 × 2 children: (pixel + corner toward the child) / 2.
 * - The outermost 2 pixels on each side are lost per step (gradients and corners need neighbours).
 * Noise: `Math.random()` of the research branch is replaced by a hash of the corner's world position at that zoom, so
 * chunks and runs agree. Its distribution is the same bell in [−1, 1] with σ = 1/3 (sum of 3 uniforms).
 */
export interface GbsParams {
  /** Subdivision steps: 0 (Off), 1 (x2), 2 (x4), 3 (x8) */
  steps: number
  /** % of tri the corner may leave the range of the extrapolations */
  margin: number
  /** % of tri added as noise at the first step */
  enhance: number
  /** % the noise decreases per step */
  damping: number
}

/** Defaults of the research branch (subdivisionMargin / Enhance / Damping) */
export const GBS_DEFAULTS: GbsParams = { steps: 0, margin: 25, enhance: 15, damping: 10 }
export const GBS_LIMITS = { steps: 3, margin: 100, enhance: 100, damping: 100 }
/**
 * Pixels to add around the planned tiles so that n steps still cover the sample area: each step loses 2 source px on
 * each side of the mosaic, halved per step (2 + 1 + 0.5 + … < 4)
 */
export const GBS_PLAN_MARGIN_PX = 4
