/**
 * Water narrower than the grid (ADR 0005 §25).
 * The water mask only knows whether a sample lies in water, so rivers narrower than about two samples break up
 * or vanish. Here the thin parts of fresh water polygons are found from the geometry and turned into
 * centerline points with their half width; the shader carves a channel at least about 1.5 samples wide
 * through them, as deep as the fresh water profile would make it if the grid were fine enough.
 *
 * 1. Fresh water edges oriented with the water on the left (WaterRasterizer). Edges shared by two fresh polygons
 *    (one in each direction) are not banks and are dropped
 * 2. From points every SAMPLE_STEP px along each bank, cast a ray into the water up to MAX_WIDTH_PX; the first
 *    opposite bank hit gives the width w, and the midpoint is a centerline point with half width w / 2
 * 3. Each centerline point is splatted onto the grid: every sample keeps the point with the largest weight
 *    k = 1 − smoothstep(core, core + 1 px, r), core = max(0.5 px, w / 2) (the same weight as the shader)
 */
import { smoothstep } from '~/utils/math'
import { WATER_FRESH, WATER_OCEAN } from './rasterize'
import type { RasterSize } from '~/types/grid'

/** Widths below this (px) are thin; the carving fades out from FADE_START_PX to here (shader) */
export const THIN_MAX_WIDTH_PX = 2.5
export const THIN_FADE_START_PX = 1.5
/** Flat core radius (px) at least, and the falloff (px) outside the core */
export const THIN_CORE_PX = 0.5
export const THIN_FALLOFF_PX = 1

const SAMPLE_STEP = 0.25
const NONE = 1e6

interface ThinWaterFields {
  /** Distance (m) from each sample to its centerline point; NONE (1e6) where there is none */
  thinDist: Float32Array
  /** Half width (m) of the water at that centerline point */
  thinHalf: Float32Array
  /** Number of centerline points (stats) */
  points: number
  /** The banks that have another one opposite within MAX_WIDTH_PX (x0, y0, x1, y1 per edge, px) */
  banks: Float32Array
}

const thinWeight = (rPx: number, halfPx: number) => {
  const core = Math.max(THIN_CORE_PX, halfPx)
  return 1 - smoothstep(core, core + THIN_FALLOFF_PX, rPx)
}

export const buildThinWater = (shore: Float32Array, size: RasterSize, spacing: number): ThinWaterFields => {
  const samples = size.width * size.height
  const segs = dropShared(shore)
  const count = segs.length / 4
  const thinDist = new Float32Array(samples).fill(NONE)
  const thinHalf = new Float32Array(samples)
  const weight = new Float32Array(samples)
  if (count === 0) return { thinDist, thinHalf, points: 0, banks: segs }

  const index = new BucketIndex(segs, size, 2)
  let points = 0
  const banks: number[] = []
  for (let s = 0; s < count; s++) {
    const x0 = segs[s * 4]!
    const y0 = segs[s * 4 + 1]!
    const x1 = segs[s * 4 + 2]!
    const y1 = segs[s * 4 + 3]!
    const len = Math.hypot(x1 - x0, y1 - y0)
    if (len === 0) continue
    // Inward (water side) normal: left of the direction
    const nx = -(y1 - y0) / len
    const ny = (x1 - x0) / len
    const steps = Math.max(1, Math.ceil(len / SAMPLE_STEP))
    const before = points
    for (let k = 0; k < steps; k++) {
      const t = (k + 0.5) / steps
      const px = x0 + (x1 - x0) * t
      const py = y0 + (y1 - y0) * t
      if (px < -3 || py < -3 || px > size.width + 2 || py > size.height + 2) continue
      const w = index.castOpposite(px, py, nx, ny, THIN_MAX_WIDTH_PX, s)
      if (w === Infinity) continue
      points++
      splat(px + nx * w / 2, py + ny * w / 2, w / 2, size, spacing, thinDist, thinHalf, weight)
    }
    if (points > before) banks.push(x0, y0, x1, y1)
  }
  return { thinDist, thinHalf, points, banks: new Float32Array(banks) }
}

/**
 * The distance to the shore (sdf, m, negative in the water; changed in place) of the samples in thin water. The water fields
 * find out by the mask on both sides of an edge whether it is a shore, which fails where the water is narrower than the
 * samples: a sample that happens to lie in such a river took the distance to some other shore, and was carved into a pit
 * far deeper than the river. The banks here are shores for sure, so no sample in the water is farther from the shore than from them
 */
export const tightenThinShore = (sdf: Float32Array, mask: Uint8Array, banks: Float32Array, { width, height }: RasterSize, spacing: number) => {
  // From a sample in the thin water to the nearer bank
  const reach = THIN_MAX_WIDTH_PX / 2
  forSamplesNear(banks, { width, height }, reach, (i, r) => {
    if ((mask[i]! & (WATER_OCEAN | WATER_FRESH)) !== WATER_FRESH) return
    const d = -r * spacing
    if (d > sdf[i]!) sdf[i] = d
  })
}

const splat = (
  cx: number,
  cy: number,
  half: number,
  size: RasterSize,
  spacing: number,
  thinDist: Float32Array,
  thinHalf: Float32Array,
  weight: Float32Array,
) => {
  const reach = Math.max(THIN_CORE_PX, half) + THIN_FALLOFF_PX
  const i0 = Math.max(0, Math.ceil(cx - reach))
  const i1 = Math.min(size.width - 1, Math.floor(cx + reach))
  const j0 = Math.max(0, Math.ceil(cy - reach))
  const j1 = Math.min(size.height - 1, Math.floor(cy + reach))
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const r = Math.hypot(i - cx, j - cy)
      const k = thinWeight(r, half)
      if (k <= 0) continue
      const idx = j * size.width + i
      if (k > weight[idx]! || (k === weight[idx] && half * spacing > thinHalf[idx]!)) {
        weight[idx] = k
        thinDist[idx] = r * spacing
        thinHalf[idx] = half * spacing
      }
    }
  }
}

/** Drop edges that appear in both directions (shared by two fresh polygons, water on both sides) */
const dropShared = (shore: Float32Array): Float32Array => {
  const count = shore.length / 4
  const key = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`
  const seen = new Map<string, number>()
  for (let s = 0; s < count; s++) {
    const a = key(shore[s * 4]!, shore[s * 4 + 1]!)
    const b = key(shore[s * 4 + 2]!, shore[s * 4 + 3]!)
    seen.set(`${a}|${b}`, s)
  }
  const out: number[] = []
  for (let s = 0; s < count; s++) {
    const a = key(shore[s * 4]!, shore[s * 4 + 1]!)
    const b = key(shore[s * 4 + 2]!, shore[s * 4 + 3]!)
    if (seen.has(`${b}|${a}`)) continue
    out.push(shore[s * 4]!, shore[s * 4 + 1]!, shore[s * 4 + 2]!, shore[s * 4 + 3]!)
  }
  return new Float32Array(out)
}

/** Uniform bucket grid of segments for short ray casts */
class BucketIndex {
  private cols: number
  private rows: number
  private starts: Int32Array
  private items: Int32Array

  constructor(private segs: Float32Array, size: RasterSize, private cell: number) {
    // Margin of 4 px around the grid (edges just outside still count as banks)
    this.cols = Math.ceil((size.width + 8) / cell)
    this.rows = Math.ceil((size.height + 8) / cell)
    const n = this.cols * this.rows
    const counts = new Int32Array(n + 1)
    const count = segs.length / 4
    const forEachCell = (s: number, f: (c: number) => void) => {
      const [a0, a1] = this.range(Math.min(segs[s * 4]!, segs[s * 4 + 2]!), Math.max(segs[s * 4]!, segs[s * 4 + 2]!), this.cols)
      const [b0, b1] = this.range(Math.min(segs[s * 4 + 1]!, segs[s * 4 + 3]!), Math.max(segs[s * 4 + 1]!, segs[s * 4 + 3]!), this.rows)
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) f(b * this.cols + a)
    }
    for (let s = 0; s < count; s++) forEachCell(s, (c) => { counts[c + 1]!++ })
    for (let c = 0; c < n; c++) counts[c + 1]! += counts[c]!
    this.starts = counts.slice()
    this.items = new Int32Array(counts[n]!)
    const fill = counts.slice(0, n)
    for (let s = 0; s < count; s++) forEachCell(s, (c) => { this.items[fill[c]!++] = s })
  }

  /** Cell index range of [lo, hi] in grid px along an axis of `count` cells, clamped */
  private range(lo: number, hi: number, count: number): [number, number] {
    const max = count - 1
    const a = Math.min(Math.max(Math.floor((lo + 4) / this.cell), 0), max)
    const b = Math.min(Math.max(Math.floor((hi + 4) / this.cell), 0), max)
    return [a, b]
  }

  /**
   * Distance along the ray (px, nx, ny unit) to the first bank facing back (its water side towards the ray
   * origin, i.e. the opposite bank), up to maxT; Infinity when none
   */
  castOpposite(px: number, py: number, nx: number, ny: number, maxT: number, self: number): number {
    const ex = px + nx * maxT
    const ey = py + ny * maxT
    const [a0, a1] = this.range(Math.min(px, ex), Math.max(px, ex), this.cols)
    const [b0, b1] = this.range(Math.min(py, ey), Math.max(py, ey), this.rows)
    const segs = this.segs
    let best = Infinity
    for (let b = b0; b <= b1; b++) {
      for (let a = a0; a <= a1; a++) {
        const c = b * this.cols + a
        for (let k = this.starts[c]!; k < this.starts[c + 1]!; k++) {
          const s = this.items[k]!
          if (s === self) continue
          const x0 = segs[s * 4]!
          const y0 = segs[s * 4 + 1]!
          const dx = segs[s * 4 + 2]! - x0
          const dy = segs[s * 4 + 3]! - y0
          // Opposite bank: its inward normal (−dy, dx) points against the ray
          if (-dy * nx + dx * ny >= 0) continue
          const den = nx * dy - ny * dx
          if (den === 0) continue
          const qx = x0 - px
          const qy = y0 - py
          const t = (qx * dy - qy * dx) / den
          const u = (qx * ny - qy * nx) / den
          if (t > 1e-6 && t < best && t <= maxT && u >= 0 && u <= 1) best = t
        }
      }
    }
    return best
  }
}

/**
 * Water lines (ADR 0005 §26): distance (m) from each sample to the nearest waterway segment, up to the reach of
 * the widest line (core max(0.5 px, MAX_LINE_WIDTH_M / 2) plus the falloff) and a margin; NONE beyond. The width itself is
 * applied in the shader, so changing it does not need a rebuild.
 */
export const MAX_LINE_WIDTH_M = 15
/** Distances this far (px) beyond the channel too: the preview interpolates them between the samples */
export const LINE_MARGIN_PX = 1.5

export const buildLineDistance = (lines: Float32Array, size: RasterSize, spacing: number): Float32Array => {
  const out = new Float32Array(size.width * size.height).fill(NONE)
  const reach = Math.max(THIN_CORE_PX, MAX_LINE_WIDTH_M / 2 / spacing) + THIN_FALLOFF_PX + LINE_MARGIN_PX
  forSamplesNear(lines, size, reach, (i, r) => {
    const m = r * spacing
    if (m < out[i]!) out[i] = m
  })
  return out
}

/** Each sample within reach (px) of a segment (x0, y0, x1, y1 each, px) with its distance to it (px); a sample may come more than once */
const forSamplesNear = (segments: Float32Array, size: RasterSize, reach: number, visit: (i: number, r: number) => void) => {
  const count = segments.length / 4
  for (let s = 0; s < count; s++) {
    const x0 = segments[s * 4]!
    const y0 = segments[s * 4 + 1]!
    const dx = segments[s * 4 + 2]! - x0
    const dy = segments[s * 4 + 3]! - y0
    const len2 = dx * dx + dy * dy
    // Pieces of at most 4 px so that the scanned boxes stay small for long diagonal segments
    const pieces = Math.max(1, Math.ceil(Math.sqrt(len2) / 4))
    for (let p = 0; p < pieces; p++) {
      const ax = x0 + dx * p / pieces
      const ay = y0 + dy * p / pieces
      const bx = x0 + dx * (p + 1) / pieces
      const by = y0 + dy * (p + 1) / pieces
      const i0 = Math.max(0, Math.ceil(Math.min(ax, bx) - reach))
      const i1 = Math.min(size.width - 1, Math.floor(Math.max(ax, bx) + reach))
      const j0 = Math.max(0, Math.ceil(Math.min(ay, by) - reach))
      const j1 = Math.min(size.height - 1, Math.floor(Math.max(ay, by) + reach))
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          // Distance to the whole segment (the pieces only limit the scan)
          const t = len2 > 0 ? Math.min(Math.max(((i - x0) * dx + (j - y0) * dy) / len2, 0), 1) : 0
          const r = Math.hypot(i - x0 - dx * t, j - y0 - dy * t)
          if (r <= reach) visit(j * size.width + i, r)
        }
      }
    }
  }
}
