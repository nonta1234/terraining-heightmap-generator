/**
 * Water narrower than the grid (ADR 0005 §25).
 * The water mask only knows whether a sample lies in water, so rivers narrower than about two samples break up
 * or vanish. Here the thin parts of fresh water polygons are found from the geometry and turned into
 * centerline points with their half width; the shader carves a channel through them with sides of 2 samples, as deep as
 * the fresh water profile would make it if the grid were fine enough, and shallower the narrower the water is than a sample.
 *
 * 1. Fresh water edges oriented with the water on the left (WaterRasterizer). Edges shared by two fresh polygons
 *    (one in each direction) are not banks and are dropped
 * 2. From points every SAMPLE_STEP px along each bank, cast a ray into the water up to MAX_WIDTH_PX; the first
 *    opposite bank hit gives the width w, and the midpoint is a centerline point with half width w / 2. Not in the
 *    corners of wider water (a pond), where the banks are close too but open up right away
 * 3. The widths are evened out along the water (evenHalves)
 * 4. Each centerline point is splatted onto the grid: every sample keeps the point with the largest weight
 *    k = 1 − smoothstep(core, core + 2 px, r), core = max(w / 2 − 1 px, 0), times its fade (the same weight as the shader)
 * 5. The samples beside them get the distance alone (beside): a river the samples miss is not in the water fields at all
 */
import { smoothstep } from '~/utils/math'
import { PROFILE_LIMITS } from './profile'
import { WATER_FRESH, WATER_OCEAN } from './rasterize'
import type { RasterSize } from '~/types/grid'

/** Widths below this (px) are thin; the carving fades out from FADE_START_PX to here (shader) */
export const THIN_MAX_WIDTH_PX = 2.5
export const THIN_FADE_START_PX = 1.5
/** Width (px) of the sides of the thin water channel, half of it on each side of the bank */
export const THIN_SLOPE_PX = 2
/** Flat radius (px) of the thin water channel around the centerline, by the half width (px) of the water */
export const thinCorePx = (halfPx: number) => Math.max(halfPx - THIN_SLOPE_PX / 2, 0)
/** How far (px) around the area banks change the thin water in it: across the water, along it (evenHalves) and the sides */
export const THIN_REACH_PX = 8

/**
 * A corner of wider water: its banks open at more than this angle (degrees), and within CORNER_REACH_PX from there the water is
 * wider than MAX_WIDTH_PX. Both are needed: the banks of a thin river stand at an angle too in its bends and at its ends
 */
const CORNER_ANGLE = 30
const CORNER_REACH_PX = 2.5
const CORNER_COS = Math.cos(CORNER_ANGLE * Math.PI / 180)

const SAMPLE_STEP = 0.25
/** The widths are averaged with those this near (px) */
const EVEN_PX = 3
const NONE = 1e6
/** How far (m) beside the thin water its distance is known, and at least so many px: as far as the widest bank */
const BESIDE_M = PROFILE_LIMITS.fresh.land
const BESIDE_PX = 4
/** As far (px) from its points each sample beside the thin water knows the nearest one from the start: a whole sample past the sides of the channel */
const NEXT_PX = 3

export interface ThinWaterFields {
  /** Distance (m) from each sample to its centerline point; NONE (1e6) where there is none within BESIDE_M */
  thinDist: Float32Array
  /** Half width (m) of the water at that centerline point; 0 beside the water */
  thinHalf: Float32Array
  /** Number of centerline points (stats) */
  points: number
  /** The banks that have another one opposite within MAX_WIDTH_PX (x0, y0, x1, y1 per edge, px) */
  banks: Float32Array
}

const thinWeight = (rPx: number, halfPx: number) => {
  const core = thinCorePx(halfPx)
  // Water that is left to the mask carves nothing, and must not take the place of thin water beside it
  return (1 - smoothstep(core, core + THIN_SLOPE_PX, rPx)) * (1 - smoothstep(THIN_FADE_START_PX, THIN_MAX_WIDTH_PX, 2 * halfPx))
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
  /** x, y and half width (px) of each centerline point */
  const centers: number[] = []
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
    let isBank = false
    for (let k = 0; k < steps; k++) {
      const t = (k + 0.5) / steps
      const px = x0 + (x1 - x0) * t
      const py = y0 + (y1 - y0) * t
      if (px < -3 || py < -3 || px > size.width + 2 || py > size.height + 2) continue
      const hit = index.castOpposite(px, py, nx, ny, THIN_MAX_WIDTH_PX, s)
      if (!hit) continue
      isBank = true
      const cx = px + nx * hit.t / 2
      const cy = py + ny * hit.t / 2
      if (inCorner(index, cx, cy, nx, ny, hit.segment)) continue
      centers.push(cx, cy, hit.t / 2)
    }
    if (isBank) banks.push(x0, y0, x1, y1)
  }
  const halves = evenHalves(centers, size)
  for (let p = 0; p < halves.length; p++) splat(centers[p * 3]!, centers[p * 3 + 1]!, halves[p]!, size, spacing, thinDist, thinHalf, weight)
  beside(centers, halves, size, spacing, thinDist, thinHalf)
  return { thinDist, thinHalf, points: halves.length, banks: new Float32Array(banks) }
}

/**
 * The half widths (px) of the centerline points, each averaged with those within EVEN_PX. The mapped shapes are simplified
 * and pinch in bends, where the channel, as deep as the water is wide, would break up
 */
const evenHalves = (centers: number[], size: RasterSize): Float32Array => {
  const count = centers.length / 3
  // By pixels, not by points: the points lie much closer (SAMPLE_STEP, from both banks), and long rivers stay fast
  const margin = EVEN_PX + 4
  const cols = size.width + 2 * margin
  const cells = new Map<number, number>()
  const cellOf = new Uint32Array(count)
  /** Key, number of points, and their sums of x, y and half width per cell */
  const keys: number[] = []
  const points: number[] = []
  const xs: number[] = []
  const ys: number[] = []
  const halves: number[] = []
  for (let p = 0; p < count; p++) {
    const x = centers[p * 3]!
    const y = centers[p * 3 + 1]!
    const key = Math.floor(y + margin) * cols + Math.floor(x + margin)
    let c = p > 0 && keys[cellOf[p - 1]!] === key ? cellOf[p - 1]! : cells.get(key)
    if (c === undefined) {
      c = keys.push(key) - 1
      cells.set(key, c)
      for (const sums of [points, xs, ys, halves]) sums.push(0)
    }
    cellOf[p] = c
    points[c]!++
    xs[c]! += x
    ys[c]! += y
    halves[c]! += centers[p * 3 + 2]!
  }
  const even = new Float32Array(keys.length)
  for (let c = 0; c < keys.length; c++) {
    const x = xs[c]! / points[c]!
    const y = ys[c]! / points[c]!
    let half = 0
    let total = 0
    for (let j = -EVEN_PX; j <= EVEN_PX; j++) {
      for (let i = -EVEN_PX; i <= EVEN_PX; i++) {
        const o = cells.get(keys[c]! + j * cols + i)
        if (o === undefined) continue
        const dx = xs[o]! / points[o]! - x
        const dy = ys[o]! / points[o]! - y
        const w = Math.max(1 - Math.sqrt(dx * dx + dy * dy) / EVEN_PX, 0)
        half += w * halves[o]!
        total += w * points[o]!
      }
    }
    even[c] = half / total
  }
  return Float32Array.from(cellOf, c => even[c]!)
}

/** Whether the point between a bank (its inward normal nx, ny) and the opposite one (segment) is in a corner of wider water */
const inCorner = (index: BucketIndex, cx: number, cy: number, nx: number, ny: number, segment: number) => {
  const o = index.normal(segment)
  if (nx * o.x + ny * o.y <= -CORNER_COS) return false
  // The banks open the way both normals point to
  const len = Math.hypot(nx + o.x, ny + o.y)
  const dx = (nx + o.x) / len
  const dy = (ny + o.y) / len
  const open = index.castOpposite(cx, cy, dx, dy, CORNER_REACH_PX, -1)?.t ?? CORNER_REACH_PX
  for (let t = SAMPLE_STEP; t <= open; t += SAMPLE_STEP) if (index.isClear(cx + dx * t, cy + dy * t, THIN_MAX_WIDTH_PX / 2)) return true
  return false
}

/**
 * The distance to the shore (sdf, m, negative in the water; changed in place) of the samples in thin water. The water fields
 * find out by the mask on both sides of an edge whether it is a shore, which fails where the water is narrower than the
 * samples: a sample that happens to lie in such a river took the distance to some other shore, and was carved into a pit
 * far deeper than the river. The banks here are shores for sure, so no sample in the water is farther from the shore than from them.
 * Not where the sea is right behind them: the line across a river mouth, from shore to shore, is such a bank by its ends alone
 */
export const tightenThinShore = (sdf: Float32Array, mask: Uint8Array, banks: Float32Array, { width, height }: RasterSize, spacing: number) => {
  // From a sample in the thin water to the nearer bank
  const reach = THIN_MAX_WIDTH_PX / 2
  forSamplesNear(banks, { width, height }, reach, (i, r, s, t) => {
    if ((mask[i]! & (WATER_OCEAN | WATER_FRESH)) !== WATER_FRESH) return
    const d = -r * spacing
    if (d <= sdf[i]!) return
    // A sample behind the bank (the water is on its left): 1 px on, so that the nearest one is never before it
    const dx = banks[s * 4 + 2]! - banks[s * 4]!
    const dy = banks[s * 4 + 3]! - banks[s * 4 + 1]!
    const len = Math.hypot(dx, dy) || 1
    const x = Math.round(banks[s * 4]! + dx * t + dy / len)
    const y = Math.round(banks[s * 4 + 1]! + dy * t - dx / len)
    if (x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x]! & WATER_OCEAN) return
    sdf[i] = d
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
  // Wider water is held by the samples
  const next = half < 1 ? NEXT_PX : 0
  const reach = Math.max(thinCorePx(half) + THIN_SLOPE_PX, next)
  const i0 = Math.max(0, Math.ceil(cx - reach))
  const i1 = Math.min(size.width - 1, Math.floor(cx + reach))
  const j0 = Math.max(0, Math.ceil(cy - reach))
  const j1 = Math.min(size.height - 1, Math.floor(cy + reach))
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const r = Math.sqrt((i - cx) ** 2 + (j - cy) ** 2)
      const k = thinWeight(r, half)
      const idx = j * size.width + i
      if (k <= 0) {
        if (r <= next && !(weight[idx]! > 0) && r * spacing < thinDist[idx]!) thinDist[idx] = r * spacing
        continue
      }
      if (k > weight[idx]! || (k === weight[idx] && half * spacing > thinHalf[idx]!)) {
        weight[idx] = k
        thinDist[idx] = r * spacing
        thinHalf[idx] = half * spacing
      }
    }
  }
}

/**
 * The distance to the nearest centerline point for the samples farther from the thin water than splat goes. It spreads from
 * sample to sample, each with its point, so that the cost goes with the land beside the water
 */
const beside = (centers: number[], halves: Float32Array, { width, height }: RasterSize, spacing: number, thinDist: Float32Array, thinHalf: Float32Array) => {
  const reach = Math.max(BESIDE_M, BESIDE_PX * spacing) + spacing
  /** As thinDist holds it, or a sample would come again and again. Math.hypot is many times slower */
  const away = (dx: number, dy: number) => Math.fround(Math.sqrt(dx * dx + dy * dy) * spacing)
  /** Samples just reached, each with its point and the distance to it */
  let reached: number[] = []
  // From the outer ones of splat: there are far more points than samples to go on from
  const isOuter = (k: number) =>
    thinDist[k - 1] === NONE || thinDist[k + 1] === NONE || thinDist[k - width] === NONE || thinDist[k + width] === NONE
    || thinDist[k - width - 1] === NONE || thinDist[k - width + 1] === NONE || thinDist[k + width - 1] === NONE || thinDist[k + width + 1] === NONE
  for (let p = 0; p < halves.length; p++) {
    if (halves[p]! >= 1) continue
    const x = centers[p * 3]!
    const y = centers[p * 3 + 1]!
    const i1 = Math.min(Math.floor(x + NEXT_PX), width - 1)
    const j1 = Math.min(Math.floor(y + NEXT_PX), height - 1)
    for (let j = Math.max(Math.ceil(y - NEXT_PX), 0); j <= j1; j++) {
      for (let i = Math.max(Math.ceil(x - NEXT_PX), 0); i <= i1; i++) {
        const k = j * width + i
        if (thinHalf[k]! > 0) continue
        const d = away(i - x, j - y)
        if (d === thinDist[k] && isOuter(k)) reached.push(k, p, d)
      }
    }
  }
  while (reached.length > 0) {
    const from = reached
    reached = []
    for (let n = 0; n < from.length; n += 3) {
      const o = from[n]!
      const p = from[n + 1]!
      // A nearer point came after this one
      if (from[n + 2]! > thinDist[o]!) continue
      const x = centers[p * 3]!
      const y = centers[p * 3 + 1]!
      const ci = o % width
      const cj = (o - ci) / width
      const i1 = Math.min(ci + 1, width - 1)
      const j1 = Math.min(cj + 1, height - 1)
      for (let j = Math.max(cj - 1, 0); j <= j1; j++) {
        for (let i = Math.max(ci - 1, 0); i <= i1; i++) {
          const k = j * width + i
          if (thinHalf[k]! > 0) continue
          const d = away(i - x, j - y)
          if (d > reach || d >= thinDist[k]!) continue
          thinDist[k] = d
          reached.push(k, p, d)
        }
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
   * origin, i.e. the opposite bank), up to maxT, and which one it is; undefined when none
   */
  castOpposite(px: number, py: number, nx: number, ny: number, maxT: number, self: number): { t: number, segment: number } | undefined {
    const ex = px + nx * maxT
    const ey = py + ny * maxT
    const [a0, a1] = this.range(Math.min(px, ex), Math.max(px, ex), this.cols)
    const [b0, b1] = this.range(Math.min(py, ey), Math.max(py, ey), this.rows)
    const segs = this.segs
    let best = Infinity
    let segment = -1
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
          if (t > 1e-6 && t < best && t <= maxT && u >= 0 && u <= 1) {
            best = t
            segment = s
          }
        }
      }
    }
    return segment >= 0 ? { t: best, segment } : undefined
  }

  /** Inward (water side) unit normal of a segment */
  normal(s: number) {
    const dx = this.segs[s * 4 + 2]! - this.segs[s * 4]!
    const dy = this.segs[s * 4 + 3]! - this.segs[s * 4 + 1]!
    const len = Math.hypot(dx, dy)
    return { x: -dy / len, y: dx / len }
  }

  /** No bank within r of the point */
  isClear(x: number, y: number, r: number) {
    const [a0, a1] = this.range(x - r, x + r, this.cols)
    const [b0, b1] = this.range(y - r, y + r, this.rows)
    for (let b = b0; b <= b1; b++) {
      for (let a = a0; a <= a1; a++) {
        const c = b * this.cols + a
        for (let k = this.starts[c]!; k < this.starts[c + 1]!; k++) {
          const s = this.items[k]!
          const x0 = this.segs[s * 4]!
          const y0 = this.segs[s * 4 + 1]!
          const dx = this.segs[s * 4 + 2]! - x0
          const dy = this.segs[s * 4 + 3]! - y0
          const len2 = dx * dx + dy * dy
          const t = len2 > 0 ? Math.min(Math.max(((x - x0) * dx + (y - y0) * dy) / len2, 0), 1) : 0
          if (Math.hypot(x - x0 - dx * t, y - y0 - dy * t) < r) return false
        }
      }
    }
    return true
  }
}

/** Widest water line (m; ADR 0005 §26) */
export const MAX_LINE_WIDTH_M = 15

/**
 * Each sample within reach (px) of a segment (x0, y0, x1, y1 each, px) with its distance to it (px), the number of the segment and the
 * place on it (0..1); a sample may come more than once
 */
const forSamplesNear = (segments: Float32Array, size: RasterSize, reach: number, visit: (i: number, r: number, s: number, t: number) => void) => {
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
          if (r <= reach) visit(j * size.width + i, r, s, t)
        }
      }
    }
  }
}
