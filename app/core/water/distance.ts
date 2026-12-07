/**
 * Distance fields from the water type mask and the polygon edges (ADR 0005 §16 / §18 / §19 / §21 / §22).
 *
 * Exact version (§18):
 * 1. Shoreline segments: polygon edges with water on one side and land on the other (shared edges,
 *    river mouths and tile cuts have water on both sides and drop out)
 * 2. Seeds: samples next to the other class. Each seed takes its nearest shoreline segment
 * 3. The nearest seed of every sample is found with a distance transform that also returns the seed,
 *    and the distance is measured to that seed's segment (perpendicular to the shoreline, round at corners)
 * 4. A refinement pass also tries the segments of the 8 neighbors
 * Samples without a usable segment fall back to the binary-mask distance (shoreline halfway between samples).
 */
import { PROFILE_LIMITS } from './profile'
import { WATER_FRESH, WATER_OCEAN, WATER_UNKNOWN } from './rasterize'

export interface WaterFields {
  /** Signed distance to the shoreline (m): land +, water − (union of ocean and fresh water) */
  sdf: Float32Array
  /**
   * Distance to ocean (m); 0 on ocean samples, NO_SHORE_M without ocean.
   * Exact on land (land side of ocean slopes); binary on fresh water (estuary distance, §19)
   */
  toOcean: Float32Array
  /** Distance to fresh water (m); same as toOcean with the classes swapped */
  toFresh: Float32Array
  /**
   * Estuary distance d_m (m, §19): distance within water to the boundary between ocean and fresh water samples,
   * up to ESTUARY_LIMIT_M; NO_SHORE_M elsewhere (land, unreachable water, or farther).
   * Measured through water only, so a lake behind a strip of land does not blend into the sea.
   */
  estuary: Float32Array
}

/** Range of the estuary distance (m): the estuary transition spans the ocean water-side band (ADR 0005 §24) */
export const ESTUARY_LIMIT_M = PROFILE_LIMITS.ocean.water

/** Distance used when there is no shoreline at all (finite so that GPU interpolation stays finite) */
export const NO_SHORE_M = 1e6

const WATER = WATER_OCEAN | WATER_FRESH
const isLand = (m: number) => (m & (WATER | WATER_UNKNOWN)) === 0

/**
 * Exact distances are computed only up to these distances (m, judged by the binary distance); farther samples keep
 * the binary value. Slope bands reach 500 m on the water side and 100 m on the land side (ADR 0005 §13 / §21).
 */
const EXACT_LIMIT_SDF_M = 600
const EXACT_LIMIT_LAND_M = 200

/** Shoreline segment types */
const SEG_OCEAN = 1
const SEG_FRESH = 2

export const buildWaterFields = (mask: Uint8Array, side: number, spacing: number, segments?: Float32Array): WaterFields => {
  // Binary distances: fallback, and the water side of toOcean / toFresh (estuary distance)
  const toOceanBin = toMeters(edt(mask, side, m => (m & WATER_OCEAN) !== 0), spacing)
  const toFreshBin = toMeters(edt(mask, side, m => (m & WATER_FRESH) !== 0), spacing)
  const toLandBin = toMeters(edt(mask, side, isLand), spacing)

  const sdf = new Float32Array(mask.length)
  for (let i = 0; i < sdf.length; i++) {
    sdf[i] = mask[i]! & WATER ? -toLandBin[i]! : Math.min(toOceanBin[i]!, toFreshBin[i]!)
  }
  const toOcean = toOceanBin
  const toFresh = toFreshBin
  const estuary = estuaryDistance(mask, side, spacing, ESTUARY_LIMIT_M)
  if (!segments || segments.length === 0) return { sdf, toOcean, toFresh, estuary }

  const segs = classifySegments(mask, side, segments)
  const index = new SegmentIndex(segs, side)

  // Union shoreline: signed exact distance
  const limitSdf = EXACT_LIMIT_SDF_M / spacing
  const limitLand = EXACT_LIMIT_LAND_M / spacing
  exactDistance(mask, side, segs, index, SEG_OCEAN | SEG_FRESH, m => (m & WATER) !== 0, i => Math.abs(sdf[i]!) / spacing <= limitSdf, (i, dPx) => {
    sdf[i] = (mask[i]! & WATER ? -dPx : dPx) * spacing
  })
  // Land side of each water type
  exactDistance(mask, side, segs, index, SEG_OCEAN, m => (m & WATER_OCEAN) !== 0, i => toOcean[i]! / spacing <= limitLand && isLand(mask[i]!), (i, dPx) => {
    if (isLand(mask[i]!)) toOcean[i] = dPx * spacing
  })
  exactDistance(mask, side, segs, index, SEG_FRESH, m => (m & WATER_FRESH) !== 0, i => toFresh[i]! / spacing <= limitLand && isLand(mask[i]!), (i, dPx) => {
    if (isLand(mask[i]!)) toFresh[i] = dPx * spacing
  })
  return { sdf, toOcean, toFresh, estuary }
}

/**
 * Distance within water to the ocean / fresh water boundary (§19 d_m).
 * Seeds: water samples with a 4-neighbor of the other water type, at half a sample (the boundary lies between them).
 * Dijkstra over 16 neighbors (steps 1, √2 and √5; at most about 2.7 % longer than Euclidean), so that the
 * fade contours are not octagonal.
 */
export const estuaryDistance = (mask: Uint8Array, side: number, spacing: number, limitM: number): Float32Array => {
  const n = side * side
  // Float64 like the heap keys: a Float32 copy would round and make the stale-entry check skip valid entries
  const dist = new Float64Array(n).fill(Infinity)
  const type = (m: number) => (m & WATER_OCEAN ? 1 : m & WATER_FRESH ? 2 : 0) // ocean wins (rasterize)
  const heap = new MinHeap()
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const i = y * side + x
      const t = type(mask[i]!)
      if (t === 0) continue
      const other = 3 - t
      if ((x > 0 && type(mask[i - 1]!) === other) || (x < side - 1 && type(mask[i + 1]!) === other)
        || (y > 0 && type(mask[i - side]!) === other) || (y < side - 1 && type(mask[i + side]!) === other)) {
        dist[i] = 0.5
        heap.push(0.5, i)
      }
    }
  }
  const limit = limitM / spacing
  while (heap.size > 0) {
    const d = heap.topKey()
    const i = heap.pop()
    if (d > dist[i]! || d > limit) continue
    const x = i % side
    const y = (i - x) / side
    for (let k = 0; k < STEPS.length; k += 3) {
      const dx = STEPS[k]!
      const dy = STEPS[k + 1]!
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || nx >= side || ny < 0 || ny >= side) continue
      const j = ny * side + nx
      if (type(mask[j]!) === 0) continue
      // Knight moves pass between two samples: both must be water
      if (Math.abs(dx) === 2 && (type(mask[y * side + x + dx / 2]!) === 0 || type(mask[ny * side + x + dx / 2]!) === 0)) continue
      if (Math.abs(dy) === 2 && (type(mask[(y + dy / 2) * side + x]!) === 0 || type(mask[(y + dy / 2) * side + nx]!) === 0)) continue
      const nd = d + STEPS[k + 2]!
      if (nd < dist[j]!) {
        dist[j] = nd
        heap.push(nd, j)
      }
    }
  }
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = dist[i]! <= limit ? dist[i]! * spacing : NO_SHORE_M
  return out
}

/** (dx, dy, length) of the 16-neighbor steps */
const STEPS = (() => {
  const out: number[] = []
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2]] as const) {
    out.push(dx, dy, Math.sqrt(dx * dx + dy * dy)) // sqrt, not hypot: same bits as the Rust port (water_fields.rs)
  }
  return out
})()

/** Binary min-heap of (key, index) with lazy deletion by the caller */
class MinHeap {
  private keys = new Float64Array(1024)
  private vals = new Int32Array(1024)
  public size = 0

  push(key: number, val: number) {
    if (this.size === this.keys.length) {
      const k = new Float64Array(this.size * 2)
      k.set(this.keys)
      this.keys = k
      const v = new Int32Array(this.size * 2)
      v.set(this.vals)
      this.vals = v
    }
    let c = this.size++
    while (c > 0) {
      const p = (c - 1) >> 1
      if (this.keys[p]! <= key) break
      this.keys[c] = this.keys[p]!
      this.vals[c] = this.vals[p]!
      c = p
    }
    this.keys[c] = key
    this.vals[c] = val
  }

  /** Key of the top entry; only while size > 0 */
  topKey() {
    return this.keys[0]!
  }

  /** Index of the top entry, removed; only while size > 0 */
  pop(): number {
    const top = this.vals[0]!
    const key = this.keys[--this.size]!
    const val = this.vals[this.size]!
    let c = 0
    while (true) {
      let k = 2 * c + 1
      if (k >= this.size) break
      if (k + 1 < this.size && this.keys[k + 1]! < this.keys[k]!) k++
      if (this.keys[k]! >= key) break
      this.keys[c] = this.keys[k]!
      this.vals[c] = this.vals[k]!
      c = k
    }
    this.keys[c] = key
    this.vals[c] = val
    return top
  }
}

interface Segments {
  /** x0, y0, x1, y1 per segment (grid coordinates) */
  xy: Float32Array
  /** SEG_OCEAN / SEG_FRESH, 0 = not a shoreline */
  type: Uint8Array
  count: number
}

/**
 * Keep the edges with water on one side and land on the other, judged by the samples
 * 0.75 px off the middle of the edge on both sides
 */
const classifySegments = (mask: Uint8Array, side: number, xy: Float32Array): Segments => {
  const count = xy.length / 4
  const type = new Uint8Array(count)
  const at = (x: number, y: number) => {
    const i = Math.round(x)
    const j = Math.round(y)
    if (i < 0 || j < 0 || i >= side || j >= side) return -1
    return mask[j * side + i]!
  }
  for (let s = 0; s < count; s++) {
    const x0 = xy[s * 4]!
    const y0 = xy[s * 4 + 1]!
    const x1 = xy[s * 4 + 2]!
    const y1 = xy[s * 4 + 3]!
    const len = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0))
    if (len === 0) continue
    const nx = -(y1 - y0) / len * 0.75
    const ny = (x1 - x0) / len * 0.75
    const mx = (x0 + x1) / 2
    const my = (y0 + y1) / 2
    const a = at(mx + nx, my + ny)
    const b = at(mx - nx, my - ny)
    if (a < 0 || b < 0 || (a | b) & WATER_UNKNOWN) continue
    const w = isLand(a) ? b : isLand(b) ? a : 0
    if (!w || (isLand(a) && isLand(b))) continue
    type[s] = w & WATER_OCEAN ? SEG_OCEAN : SEG_FRESH
  }
  return { xy, type, count }
}

/** Uniform grid of shoreline segments for nearest-segment queries */
class SegmentIndex {
  private static CELL = 4
  public readonly cols: number
  public readonly start: Int32Array
  public readonly items: Int32Array

  constructor(segs: Segments, side: number) {
    const cell = SegmentIndex.CELL
    const cols = Math.ceil(side / cell) + 1
    this.cols = cols
    const counts = new Int32Array(cols * cols + 1)
    const forEachCell = (s: number, fn: (c: number) => void) => {
      const { xy } = segs
      const cx0 = clampCell(Math.floor(Math.min(xy[s * 4]!, xy[s * 4 + 2]!) / cell), cols)
      const cx1 = clampCell(Math.floor(Math.max(xy[s * 4]!, xy[s * 4 + 2]!) / cell), cols)
      const cy0 = clampCell(Math.floor(Math.min(xy[s * 4 + 1]!, xy[s * 4 + 3]!) / cell), cols)
      const cy1 = clampCell(Math.floor(Math.max(xy[s * 4 + 1]!, xy[s * 4 + 3]!) / cell), cols)
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) fn(cy * cols + cx)
    }
    for (let s = 0; s < segs.count; s++) if (segs.type[s]) forEachCell(s, (c) => { counts[c + 1]!++ })
    for (let c = 0; c < cols * cols; c++) counts[c + 1]! += counts[c]!
    this.start = counts
    const fill = counts.slice(0, cols * cols)
    this.items = new Int32Array(counts[cols * cols]!)
    for (let s = 0; s < segs.count; s++) if (segs.type[s]) forEachCell(s, (c) => { this.items[fill[c]!++] = s })
  }

  /** Nearest segment of the given types within one cell around (x, y); -1 if none */
  public nearest(segs: Segments, types: number, x: number, y: number): number {
    const cell = SegmentIndex.CELL
    const cx = Math.floor(x / cell)
    const cy = Math.floor(y / cell)
    let best = -1
    let bestD = Infinity
    for (let j = cy - 1; j <= cy + 1; j++) {
      if (j < 0 || j >= this.cols) continue
      for (let i = cx - 1; i <= cx + 1; i++) {
        if (i < 0 || i >= this.cols) continue
        const c = j * this.cols + i
        for (let k = this.start[c]!; k < this.start[c + 1]!; k++) {
          const s = this.items[k]!
          if (!(segs.type[s]! & types)) continue
          const d = pointSegment2(segs.xy, s, x, y)
          if (d < bestD) {
            bestD = d
            best = s
          }
        }
      }
    }
    return best
  }
}

const clampCell = (c: number, cols: number) => (c < 0 ? 0 : c >= cols ? cols - 1 : c)

/** Squared distance from (x, y) to segment s */
const pointSegment2 = (xy: Float32Array, s: number, x: number, y: number) => {
  const x0 = xy[s * 4]!
  const y0 = xy[s * 4 + 1]!
  const dx = xy[s * 4 + 2]! - x0
  const dy = xy[s * 4 + 3]! - y0
  const l2 = dx * dx + dy * dy
  let t = l2 > 0 ? ((x - x0) * dx + (y - y0) * dy) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const ex = x0 + t * dx - x
  const ey = y0 + t * dy - y
  return ex * ex + ey * ey
}

/**
 * Exact distance (px) to the shoreline between class A (isA) and land, through the segments of `types`.
 * Calls `write(i, dPx)` for every sample that found a segment; other samples keep their binary value.
 */
const exactDistance = (
  mask: Uint8Array,
  side: number,
  segs: Segments,
  index: SegmentIndex,
  types: number,
  isA: (m: number) => boolean,
  within: (i: number) => boolean,
  write: (i: number, dPx: number) => void,
) => {
  const n = side
  // Samples to compute (binary distance within the limit); decided before any write changes the values
  const active = new Uint8Array(n * n)
  for (let i = 0; i < n * n; i++) active[i] = within(i) ? 1 : 0
  // Seeds: A samples next to land and land samples next to A (4-neighborhood), with their nearest segment.
  // cls: 1 = A, 2 = land, 0 = neither
  const cls = new Uint8Array(n * n)
  for (let i = 0; i < n * n; i++) cls[i] = isA(mask[i]!) ? 1 : isLand(mask[i]!) ? 2 : 0
  const segOf = new Int32Array(n * n).fill(-1)
  const seed = new Uint8Array(n * n)
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x
      const c = cls[i]
      if (!c) continue
      const o = 3 - c
      if ((x > 0 && cls[i - 1] === o) || (x < n - 1 && cls[i + 1] === o) || (y > 0 && cls[i - n] === o) || (y < n - 1 && cls[i + n] === o)) {
        const s = index.nearest(segs, types, x, y)
        if (s >= 0) {
          seed[i] = 1
          segOf[i] = s
        }
      }
    }
  }

  const nearestSeed = edtNearest(seed, n)
  const assigned = new Int32Array(n * n).fill(-1)
  for (let i = 0; i < n * n; i++) {
    const k = nearestSeed[i]!
    if (k >= 0) assigned[i] = segOf[k]!
  }
  // Refinement (ADR 0005 §18): the nearest seed does not always carry the nearest segment (e.g. inside a curved
  // shore). Each sample tries the segments of its 8 neighbors, then walks along the polyline (segments are stored in
  // ring order, so s - 1 and s + 1 are the adjacent edges) while that gets closer. Forward and backward sweeps,
  // updating in place, so better segments spread in both directions.
  const refine = (x: number, y: number) => {
    const i = y * n + x
    let best = assigned[i]!
    if (best < 0 || !active[i]) return
    let bestD = pointSegment2(segs.xy, best, x, y)
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy
      if (yy < 0 || yy >= n) continue
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx
        if ((dx === 0 && dy === 0) || xx < 0 || xx >= n) continue
        const s = assigned[yy * n + xx]!
        if (s < 0 || s === best) continue
        const d = pointSegment2(segs.xy, s, x, y)
        if (d < bestD) {
          bestD = d
          best = s
        }
      }
    }
    for (const step of [-1, 1]) {
      for (let k = 0; k < 256; k++) {
        const s = best + step
        if (s < 0 || s >= segs.count || !(segs.type[s]! & types)) break
        const d = pointSegment2(segs.xy, s, x, y)
        if (d >= bestD) break
        bestD = d
        best = s
      }
    }
    assigned[i] = best
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) refine(x, y)
  for (let y = n - 1; y >= 0; y--) for (let x = n - 1; x >= 0; x--) refine(x, y)
  for (let i = 0; i < n * n; i++) {
    const s = assigned[i]!
    if (s >= 0 && active[i]) write(i, Math.sqrt(pointSegment2(segs.xy, s, i % n, Math.floor(i / n))))
  }
}

/**
 * Half a sample: a sample next to the other class is 0.5 px from the shoreline,
 * so that linear interpolation crosses 0 halfway between the two samples (binary version).
 */
const toMeters = (edtPx: Float32Array, spacing: number) => {
  const out = new Float32Array(edtPx.length)
  for (let i = 0; i < out.length; i++) {
    const d = edtPx[i]!
    out[i] = d === Infinity ? NO_SHORE_M : d > 0 ? (d - 0.5) * spacing : 0
  }
  return out
}

const INF = 1e20

/**
 * Euclidean distance (px) from every sample to the nearest seed sample. Infinity when there is no seed.
 * Separable squared distance transform (Felzenszwalb & Huttenlocher): columns, then rows.
 */
export const edt = (mask: Uint8Array, side: number, isSeed: (m: number) => boolean): Float32Array => {
  const seeds = new Uint8Array(side * side)
  for (let i = 0; i < seeds.length; i++) seeds[i] = isSeed(mask[i]!) ? 1 : 0
  const { dist2 } = transform(seeds, side)
  const out = new Float32Array(side * side)
  for (let i = 0; i < out.length; i++) out[i] = dist2[i]! >= INF ? Infinity : Math.sqrt(dist2[i]!)
  return out
}

/** Index of the nearest seed of every sample (-1 when there is no seed) */
export const edtNearest = (seeds: Uint8Array, side: number): Int32Array => transform(seeds, side).nearest

const transform = (seeds: Uint8Array, n: number) => {
  const colDist = new Float64Array(n * n)
  const colRow = new Int32Array(n * n)
  const f = new Float64Array(n)
  const d = new Float64Array(n)
  const arg = new Int32Array(n)
  const v = new Int32Array(n)
  const z = new Float64Array(n + 1)

  // Columns: nearest seed row in the same column
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) f[y] = seeds[y * n + x] ? 0 : INF
    edt1d(f, d, arg, v, z, n)
    for (let y = 0; y < n; y++) {
      colDist[y * n + x] = d[y]!
      colRow[y * n + x] = arg[y]!
    }
  }
  // Rows: nearest column, combined with that column's nearest seed row
  const dist2 = new Float64Array(n * n)
  const nearest = new Int32Array(n * n)
  for (let y = 0; y < n; y++) {
    const row = y * n
    for (let x = 0; x < n; x++) f[x] = colDist[row + x]!
    edt1d(f, d, arg, v, z, n)
    for (let x = 0; x < n; x++) {
      dist2[row + x] = d[x]!
      const c = arg[x]!
      nearest[row + x] = d[x]! >= INF || c < 0 ? -1 : colRow[row + c]! * n + c
    }
  }
  return { dist2, nearest }
}

/** 1D squared distance transform of sampled function f (lower envelope of parabolas), with the argmin */
const edt1d = (f: Float64Array, d: Float64Array, arg: Int32Array, v: Int32Array, z: Float64Array, n: number) => {
  // Skip samples without a seed so that INF parabolas do not produce NaN
  let start = 0
  while (start < n && f[start]! >= INF) start++
  if (start === n) {
    d.fill(INF, 0, n)
    arg.fill(-1, 0, n)
    return
  }
  let k = 0
  v[0] = start
  z[0] = -Infinity
  z[1] = Infinity
  for (let q = start + 1; q < n; q++) {
    if (f[q]! >= INF) continue
    let s = ((f[q]! + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!)
    while (s <= z[k]!) {
      k--
      s = ((f[q]! + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!)
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++
    const dq = q - v[k]!
    d[q] = dq * dq + f[v[k]!]!
    arg[q] = v[k]!
  }
}
