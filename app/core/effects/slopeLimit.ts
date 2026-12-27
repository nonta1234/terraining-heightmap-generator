/**
 * Slope limit of Blur and Sharpen (stage 2, ADR 0027): constants and shared helpers; it runs in the preview shaders
 * (app/core/preview/effectPasses.ts) and in wasm/pipeline_lib/src/slope_limit.rs with the same formulas.
 *
 * Flat share of a sample: w = 1 − smoothstep(limit, limit + SLOPE_FADE, slope). The slope is the larger of the one over
 * ±WIDE_REACH_M and the one over ±FINE_REACH_M of the heights blurred by FINE_BLUR_M: the first alone takes low
 * scarps, summits and narrow valley floors for flat.
 *
 * Sharpen multiplies its strength by 1 − w, with w for limit − SLOPE_FADE, so that it is full from the limit on. For Blur that is not enough: a blur of the flat land mixes in the heights
 * of the slopes beside it, and of the land above a cliff into the land below. With a limit, the heights spread as heat
 * does instead, and only between samples that are both blurred, so that nothing crosses a slope and no height leaves
 * the range of its surroundings:
 * - Share: w × α_below(H) of the elevation limit, 0 in the water
 * - Diffusion: dh/dt = Σ min(share, share of the neighbor) × (neighbor − h) over the 4 neighbors, for the time after
 *   which even ground is blurred by a Gaussian of σ = radius / 3; then B = mix(H, h, amount)
 * - In time by Runge-Kutta-Legendre stages (super time stepping), PARTS times: about the square root of the steps a plain
 *   scheme needs, within 0.15 m of it at 99 % of the samples (2026-12-28)
 * - On fine grids the neighbors are `stride` samples away, so that the stages do not grow without limit; a short last part
 *   takes the direct neighbors
 */

/** Range of the setting: 0–100 % */
export const SLOPE_LIMIT_MAX = 100
/** Blur works on slopes up to the limit, Sharpen from the limit on, so these cover all land (user decision 2026-12-28) */
export const SLOPE_LIMIT_ALL = { blur: SLOPE_LIMIT_MAX, sharpen: 0 } as const
/** Whether the limit leaves out any land; if not, the stage runs without it (the plain Gaussian for Blur) */
export const blurLimited = (limit: number) => limit < SLOPE_LIMIT_ALL.blur
export const sharpenLimited = (limit: number) => limit > SLOPE_LIMIT_ALL.sharpen

/** Slope (m per m) over which Blur fades out above the limit and Sharpen below it */
export const SLOPE_FADE = 0.03
export const WIDE_REACH_M = 50
export const FINE_REACH_M = 14
export const FINE_BLUR_M = 30

const PARTS = 4
/** Largest stable time step of one plain step, with a little margin (0.25) */
const STEP = 0.24
/** The neighbors are at most this share of the radius away */
const STRIDE_SHARE = 1 / 50

export interface SpreadStage {
  /** Distance (samples) to the neighbors */
  stride: number
  /** 0 starts from the last heights */
  momentum: number
  step: number
}

/** Stages that spread the heights by a Gaussian of `variance` (in strides²) */
const spread = (variance: number, stride: number): SpreadStage[] => {
  const time = variance / 2
  const count = Math.max(Math.ceil((Math.sqrt(1 + 8 * time / STEP) - 1) / 2), 1)
  const first = 2 * time / (count * count + count)
  return Array.from({ length: count }, (_, k) => ({ stride, momentum: k / (k + 1), step: first * (2 * k + 1) / (k + 1) }))
}

/** Stages in the order they run: next = last + momentum × (last − the one before) + step × flow(last). Same in slope_limit.rs */
export const spreadStages = (radiusM: number, spacing: number): SpreadStage[] => {
  const stride = Math.max(Math.floor(radiusM * STRIDE_SHARE / spacing), 1)
  const sigma = radiusM / 3 / spacing / stride
  // Neighbors further away leave what repeats every `stride` samples, so the last part, σ = stride, joins all samples
  const last = stride > 1 ? 1 : 0
  const part = spread((sigma * sigma - last) / PARTS, stride)
  return [...Array.from({ length: PARTS }, () => part).flat(), ...(last ? spread(stride * stride, 1) : [])]
}

/** How far (m) a height can depend on others: 4.5 σ of the spreading and what the slope reads */
export const spreadReachM = (radiusM: number) => 1.5 * radiusM + WIDE_REACH_M + FINE_BLUR_M
