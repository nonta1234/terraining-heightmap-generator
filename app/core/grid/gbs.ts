/**
 * Oversampling by Gradient-Based Subdivision (GBS, ADR 0011): pseudo-detail for sources that are interpolated from
 * 30 m / 90 m data. The DEM is fetched n zooms below the target and subdivided n times (x2 each), so the grid noise
 * of the provider's interpolation is not in the input. DL only (ADR 0015). Reference implementation on the CPU;
 * wasm/pipeline_lib/src/gbs.rs follows it operation by operation. Keep the two in step.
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
import { pcg } from '~/core/effects/noise'
import type { Mosaic } from './resample'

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
/** Source pixels lost on each side of the mosaic per step */
export const GBS_LOSS_PX = 2
/** Pixels to add around the planned tiles so that n steps still cover the sample area (2 + 1 + 0.5 + … < 4) */
export const GBS_PLAN_MARGIN_PX = 4

/** Bell-shaped value in [−1, 1] (σ = 1/3) from the corner's world pixel (cx, cy) at `zoom` */
export const cornerNoise = (cx: number, cy: number, zoom: number) => {
  const h0 = pcg((cx >>> 0) ^ pcg((cy >>> 0) ^ pcg(zoom + 0x6b5)))
  const h1 = pcg(h0)
  const h2 = pcg(h1)
  return (h0 / 4294967296 + h1 / 4294967296 + h2 / 4294967296 - 1.5) / 1.5
}

/** One x2 step. noise: fraction of tri (enhance × (1 − damping)^step) */
export const gbsStep = (m: Mosaic, margin: number, noise: number): Mosaic => {
  const { data, width: w, height: h } = m
  const ow = (w - 4) * 2
  const oh = (h - 4) * 2
  // Central gradients of pixels 1..w-2 / 1..h-2, stored at [y - 1][x - 1]
  const gw = w - 2
  const gx = new Float64Array(gw * (h - 2))
  const gy = new Float64Array(gw * (h - 2))
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      gx[(y - 1) * gw + x - 1] = (data[i + 1]! - data[i - 1]!) / 2
      gy[(y - 1) * gw + x - 1] = (data[i + w]! - data[i - w]!) / 2
    }
  }
  // Corner (x, y) lies between pixels x + 1 and x + 2 (and y + 1, y + 2): world corner originX + x + 2
  const vw = w - 3
  const vh = h - 3
  const vertices = new Float32Array(vw * vh)
  for (let y = 0; y < vh; y++) {
    for (let x = 0; x < vw; x++) {
      const i = (y + 1) * w + x + 1
      const g = y * gw + x
      const d00 = data[i]!
      const d01 = data[i + 1]!
      const d10 = data[i + w]!
      const d11 = data[i + w + 1]!
      const e00 = d00 + gx[g]! * 0.5 + gy[g]! * 0.5
      const e01 = d01 - gx[g + 1]! * 0.5 + gy[g + 1]! * 0.5
      const e10 = d10 + gx[g + gw]! * 0.5 - gy[g + gw]! * 0.5
      const e11 = d11 - gx[g + gw + 1]! * 0.5 - gy[g + gw + 1]! * 0.5
      const tri = (Math.abs(d01 - d00) + Math.abs(d11 - d01) + Math.abs(d00 - d10) + Math.abs(d10 - d11) + Math.abs(d10 - d01) + Math.abs(d11 - d00)) / 6
      const lo = Math.min(Math.min(e00, e01), Math.min(e10, e11)) - tri * margin
      const hi = Math.max(Math.max(e00, e01), Math.max(e10, e11)) + tri * margin
      const mean = (e00 + e01 + e10 + e11) * 0.25
      const n = noise > 0 && tri > 0 ? cornerNoise(m.originX + x + 2, m.originY + y + 2, m.zoom) * 0.5 * tri * noise : 0
      const v = mean + n
      vertices[y * vw + x] = v < lo ? lo : v > hi ? hi : v
    }
  }
  // Pixels 2..w-3 become 2 × 2 children
  const out = new Float32Array(ow * oh)
  for (let y = 0; y < oh / 2; y++) {
    for (let x = 0; x < ow / 2; x++) {
      const c = data[(y + 2) * w + x + 2]!
      const v = y * vw + x
      const o = y * 2 * ow + x * 2
      out[o] = (vertices[v]! + c) * 0.5
      out[o + 1] = (vertices[v + 1]! + c) * 0.5
      out[o + ow] = (vertices[v + vw]! + c) * 0.5
      out[o + ow + 1] = (vertices[v + vw + 1]! + c) * 0.5
    }
  }
  return { data: out, width: ow, height: oh, originX: (m.originX + 2) * 2, originY: (m.originY + 2) * 2, zoom: m.zoom + 1, shift: (m.shift ?? 0) * 2 }
}

/** `steps` x2 steps of a filled mosaic */
export const subdivideMosaic = (m: Mosaic, steps: number, p: GbsParams): Mosaic => {
  let r = m
  // Noise of step i: enhance × (1 − damping)^i, by repeated multiplication (as gbs.rs)
  let decay = 1
  for (let i = 0; i < steps; i++) {
    r = gbsStep(r, p.margin / 100, (p.enhance / 100) * decay)
    decay *= 1 - p.damping / 100
  }
  return r
}
