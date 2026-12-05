/**
 * Pipeline stage 3: Noise (ADR 0020). Reference implementation; the preview shader (effects.ts) and the DL
 * (Rust) follow the same formulas so that they give the same values.
 *
 * fBm of 2D simplex noise in meters of the map frame (offset from the range center, x right, y down), so the
 * pattern does not depend on the resolution. Zero mean. Gradients come from a fixed table of 8 unit vectors
 * picked with an integer hash (PCG), so GPU and CPU agree without sin / cos differences.
 *
 * Octave k has wavelength scale / 2^k and weight gain^k (lacunarity 2, gain 0.5). Octaves that the grid cannot
 * carry are faded out: weight × clamp((λ / spacing − 2) / 2, 0, 1) (0 below 2 samples per wavelength, 1 from 4).
 * The sum is divided by Σ gain^k (without the fade), so dropping fine octaves only removes detail.
 */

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

/** The elevation default is an impossible value, so the stage acts nowhere until a threshold is set (as Ver2) */
export const NOISE_DEFAULTS: NoiseParams = {
  enabled: false,
  amplitude: 5,
  scale: 200,
  octaves: 4,
  seed: 0,
  threshold: 10000,
  fade: 0,
  slope: 0,
  slopeFade: 5,
  shoreFade: 100,
}

export const NOISE_LIMITS = {
  amplitude: 200,
  scaleMin: 10,
  scaleMax: 5000,
  octaves: 8,
  seed: 65535,
  threshold: 10000,
  fade: 1000,
  slope: 90,
  slopeFade: 45,
  shoreFade: 500,
} as const

/** Multiplier that brings the simplex sum to [−1, 1]: measured raw peak ±0.01008 over 2.25 M samples (2026-12-05) */
export const SIMPLEX_SCALE = 99.2

const F2 = 0.36602540378443865 // (√3 − 1) / 2
const G2 = 0.21132486540518713 // (3 − √3) / 6
const S = 0.7071067811865476
const GRAD_X = [1, -1, 0, 0, S, -S, S, -S]
const GRAD_Y = [0, 0, 1, -1, S, S, -S, -S]

/**
 * Weight of the noise near the shoreline (ADR 0020): smoothstep from 0 at the shoreline to 1 at `fade` m inland.
 * `sdf` is the signed distance to the shoreline (m, land +, the union of ocean and fresh water polygons).
 * Without water data the caller uses 1.
 */
export const shoreWeight = (sdf: number, fade: number) => {
  if (fade <= 0) return 1
  const t = Math.min(Math.max(sdf / fade, 0), 1)
  return t * t * (3 - 2 * t)
}

/** PCG hash (32-bit unsigned) */
export const pcg = (v: number) => {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0
  const w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0
  return ((w >>> 22) ^ w) >>> 0
}

const hash2 = (x: number, y: number, seed: number) => pcg((x >>> 0) ^ pcg((y >>> 0) ^ pcg(seed >>> 0)))

const corner = (ix: number, iy: number, x: number, y: number, seed: number) => {
  let t = 0.5 - x * x - y * y
  if (t <= 0) return 0
  t *= t
  const h = hash2(ix, iy, seed) & 7
  return t * t * (GRAD_X[h]! * x + GRAD_Y[h]! * y)
}

/** 2D simplex noise, about [−1, 1] */
export const simplex2 = (x: number, y: number, seed: number) => {
  const sk = (x + y) * F2
  const i = Math.floor(x + sk)
  const j = Math.floor(y + sk)
  const t = (i + j) * G2
  const x0 = x - i + t
  const y0 = y - j + t
  const oi = x0 > y0 ? 1 : 0
  const oj = 1 - oi
  const x1 = x0 - oi + G2
  const y1 = y0 - oj + G2
  const x2 = x0 - 1 + 2 * G2
  const y2 = y0 - 1 + 2 * G2
  return SIMPLEX_SCALE * (corner(i, j, x0, y0, seed) + corner(i + oi, j + oj, x1, y1, seed) + corner(i + 1, j + 1, x2, y2, seed))
}

/** fBm at map-frame meters (mx, my) for a grid with the given spacing (m), about [−1, 1] */
export const fbm = (mx: number, my: number, p: Pick<NoiseParams, 'scale' | 'octaves' | 'seed'>, spacing: number) => {
  let sum = 0
  let norm = 0
  let amp = 1
  let wavelength = p.scale
  for (let k = 0; k < p.octaves; k++) {
    const fade = Math.min(Math.max((wavelength / spacing - 2) / 2, 0), 1)
    if (fade > 0) sum += amp * fade * simplex2(mx / wavelength, my / wavelength, (p.seed + k * 1013) >>> 0)
    norm += amp
    amp *= 0.5
    wavelength *= 0.5
  }
  return norm > 0 ? sum / norm : 0
}

/**
 * The whole stage on the CPU (reference for wasm/pipeline_lib and the preview shader in preview/effects.ts).
 * Grid: side² samples with `padding` samples on each side of the n² core; map-frame meters are measured from the
 * center of the whole range. For a DL chunk, origin (i, j) is the global core index of the chunk's core index 0 and
 * n is the whole grid's n, so chunks reproduce the undivided grid exactly. Land only (mask 0), above the elevation threshold, on slopes steeper than the slope threshold
 * (central differences of the input, clamped at the edge), faded in from the shoreline.
 */
export const applyNoise = (
  input: Float32Array,
  grid: { side: number, padding: number, n: number, spacing: number, origin?: { i: number, j: number } },
  p: NoiseParams,
  water: { mask: Uint8Array, sdf: Float32Array } | null,
): Float32Array => {
  const { side, padding, n, spacing } = grid
  const oi = grid.origin?.i ?? 0
  const oj = grid.origin?.j ?? 0
  const out = new Float32Array(input.length)
  const half = (n - 1) / 2
  const at = (x: number, y: number) => input[Math.min(Math.max(y, 0), side - 1) * side + Math.min(Math.max(x, 0), side - 1)]!
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const i = y * side + x
      const h = input[i]!
      let a = 1
      if (water && water.mask[i] !== 0) a = 0
      if (water && p.shoreFade > 0) a *= shoreWeight(water.sdf[i]!, p.shoreFade)
      if (h >= p.threshold + p.fade) a *= 1
      else if (h <= p.threshold) a = 0
      else a *= (h - p.threshold) / p.fade
      if (a > 0 && p.slope > 0) {
        const gx = (at(x + 1, y) - at(x - 1, y)) / (2 * spacing)
        const gy = (at(x, y + 1) - at(x, y - 1)) / (2 * spacing)
        const deg = Math.atan(Math.sqrt(gx * gx + gy * gy)) * 180 / Math.PI
        if (deg >= p.slope + p.slopeFade) a *= 1
        else if (deg <= p.slope) a = 0
        else a *= (deg - p.slope) / p.slopeFade
      }
      let v = h
      if (a > 0) v += p.amplitude * a * fbm((x - padding + oi - half) * spacing, (y - padding + oj - half) * spacing, p, spacing)
      out[i] = v
    }
  }
  return out
}
