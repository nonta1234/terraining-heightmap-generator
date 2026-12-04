/**
 * Area depth correction (ADR 0007).
 * Points in coordinates normalized to the map range (x right, y down, 0..1) carry a correction C (m, positive = deeper)
 * that is added to the target depth T inside water (ADR 0005 §22).
 * Interpolation: thin-plate spline RBF with a linear term, clamped to the points' min..max,
 * computed on a coarse COARSE_SIZE² grid and upsampled to the proxy grid with a cubic B-spline (ADR 0007 §1 / §2).
 */
import type { ProxyGrid } from '~/core/proxy/grid'
import { B_SPLINE } from '~/core/proxy/resample'

export interface DepthPoint {
  x: number
  y: number
  /** Correction (m), positive = deeper */
  depth: number
}

/** Range of the correction input (m) */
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
export const COARSE_SIZE = 257

const tps = (r2: number) => (r2 > 0 ? 0.5 * r2 * Math.log(r2) : 0) // r² ln r = ½ r² ln r²

/**
 * Thin-plate spline through the points. Points closer than 1e-9 to an earlier one are dropped (singular system).
 * Returns the evaluator, or a constant when all values are equal.
 */
export const thinPlateSpline = (input: DepthPoint[]): ((x: number, y: number) => number) => {
  const pts: DepthPoint[] = []
  for (const p of input) {
    if (!pts.some(q => (q.x - p.x) ** 2 + (q.y - p.y) ** 2 < 1e-18)) pts.push(p)
  }
  if (pts.length === 0) return () => 0
  const first = pts[0].depth
  if (pts.every(p => p.depth === first)) return () => first

  const n = pts.length
  const m = n + 3
  // Augmented matrix [A | b] of [K P; Pᵀ 0] [w; a] = [f; 0]
  const A = Array.from({ length: m }, () => new Float64Array(m + 1))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      A[i][j] = tps((pts[i].x - pts[j].x) ** 2 + (pts[i].y - pts[j].y) ** 2)
    }
    A[i][n] = A[n][i] = 1
    A[i][n + 1] = A[n + 1][i] = pts[i].x
    A[i][n + 2] = A[n + 2][i] = pts[i].y
    A[i][m] = pts[i].depth
  }
  const sol = solve(A, m)
  if (!sol) {
    // Collinear points only: no unique plane. Fall back to the mean
    const mean = pts.reduce((s, p) => s + p.depth, 0) / n
    return () => mean
  }
  const w = sol.subarray(0, n)
  const [a0, ax, ay] = [sol[n], sol[n + 1], sol[n + 2]]
  return (x: number, y: number) => {
    let v = a0 + ax * x + ay * y
    for (let i = 0; i < n; i++) v += w[i] * tps((x - pts[i].x) ** 2 + (y - pts[i].y) ** 2)
    return v
  }
}

/** Gaussian elimination with partial pivoting on an augmented m x (m + 1) matrix; null when singular */
const solve = (A: Float64Array[], m: number): Float64Array | null => {
  for (let c = 0; c < m; c++) {
    let p = c
    for (let r = c + 1; r < m; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    if (Math.abs(A[p][c]) < 1e-12) return null
    ;[A[c], A[p]] = [A[p], A[c]]
    for (let r = c + 1; r < m; r++) {
      const f = A[r][c] / A[c][c]
      if (f === 0) continue
      for (let k = c; k <= m; k++) A[r][k] -= f * A[c][k]
    }
  }
  const x = new Float64Array(m)
  for (let r = m - 1; r >= 0; r--) {
    let s = A[r][m]
    for (let k = r + 1; k < m; k++) s -= A[r][k] * x[k]
    x[r] = s / A[r][r]
  }
  return x
}

/** Correction on the coarse grid (row-major, y down), clamped to the points' min..max */
export const coarseCorrection = (points: DepthPoint[]): Float32Array => {
  const f = thinPlateSpline(points)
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
      const v = f(i * step, j * step)
      out[j * COARSE_SIZE + i] = v < lo ? lo : v > hi ? hi : v
    }
  }
  return out
}

/**
 * Normalized map coordinate of proxy sample index i (same for both axes).
 * Offset from the center is (i − padding − (n − 1) / 2) × spacing (ProxyGrid), divided by the map side L.
 */
export const sampleToNormalized = (grid: ProxyGrid, i: number) =>
  0.5 + (i - grid.padding - (grid.n - 1) / 2) * grid.spacing / (grid.sizeKm * 1000)

export const normalizedToSample = (grid: ProxyGrid, u: number) =>
  grid.padding + (grid.n - 1) / 2 + (u - 0.5) * grid.sizeKm * 1000 / grid.spacing

/**
 * Correction on the proxy grid (side²): cubic B-spline of the coarse grid, separable because the normalized
 * coordinates are axis-aligned with the grid. The padding takes the edge value (positions clamped to 0..1, as Ver2).
 */
export const correctionOnGrid = (points: DepthPoint[], grid: ProxyGrid): Float32Array => {
  const coarse = coarseCorrection(points)
  const side = grid.side
  const K = COARSE_SIZE
  const last = K - 1
  // Taps and weights per sample index (both axes use the same mapping)
  const taps = new Int32Array(side * 4)
  const weights = new Float32Array(side * 4)
  for (let i = 0; i < side; i++) {
    const u = Math.min(Math.max(sampleToNormalized(grid, i), 0), 1)
    const c = u * last
    const f = Math.floor(c)
    const t = c - f
    for (let k = 0; k < 4; k++) {
      taps[i * 4 + k] = Math.min(Math.max(f - 1 + k, 0), last)
      weights[i * 4 + k] = B_SPLINE(k - 1 - t)
    }
  }
  // Horizontal pass: K rows x side columns
  const tmp = new Float32Array(K * side)
  for (let r = 0; r < K; r++) {
    const row = r * K
    for (let i = 0; i < side; i++) {
      const b = i * 4
      tmp[r * side + i] = weights[b] * coarse[row + taps[b]] + weights[b + 1] * coarse[row + taps[b + 1]]
        + weights[b + 2] * coarse[row + taps[b + 2]] + weights[b + 3] * coarse[row + taps[b + 3]]
    }
  }
  // Vertical pass
  const out = new Float32Array(side * side)
  for (let j = 0; j < side; j++) {
    const b = j * 4
    const r0 = taps[b] * side
    const r1 = taps[b + 1] * side
    const r2 = taps[b + 2] * side
    const r3 = taps[b + 3] * side
    const w0 = weights[b]
    const w1 = weights[b + 1]
    const w2 = weights[b + 2]
    const w3 = weights[b + 3]
    const o = j * side
    for (let i = 0; i < side; i++) {
      out[o + i] = w0 * tmp[r0 + i] + w1 * tmp[r1 + i] + w2 * tmp[r2 + i] + w3 * tmp[r3 + i]
    }
  }
  return out
}
