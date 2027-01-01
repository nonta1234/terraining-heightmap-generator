/**
 * Shoreline profiles (ADR 0005 §14 / §22).
 * One side of a profile is a curve P over t = distance / band width in [0, 1] with fixed ends P(0) = 0, P(1) = 1
 * and free control points in between (x in (0, 1), y in [0, 1]; y does not have to be monotonic).
 * Interpolation: monotone piecewise cubic (PCHIP, Fritsch–Carlson), so there is no overshoot between points.
 * The combined curve S of §22 is −P on the water side and P on the land side.
 * Both sides have slope 0 at both ends (user decision 2026-12-07; the land side's inner end since 2026-12-04): at the
 * shoreline (t = 0), at the seabed (water side, t = 1) and at the offset land (land side, t = 1), so the profile joins
 * each of them without a kink. The one exception is a side with no control points (the Linear preset): it stays a
 * straight line, kinks included (user decision 2026-12-07).
 */

import type { ProfilePoint, WaterProfile, ProfilePreset, ProfileSide } from '~/types/water'

/** Upper limits of the band widths (m, ADR 0005 §13) */
export const PROFILE_LIMITS = {
  ocean: { water: 500, land: 100 },
  fresh: { water: 100, land: 100 },
  landOffset: 20,
} as const

/** Ver2 `littoralArray` presets as interior points at x = 0.1 .. 0.9 (ADR 0005 §14 migration) */
const ver2 = (ys: number[]): ProfilePoint[] => ys.map((y, i) => ({ x: (i + 1) / 10, y }))
export const PROFILE_PRESETS = {
  linear: [] as ProfilePoint[],
  sine: ver2([0.024, 0.095, 0.206, 0.345, 0.5, 0.655, 0.794, 0.905, 0.976]),
  cubic: ver2([0.004, 0.032, 0.108, 0.256, 0.5, 0.744, 0.892, 0.968, 0.996]),
  quint: ver2([0.001, 0.005, 0.039, 0.164, 0.5, 0.836, 0.961, 0.995, 0.999]),
  concave: [{ x: 0.5, y: 0.25 }],
  convex: [{ x: 0.5, y: 0.75 }],
} satisfies Record<ProfilePreset, ProfilePoint[]>

/**
 * Points of a preset on one side. Concave and Convex name the shape of the ground (hollow / bulging). The water side
 * is drawn as −P, which turns the curve upside down, so it takes the points of the other one
 */
export const profilePreset = (side: ProfileSide, name: ProfilePreset): ProfilePoint[] => {
  if (side === 'water') {
    if (name === 'concave') return PROFILE_PRESETS.convex
    if (name === 'convex') return PROFILE_PRESETS.concave
  }
  return PROFILE_PRESETS[name]
}

/** Smallest gap between control points in x, so that no interval has zero width */
export const MIN_GAP = 0.001

/** All points of one side including the fixed ends, sorted by x with a minimum gap */
const fullPoints = (interior: ProfilePoint[]): ProfilePoint[] => {
  const pts = [{ x: 0, y: 0 }, ...interior.map(p => ({ x: p.x, y: Math.min(Math.max(p.y, 0), 1) })), { x: 1, y: 1 }]
    .sort((a, b) => a.x - b.x)
  const out: ProfilePoint[] = [pts[0]!]
  for (let i = 1; i < pts.length; i++) {
    if (pts[i]!.x - out[out.length - 1]!.x >= MIN_GAP) out.push(pts[i]!)
  }
  // Keep the fixed end (1, 1)
  if (out[out.length - 1]!.x !== 1) out[out.length - 1] = { x: 1, y: 1 }
  return out
}

/** PCHIP slopes (Fritsch–Carlson) */
const pchipSlopes = (pts: ProfilePoint[]) => {
  const n = pts.length
  const h: number[] = []
  const delta: number[] = []
  for (let i = 0; i < n - 1; i++) {
    h.push(pts[i + 1]!.x - pts[i]!.x)
    delta.push((pts[i + 1]!.y - pts[i]!.y) / h[i]!)
  }
  const m = new Array<number>(n).fill(0)
  if (n === 2) {
    m[0] = m[1] = delta[0]!
    return { h, m }
  }
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1]! * delta[i]! <= 0) {
      m[i] = 0
    } else {
      const w1 = 2 * h[i]! + h[i - 1]!
      const w2 = h[i]! + 2 * h[i - 1]!
      m[i] = (w1 + w2) / (w1 / delta[i - 1]! + w2 / delta[i]!)
    }
  }
  // One-sided three-point ends, limited to keep the shape
  const end = (h0: number, h1: number, d0: number, d1: number) => {
    let s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1)
    if (Math.sign(s) !== Math.sign(d0)) s = 0
    else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(s) > Math.abs(3 * d0)) s = 3 * d0
    return s
  }
  m[0] = end(h[0]!, h[1]!, delta[0]!, delta[1]!)
  m[n - 1] = end(h[n - 2]!, h[n - 3]!, delta[n - 2]!, delta[n - 3]!)
  return { h, m }
}

/** Sampler of one side: P(t) for t in [0, 1] (clamped) */
export const profileCurve = (interior: ProfilePoint[]) => {
  const pts = fullPoints(interior)
  const { h, m } = pchipSlopes(pts)
  // Flat ends, except a side with no control points (Linear: a straight line). Slope 0 keeps the Fritsch–Carlson
  // condition, so the end intervals still do not overshoot
  if (pts.length > 2) {
    m[0] = 0
    m[m.length - 1] = 0
  }
  return (t: number) => {
    const x = Math.min(Math.max(t, 0), 1)
    let k = 0
    while (k < pts.length - 2 && x > pts[k + 1]!.x) k++
    const s = (x - pts[k]!.x) / h[k]!
    const s2 = s * s
    const s3 = s2 * s
    return (2 * s3 - 3 * s2 + 1) * pts[k]!.y + (s3 - 2 * s2 + s) * h[k]! * m[k]!
      + (-2 * s3 + 3 * s2) * pts[k + 1]!.y + (s3 - s2) * h[k]! * m[k + 1]!
  }
}

/** Look-up table of one side with `size` entries at t = i / (size − 1) */
const profileLut = (interior: ProfilePoint[], size: number): Float32Array => {
  const f = profileCurve(interior)
  const out = new Float32Array(size)
  for (let i = 0; i < size; i++) out[i] = f(i / (size - 1))
  return out
}

/** Entries per side in the profile table */
export const PROFILE_LUT_SIZE = 256

/**
 * Profile table of the water stages: 4 rows of PROFILE_LUT_SIZE entries (ocean water, ocean land, fresh water,
 * fresh land). The preview uploads it as a texture, the DL passes it to Wasm, so both read the same values
 */
export const profileTable = (ocean: WaterProfile, fresh: WaterProfile): Float32Array => {
  const out = new Float32Array(PROFILE_LUT_SIZE * 4)
  const rows = [
    profileLut(ocean.water, PROFILE_LUT_SIZE),
    profileLut(ocean.land, PROFILE_LUT_SIZE),
    profileLut(fresh.water, PROFILE_LUT_SIZE),
    profileLut(fresh.land, PROFILE_LUT_SIZE),
  ]
  rows.forEach((lut, r) => out.set(lut, r * PROFILE_LUT_SIZE))
  return out
}

/** Where (0..1 of the width) the slope into the fresh water reaches half of the depth first; half_depth_at in water.rs does the same */
export const halfDepthAt = (table: Float32Array): number => {
  const row = table.subarray(2 * PROFILE_LUT_SIZE, 3 * PROFILE_LUT_SIZE)
  const k = Math.max(row.findIndex(p => p >= 0.5), 1)
  return (k - 1 + Math.min((0.5 - row[k - 1]!) / (row[k]! - row[k - 1]!), 1)) / (PROFILE_LUT_SIZE - 1)
}
