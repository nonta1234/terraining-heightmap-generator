/**
 * Padding distance H (m) of the preview grid (ADR 0017 §3; the DL uses dlPaddingMeters in core/dl/padding.ts):
 * the sum of the maximum influence radii declared by the pipeline stages, plus a margin for interpolation.
 * Stages that are not implemented yet are listed with their planned upper limits.
 */
export const STAGE_MAX_RADIUS_M: Record<'erosion' | 'waterAreaSlope' | 'blur', number> = {
  // Erosion: hydraulic max travel distance 500 m + brush 30 m (ADR 0009, findings/erosion-padding.md),
  // then thermal reach 280 m (THERMAL_REACH_M, ADR 0021)
  erosion: 810,
  // Water Area Slope: band width up to 500 m (ADR 0005 / 0009)
  waterAreaSlope: 500,
  // Blur / Sharpen: max radius 200 m each (reach of the kernel, 3σ; user decision 2026-12-05).
  // Sharpen runs on the blurred result, so the reaches add up
  blur: 400,
}

export const INTERPOLATION_MARGIN_M = 70

export const previewPaddingMeters = () =>
  Object.values(STAGE_MAX_RADIUS_M).reduce((sum, r) => sum + r, 0) + INTERPOLATION_MARGIN_M
