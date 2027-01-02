/**
 * Area depth correction (ADR 0007).
 * Points in coordinates normalized to the map range (x right, y down, 0..1) carry a correction C (m, positive = deeper)
 * that is added to the target depth T inside water (ADR 0005 §22). C is 0 or more: deeper only, so the water never
 * rises over the water surface (user decision 2026-12-07); the interpolation below stays within the points' range.
 * Interpolation: thin-plate spline RBF with a linear term, clamped to the points' min..max,
 * computed on a coarse COARSE_SIZE² grid and upsampled to the sample grid with a cubic B-spline (ADR 0007 §1 / §2).
 */
import { globalIndex, globalN } from '~/core/grid/sampleGrid'
import { B_SPLINE } from '~/core/grid/resample'
import type { SampleGrid } from '~/types/grid'
import type { CoarseNodes, DepthPoint, PointRange } from '~/types/water'

/** Upper limit of the correction input (m); the lower limit is 0 (deeper only, user decision 2026-12-07) */
export const DEPTH_CORRECTION_LIMIT = 100

/** Number of fixed corner points at the start of the list (ADR 0007 §3) */
export const CORNER_COUNT = 4

export const defaultDepthPoints = (): DepthPoint[] => [
  { x: 0, y: 0, depth: 0 },
  { x: 1, y: 0, depth: 0 },
  { x: 0, y: 1, depth: 0 },
  { x: 1, y: 1, depth: 0 },
]

/** Coarse grid nodes per side; node k is at k / (COARSE_SIZE − 1) */
const COARSE_SIZE = 257

const tps = (r2: number) => (r2 > 0 ? 0.5 * r2 * Math.log(r2) : 0) // r² ln r = ½ r² ln r²

/**
 * Thin-plate spline through the points. Points closer than 1e-9 to an earlier one are dropped (singular system).
 * Returns the evaluator, or a constant when all values are equal.
 */
const thinPlateSpline = (input: DepthPoint[]): ((x: number, y: number) => number) => {
  const pts: DepthPoint[] = []
  for (const p of input) {
    if (!pts.some(q => (q.x - p.x) ** 2 + (q.y - p.y) ** 2 < 1e-18)) pts.push(p)
  }
  if (pts.length === 0) return () => 0
  const first = pts[0]!.depth
  if (pts.every(p => p.depth === first)) return () => first

  const n = pts.length
  const m = n + 3
  // Augmented matrix [A | b] of [K P; Pᵀ 0] [w; a] = [f; 0]
  const A = Array.from({ length: m }, () => new Float64Array(m + 1))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      A[i]![j] = tps((pts[i]!.x - pts[j]!.x) ** 2 + (pts[i]!.y - pts[j]!.y) ** 2)
    }
    A[i]![n] = A[n]![i] = 1
    A[i]![n + 1] = A[n + 1]![i] = pts[i]!.x
    A[i]![n + 2] = A[n + 2]![i] = pts[i]!.y
    A[i]![m] = pts[i]!.depth
  }
  const sol = solve(A, m)
  if (!sol) {
    // Collinear points only: no unique plane. Fall back to the mean
    const mean = pts.reduce((s, p) => s + p.depth, 0) / n
    return () => mean
  }
  const w = sol.subarray(0, n)
  const [a0, ax, ay] = [sol[n]!, sol[n + 1]!, sol[n + 2]!]
  return (x: number, y: number) => {
    let v = a0 + ax * x + ay * y
    for (let i = 0; i < n; i++) v += w[i]! * tps((x - pts[i]!.x) ** 2 + (y - pts[i]!.y) ** 2)
    return v
  }
}

/** Gaussian elimination with partial pivoting on an augmented m x (m + 1) matrix; null when singular */
const solve = (A: Float64Array[], m: number): Float64Array | null => {
  for (let c = 0; c < m; c++) {
    let p = c
    for (let r = c + 1; r < m; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r
    if (Math.abs(A[p]![c]!) < 1e-12) return null
    ;[A[c], A[p]] = [A[p]!, A[c]!]
    for (let r = c + 1; r < m; r++) {
      const f = A[r]![c]! / A[c]![c]!
      if (f === 0) continue
      for (let k = c; k <= m; k++) A[r]![k]! -= f * A[c]![k]!
    }
  }
  const x = new Float64Array(m)
  for (let r = m - 1; r >= 0; r--) {
    let s = A[r]![m]!
    for (let k = r + 1; k < m; k++) s -= A[r]![k]! * x[k]!
    x[r] = s / A[r]![r]!
  }
  return x
}

/**
 * Correction on the coarse grid (row-major, y down), clamped to the points' min..max. The spline works in units of the
 * longer side of the range, so that a point reaches as far in both directions on a rectangle
 */
export const coarseCorrection = (points: DepthPoint[], range: Pick<PointRange, 'sizeKm' | 'heightKm'>): Float32Array => {
  const long = Math.max(range.sizeKm, range.heightKm)
  const kx = range.sizeKm / long
  const ky = range.heightKm / long
  const f = thinPlateSpline(points.map(p => ({ x: p.x * kx, y: p.y * ky, depth: p.depth })))
  let lo = Infinity
  let hi = -Infinity
  for (const p of points) {
    if (p.depth < lo) lo = p.depth
    if (p.depth > hi) hi = p.depth
  }
  if (points.length === 0) lo = hi = 0
  const out = new Float32Array(COARSE_SIZE * COARSE_SIZE)
  const step = 1 / (COARSE_SIZE - 1)
  for (let j = 0; j < COARSE_SIZE; j++) {
    for (let i = 0; i < COARSE_SIZE; i++) {
      const v = f(i * step * kx, j * step * ky)
      out[j * COARSE_SIZE + i] = v < lo ? lo : v > hi ? hi : v
    }
  }
  return out
}

/** Length (m) of the map range along an axis */
const rangeM = (grid: SampleGrid, axis: 'x' | 'y') => (axis === 'x' ? grid.sizeKm : grid.heightKm) * 1000

/**
 * Normalized map coordinate of grid sample index i along an axis.
 * Offset from the center is (i − padding − (n − 1) / 2) × spacing (SampleGrid), divided by the length of the range.
 */
export const sampleToNormalized = (grid: SampleGrid, i: number, axis: 'x' | 'y') =>
  0.5 + (globalIndex(grid, i, axis) - (globalN(grid, axis) - 1) / 2) * grid.spacing / rangeM(grid, axis)

export const normalizedToSample = (grid: SampleGrid, u: number, axis: 'x' | 'y') =>
  grid.padding + ((axis === 'x' ? grid.nx : grid.ny) - 1) / 2 + (u - 0.5) * rangeM(grid, axis) / grid.spacing

/**
 * Nodes of coarseCorrection for a grid around the same center: `range` is the map range the points lie in, which is
 * larger than the grid's own for the playable map of CS2
 */
export const correctionNodes = (range: Pick<PointRange, 'sizeKm' | 'heightKm'>, grid: SampleGrid): CoarseNodes =>
  ({ nx: COARSE_SIZE, ny: COARSE_SIZE, spanX: range.sizeKm / grid.sizeKm, spanY: range.heightKm / grid.heightKm })

/** Taps and weights of the B-spline per sample index along one axis (coarse grid of `size` nodes over `span`) */
const axisTaps = (grid: SampleGrid, axis: 'x' | 'y', size: number, span: number) => {
  const count = axis === 'x' ? grid.width : grid.height
  const last = size - 1
  const taps = new Int32Array(count * 4)
  const weights = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) {
    const v = Math.min(Math.max(sampleToNormalized(grid, i, axis), 0), 1)
    const u = span === 1 ? v : Math.min(Math.max((v - 0.5) / span + 0.5, 0), 1)
    const c = u * last
    const f = Math.floor(c)
    const t = c - f
    for (let k = 0; k < 4; k++) {
      taps[i * 4 + k] = Math.min(Math.max(f - 1 + k, 0), last)
      weights[i * 4 + k] = B_SPLINE(k - 1 - t)
    }
  }
  return { taps, weights }
}

/**
 * Correction on a grid from the coarse grid (coarseCorrection, computed once per DL and shared by the chunks): cubic
 * B-spline, separable because the normalized coordinates are axis-aligned with the grid. The padding takes the edge value
 * (positions clamped to 0..1, as Ver2).
 * The axes are mapped separately, so rectangles and DL chunks (grid.origin) use their own offsets along x and y.
 * `nodes`: where the coarse grid lies (correctionNodes, or those of the seabed detail). `out` (of the grid's size) is
 * written instead of a new array (the preview reuses one while a point is dragged)
 */
export const correctionFromCoarse = (coarse: Float32Array, grid: SampleGrid, nodes: CoarseNodes, out?: Float32Array): Float32Array => {
  const { width, height } = grid
  const x = axisTaps(grid, 'x', nodes.nx, nodes.spanX)
  const y = axisTaps(grid, 'y', nodes.ny, nodes.spanY)
  // Horizontal pass: nodes.ny rows x width columns
  const tmp = new Float32Array(nodes.ny * width)
  for (let r = 0; r < nodes.ny; r++) {
    const row = r * nodes.nx
    for (let i = 0; i < width; i++) {
      const b = i * 4
      tmp[r * width + i] = x.weights[b]! * coarse[row + x.taps[b]!]! + x.weights[b + 1]! * coarse[row + x.taps[b + 1]!]!
        + x.weights[b + 2]! * coarse[row + x.taps[b + 2]!]! + x.weights[b + 3]! * coarse[row + x.taps[b + 3]!]!
    }
  }
  // Vertical pass: every sample is written, into `out` when it has the size
  const result = out && out.length === width * height ? out : new Float32Array(width * height)
  for (let j = 0; j < height; j++) {
    const b = j * 4
    const r0 = y.taps[b]! * width
    const r1 = y.taps[b + 1]! * width
    const r2 = y.taps[b + 2]! * width
    const r3 = y.taps[b + 3]! * width
    const w0 = y.weights[b]!
    const w1 = y.weights[b + 1]!
    const w2 = y.weights[b + 2]!
    const w3 = y.weights[b + 3]!
    const o = j * width
    for (let i = 0; i < width; i++) {
      result[o + i] = w0 * tmp[r0 + i]! + w1 * tmp[r1 + i]! + w2 * tmp[r2 + i]! + w3 * tmp[r3 + i]!
    }
  }
  return result
}

/** Tolerances for comparing ranges (floating-point noise only) */
const SAME_DEG = 1e-7 // about 1 cm
const SAME_KM = 1e-6
const SAME_ANGLE = 1e-6
const INSIDE_EPS = 1e-9

type PointsUpdate =
  | { kind: 'same', points: DepthPoint[] }
  /** Only the rotation changed: points moved so that they stay on the same ground; `dropped` fell outside */
  | { kind: 'rotated', points: DepthPoint[], dropped: number }
  /** Center or size changed: back to the default corners; `lost` = non-default points that are gone */
  | { kind: 'cleared', points: DepthPoint[], lost: number }

/** Points that differ from the default (non-corner points, or corners with a value) */
const nonDefaultCount = (points: DepthPoint[]) =>
  points.filter((p, i) => i >= CORNER_COUNT || p.depth !== 0).length

/**
 * Points for a new range (ADR 0007 §4).
 * Ground offset of a normalized offset d = (x − 0.5, y − 0.5) is R(−angle) d with
 * R(θ) = [[cos θ, sin θ], [−sin θ, cos θ]] (gridToWorld). Keeping the ground point fixed gives
 * d' = R(angle' − angle) d, with d in true proportions (the sides of a rectangle differ). Example: angle +90 moves a point at the right edge to the top edge.
 * Corners stay at the corners with their values.
 */
export const updatePointsForRange = (prev: PointRange, next: PointRange, points: DepthPoint[]): PointsUpdate => {
  const sameCenter = Math.abs(prev.lng - next.lng) < SAME_DEG && Math.abs(prev.lat - next.lat) < SAME_DEG
  const sameSize = Math.abs(prev.sizeKm - next.sizeKm) < SAME_KM && Math.abs(prev.heightKm - next.heightKm) < SAME_KM
  if (!sameCenter || !sameSize) {
    return { kind: 'cleared', points: defaultDepthPoints(), lost: nonDefaultCount(points) }
  }
  let delta = (next.angle - prev.angle) % 360
  if (Math.abs(delta) < SAME_ANGLE || Math.abs(Math.abs(delta) - 360) < SAME_ANGLE) {
    return { kind: 'same', points: points.map(p => ({ ...p })) }
  }
  delta = delta * Math.PI / 180
  const cos = Math.cos(delta)
  const sin = Math.sin(delta)
  const out: DepthPoint[] = points.slice(0, CORNER_COUNT).map(p => ({ ...p }))
  const ratio = next.heightKm / next.sizeKm
  let dropped = 0
  for (let k = CORNER_COUNT; k < points.length; k++) {
    const p = points[k]!
    const dx = p.x - 0.5
    const dy = (p.y - 0.5) * ratio
    const x = 0.5 + cos * dx + sin * dy
    const y = 0.5 + (cos * dy - sin * dx) / ratio
    if (x < -INSIDE_EPS || x > 1 + INSIDE_EPS || y < -INSIDE_EPS || y > 1 + INSIDE_EPS) {
      dropped++
      continue
    }
    out.push({ x: Math.min(Math.max(x, 0), 1), y: Math.min(Math.max(y, 0), 1), depth: p.depth })
  }
  return { kind: 'rotated', points: out, dropped }
}
