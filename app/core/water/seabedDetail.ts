/**
 * Seabed detail (ADR 0006 §2 / §5, user decisions 2026-12-09): gullies down the slopes of the upsampled seabed and
 * noise on the flat parts, so the B-spline of MapTiler Ocean (max zoom 7, hundreds of meters per pixel) does not look
 * blurred.
 *
 * The detail fields (gullies D in m per unit strength, noise in m per m of amplitude) are built once per range on its own vertex grid over the map range
 * (about DETAIL_SPACING_M apart, about DETAIL_MAX_SIZE nodes on the longer side at most) in the fetch coordinator, then B-spline
 * upsampled to the preview or DL chunk grid like the depth correction (correctionFromCoarse). The preview and every
 * DL chunk thus use the same fields: no padding, no seams, nothing to port to GLSL or Rust. The levels are applied
 * last: B' = min(B + strength × D + amplitude × noise, 0).
 *
 * D at a node = LIC × relief × shore fade × slope weight, where
 * - LIC: fBm (across-slope wavelengths, meters of the map frame like the Noise stage) averaged along the downslope
 *   streamline of the smooth seabed over ±LIC_LENGTH_M with a Hann window, scaled back to the fBm's spread
 * - relief: max − min of the 3 × 3 source pixels around (the Ocean mosaic), B-spline upsampled, capped at RELIEF_CAP_M
 * - shore fade: smoothstep(0, SHORE_FADE_DEPTH_M, depth), so the shoreline keeps 0 m
 * - slope weight: smoothstep(SLOPE_FROM_DEG, SLOPE_TO_DEG, slope), so flat basins stay smooth
 * Noise at a node = fBm (the Noise stage's, NOISE wavelengths) × smoothstep(0, NOISE_SHORE_FADE_DEPTH_M, depth)
 */
import { createSampleGrid } from '~/core/grid/sampleGrid'
import { fbm } from '~/core/effects/noise'
import { correctionFromCoarse } from './depthCorrection'
import { smoothstep } from '~/utils/math'
import type { CoarseNodes, SeabedDetailLevel, SeabedDetailFields, SeabedDetailNeed, SeabedDetailWeights } from '~/types/water'
import type { Mosaic, SampleGrid } from '~/types/grid'

/** Gullies: D is multiplied by it (user decision 2026-12-09; low is the default) */
export const GULLY_STRENGTH: Record<SeabedDetailLevel, number> = { none: 0, low: 0.08, medium: 0.12, high: 0.15 }
/** Noise amplitude (m) (user decision 2026-12-09; none is the default) */
export const SEABED_NOISE_AMPLITUDE_M: Record<SeabedDetailLevel, number> = { none: 0, low: 10, medium: 20, high: 30 }

const DETAIL_SPACING_M = 25
const DETAIL_MAX_SIZE = 2049
const LIC_LENGTH_M = 400
const ACROSS = { scale: 800, octaves: 4, seed: 7 }
const RELIEF_CAP_M = 1000
const SHORE_FADE_DEPTH_M = 50
const SLOPE_FROM_DEG = 1
const SLOPE_TO_DEG = 4
/** Seabed noise: largest wavelength 1.5 km, 5 octaves (user decision 2026-12-09 from the comparison) */
const NOISE = { scale: 1500, octaves: 5, seed: 11 }
const NOISE_SHORE_FADE_DEPTH_M = 100
/** Margin around the range so the streamlines near the edges have seabed to follow */
const MARGIN_M = LIC_LENGTH_M + 2 * DETAIL_SPACING_M

/** Map range of the detail fields */
type DetailArea = Pick<SampleGrid, 'lng' | 'lat' | 'sizeKm' | 'heightKm' | 'angle'>

/** Vertex grid of the detail field over the map range (its width exactly, its height to the nearest node), with a margin */
export const detailGrid = ({ lng, lat, sizeKm, heightKm, angle }: DetailArea): SampleGrid => {
  const target = Math.max(DETAIL_SPACING_M, Math.max(sizeKm, heightKm) * 1000 / (DETAIL_MAX_SIZE - 1))
  const nx = Math.max(2, Math.round(sizeKm * 1000 / target) + 1)
  const ny = heightKm === sizeKm ? nx : Math.max(2, Math.round(heightKm / sizeKm * (nx - 1)) + 1)
  return createSampleGrid({ lng, lat, sizeKm, angle, sampling: 'vertex', previewResolution: Math.max(nx, ny), outputResolution: nx, outputResolutionH: ny, paddingMeters: MARGIN_M })
}

/** Where the nodes of a detail grid lie in the map range */
export const detailNodes = (grid: SampleGrid, area: Pick<DetailArea, 'heightKm'>): CoarseNodes =>
  ({ nx: grid.nx, ny: grid.ny, spanX: 1, spanY: grid.heightKm / area.heightKm })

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
 * Detail fields on the core of `grid` (detailGrid), nx × ny row-major, from the seabed on the whole grid (with the margin,
 * B-spline upsampled by the caller); `relief` (same grid) is needed for the gullies only. Fields not asked for are
 * null. Deterministic: the same range gives the same fields
 */
export const buildSeabedDetail = (base: Float32Array, relief: Float32Array | null, grid: SampleGrid, need: SeabedDetailNeed): SeabedDetailFields => ({
  gullies: need.gullies && relief ? gulliesField(base, relief, grid) : null,
  noise: need.noise ? noiseField(base, grid) : null,
})

/** Gullies D on the core: LIC × relief × shore fade × slope weight (see the header) */
const gulliesField = (base: Float32Array, relief: Float32Array, grid: SampleGrid): Float32Array => {
  const { width, height, nx, ny, spacing: sp } = grid
  const h = (k: number) => Math.min(base[k]!, 0)
  const at = (i: number, j: number) => h(Math.min(height - 1, Math.max(0, j)) * width + Math.min(width - 1, Math.max(0, i)))
  // Downslope unit vectors and slope weight
  const gx = new Float32Array(width * height)
  const gy = new Float32Array(width * height)
  const slopeW = new Float32Array(width * height)
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const dx = at(i + 1, j) - at(i - 1, j)
      const dy = at(i, j + 1) - at(i, j - 1)
      const l = Math.hypot(dx, dy)
      const k = j * width + i
      if (l > 1e-9) {
        gx[k] = -dx / l
        gy[k] = -dy / l
      }
      slopeW[k] = smoothstep(SLOPE_FROM_DEG, SLOPE_TO_DEG, Math.atan(l / (2 * sp)) * 180 / Math.PI)
    }
  }
  // Across-slope fBm in meters of the map frame (offset from the range center, x right, y down)
  const noise = new Float32Array(width * height)
  const cx = grid.padding + (nx - 1) / 2
  const cy = grid.padding + (ny - 1) / 2
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) noise[j * width + i] = fbm((i - cx) * sp, (j - cy) * sp, ACROSS, sp)
  }
  // LIC on the core only (the margin feeds the streamlines)
  const steps = Math.max(1, Math.round(LIC_LENGTH_M / sp))
  const window = new Float32Array(steps + 1)
  for (let s = 0; s <= steps; s++) window[s] = 0.5 + 0.5 * Math.cos(Math.PI * s / (steps + 1))
  const near = (x: number, y: number) => Math.min(height - 1, Math.max(0, Math.round(y))) * width + Math.min(width - 1, Math.max(0, Math.round(x)))
  const p = grid.padding
  const lic = new Float32Array(nx * ny)
  let licSq = 0
  let noiseSq = 0
  let count = 0
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k0 = (j + p) * width + i + p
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
      lic[j * nx + i] = v
      if (base[k0]! < 0) {
        licSq += v * v
        noiseSq += noise[k0]! * noise[k0]!
        count++
      }
    }
  }
  // Averaging along the streamline shrinks the spread: scale back to the fBm's (over the water of this range)
  const gain = count > 0 && licSq > 0 ? Math.sqrt(noiseSq / licSq) : 1
  const out = new Float32Array(nx * ny)
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = (j + p) * width + i + p
      const depth = -h(k)
      if (depth > 0) out[j * nx + i] = lic[j * nx + i]! * gain * Math.min(relief[k]!, RELIEF_CAP_M) * smoothstep(0, SHORE_FADE_DEPTH_M, depth) * slopeW[k]!
    }
  }
  return out
}

/** Noise on the core: the Noise stage's fBm × smoothstep(0, NOISE_SHORE_FADE_DEPTH_M, depth) */
const noiseField = (base: Float32Array, grid: SampleGrid): Float32Array => {
  const { width, spacing: sp, nx, ny, padding: p } = grid
  const cx = p + (nx - 1) / 2
  const cy = p + (ny - 1) / 2
  const out = new Float32Array(nx * ny)
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const depth = -Math.min(base[(j + p) * width + i + p]!, 0)
      if (depth > 0) out[j * nx + i] = fbm((i + p - cx) * sp, (j + p - cy) * sp, NOISE, sp) * smoothstep(0, NOISE_SHORE_FADE_DEPTH_M, depth)
    }
  }
  return out
}

/** The detail fields (on the nodes of detailNodes) on a preview or DL chunk grid; null fields stay null */
export const seabedDetailOnGrid = (fields: SeabedDetailFields, nodes: CoarseNodes, grid: SampleGrid): SeabedDetailFields => ({
  gullies: fields.gullies && correctionFromCoarse(fields.gullies, grid, undefined, nodes),
  noise: fields.noise && correctionFromCoarse(fields.noise, grid, undefined, nodes),
})

/** B' = min(B + strength × D + amplitude × noise, 0), a missing field counting as 0; `out` may be `seabed` itself */
export const applySeabedDetail = (seabed: Float32Array, fields: SeabedDetailFields, w: SeabedDetailWeights, out: Float32Array = new Float32Array(seabed.length)): Float32Array => {
  const g = w.gullies > 0 ? fields.gullies : null
  const z = w.noise > 0 ? fields.noise : null
  for (let k = 0; k < seabed.length; k++) {
    const v = seabed[k]! + (g ? w.gullies * g[k]! : 0) + (z ? w.noise * z[k]! : 0)
    out[k] = v < 0 ? v : 0
  }
  return out
}

/** The fields the weights use */
export const seabedDetailNeed = (w: SeabedDetailWeights): SeabedDetailNeed => ({ gullies: w.gullies > 0, noise: w.noise > 0 })

/** Any field in use */
export const seabedDetailActive = (w: SeabedDetailWeights) => w.gullies > 0 || w.noise > 0
