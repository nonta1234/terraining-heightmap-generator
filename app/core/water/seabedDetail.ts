/**
 * Seabed detail (ADR 0006 §2, user decision 2026-12-09): streaks down the slopes of the upsampled seabed, so the
 * B-spline of MapTiler Ocean (max zoom 7, hundreds of meters per pixel) does not look blurred.
 *
 * The detail field D (m per unit strength) is built once per range on its own vertex grid over the map range
 * (about DETAIL_SPACING_M apart, at most DETAIL_MAX_SIZE nodes per side) in the fetch coordinator, then B-spline
 * upsampled to the preview or DL chunk grid like the depth correction (correctionFromCoarse). The preview and every
 * DL chunk thus use the same D: no padding, no seams, nothing to port to GLSL or Rust. The strength is applied last:
 * B' = min(B + strength × D, 0).
 *
 * D at a node = LIC × relief × shore fade × slope weight, where
 * - LIC: fBm (across-slope wavelengths, meters of the map frame like the Noise stage) averaged along the downslope
 *   streamline of the smooth seabed over ±LIC_LENGTH_M with a Hann window, scaled back to the fBm's spread
 * - relief: max − min of the 3 × 3 source pixels around (the Ocean mosaic), B-spline upsampled, capped at RELIEF_CAP_M
 * - shore fade: smoothstep(0, SHORE_FADE_DEPTH_M, depth), so the shoreline keeps 0 m
 * - slope weight: smoothstep(SLOPE_FROM_DEG, SLOPE_TO_DEG, slope), so flat basins stay smooth
 */
import { createProxyGrid, type ProxyGrid, type ProxyGridInput } from '~/core/proxy/grid'
import type { Mosaic } from '~/core/proxy/resample'
import { fbm } from '~/core/effects/noise'
import { correctionFromCoarse } from './depthCorrection'

/** One choice, None included (user decision 2026-12-09: no separate on / off switch) */
export const SEABED_DETAIL_LEVELS = ['none', 'low', 'medium', 'high'] as const
export type SeabedDetailLevel = typeof SEABED_DETAIL_LEVELS[number]
/** Strength per level: D is multiplied by it (user decision 2026-12-09; low is the default) */
export const SEABED_DETAIL_STRENGTH: Record<SeabedDetailLevel, number> = { none: 0, low: 0.08, medium: 0.12, high: 0.15 }

export const DETAIL_SPACING_M = 25
export const DETAIL_MAX_SIZE = 2049
export const LIC_LENGTH_M = 400
const ACROSS = { scale: 800, octaves: 4, seed: 7 }
const RELIEF_CAP_M = 1000
const SHORE_FADE_DEPTH_M = 50
const SLOPE_FROM_DEG = 1
const SLOPE_TO_DEG = 4
/** Margin around the range so the streamlines near the edges have seabed to follow */
const MARGIN_M = LIC_LENGTH_M + 2 * DETAIL_SPACING_M

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1)
  return t * t * (3 - 2 * t)
}

/** Vertex grid of the detail field over the map range (nodes at k / (size − 1)), with a margin */
export const detailGrid = (area: Pick<ProxyGridInput, 'lng' | 'lat' | 'sizeKm' | 'angle'>): ProxyGrid => {
  const size = Math.min(DETAIL_MAX_SIZE, Math.max(2, Math.round(area.sizeKm * 1000 / DETAIL_SPACING_M) + 1))
  return createProxyGrid({ ...area, sampling: 'vertex', previewResolution: size, outputResolution: size, paddingMeters: MARGIN_M })
}

/** max − min over the 3 × 3 neighborhood of each mosaic pixel (edges clamped) */
export const mosaicRelief = (m: Mosaic): Mosaic => {
  const { width: W, height: H, data } = m
  const out = new Float32Array(W * H)
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      let lo = Infinity
      let hi = -Infinity
      for (let b = -1; b <= 1; b++) {
        const row = Math.min(H - 1, Math.max(0, j + b)) * W
        for (let a = -1; a <= 1; a++) {
          const v = data[row + Math.min(W - 1, Math.max(0, i + a))]!
          if (v < lo) lo = v
          if (v > hi) hi = v
        }
      }
      out[j * W + i] = hi - lo
    }
  }
  return { ...m, data: out }
}

/**
 * Detail field on the core of `grid` (detailGrid), size² row-major, from the seabed and the relief on the whole grid
 * (side², B-spline upsampled by the caller). Deterministic: the same range gives the same field
 */
export const buildSeabedDetail = (base: Float32Array, relief: Float32Array, grid: ProxyGrid): Float32Array => {
  const side = grid.side
  const sp = grid.spacing
  const h = (k: number) => Math.min(base[k]!, 0)
  const at = (i: number, j: number) => h(Math.min(side - 1, Math.max(0, j)) * side + Math.min(side - 1, Math.max(0, i)))
  // Downslope unit vectors and slope weight
  const gx = new Float32Array(side * side)
  const gy = new Float32Array(side * side)
  const slopeW = new Float32Array(side * side)
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const dx = at(i + 1, j) - at(i - 1, j)
      const dy = at(i, j + 1) - at(i, j - 1)
      const l = Math.hypot(dx, dy)
      const k = j * side + i
      if (l > 1e-9) {
        gx[k] = -dx / l
        gy[k] = -dy / l
      }
      slopeW[k] = smoothstep(SLOPE_FROM_DEG, SLOPE_TO_DEG, Math.atan(l / (2 * sp)) * 180 / Math.PI)
    }
  }
  // Across-slope fBm in meters of the map frame (offset from the range center, x right, y down)
  const noise = new Float32Array(side * side)
  const c = grid.padding + (grid.n - 1) / 2
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) noise[j * side + i] = fbm((i - c) * sp, (j - c) * sp, ACROSS, sp)
  }
  // LIC on the core only (the margin feeds the streamlines)
  const steps = Math.max(1, Math.round(LIC_LENGTH_M / sp))
  const window = new Float32Array(steps + 1)
  for (let s = 0; s <= steps; s++) window[s] = 0.5 + 0.5 * Math.cos(Math.PI * s / (steps + 1))
  const near = (x: number, y: number) => Math.min(side - 1, Math.max(0, Math.round(y))) * side + Math.min(side - 1, Math.max(0, Math.round(x)))
  const n = grid.n
  const p = grid.padding
  const lic = new Float32Array(n * n)
  let licSq = 0
  let noiseSq = 0
  let count = 0
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k0 = (j + p) * side + i + p
      let sum = window[0]! * noise[k0]!
      let wsum = window[0]!
      for (const dir of [1, -1]) {
        let x = i + p
        let y = j + p
        for (let s = 1; s <= steps; s++) {
          const k = near(x, y)
          x += dir * gx[k]!
          y += dir * gy[k]!
          sum += window[s]! * noise[near(x, y)]!
          wsum += window[s]!
        }
      }
      const v = sum / wsum
      lic[j * n + i] = v
      if (base[k0]! < 0) {
        licSq += v * v
        noiseSq += noise[k0]! * noise[k0]!
        count++
      }
    }
  }
  // Averaging along the streamline shrinks the spread: scale back to the fBm's (over the water of this range)
  const gain = count > 0 && licSq > 0 ? Math.sqrt(noiseSq / licSq) : 1
  const out = new Float32Array(n * n)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = (j + p) * side + i + p
      const depth = -h(k)
      out[j * n + i] = depth > 0
        ? lic[j * n + i]! * gain * Math.min(relief[k]!, RELIEF_CAP_M) * smoothstep(0, SHORE_FADE_DEPTH_M, depth) * slopeW[k]!
        : 0
    }
  }
  return out
}

/** The detail field (size² over the map range) on a preview or DL chunk grid */
export const seabedDetailOnGrid = (detail: Float32Array, size: number, grid: ProxyGrid): Float32Array =>
  correctionFromCoarse(detail, grid, undefined, size)

/** B' = min(B + strength × D, 0); `out` may be `seabed` itself */
export const applySeabedDetail = (seabed: Float32Array, detail: Float32Array, strength: number, out: Float32Array = new Float32Array(seabed.length)): Float32Array => {
  for (let k = 0; k < seabed.length; k++) {
    const v = seabed[k]! + strength * detail[k]!
    out[k] = v < 0 ? v : 0
  }
  return out
}
