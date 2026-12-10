/**
 * Rasterize water polygons of vector tiles onto the sample grid (ADR 0005 §18 / §20).
 * A sample is water when its position (the grid point itself) is inside a polygon (even-odd rule).
 * No anti-aliasing, so the result does not depend on the browser.
 *
 * Half-open rules keep adjacent tiles from overlapping or leaving gaps:
 * an edge from y0 to y1 crosses row j when min(y0, y1) <= j < max(y0, y1),
 * and a span [xa, xb) covers columns ceil(xa) .. ceil(xb) - 1.
 */
import type { SampleGrid } from '~/core/grid/sampleGrid'
import { WORLD_TILE_SIZE } from '~/core/grid/sampleGrid'

/** Bit flags of the water type mask (ADR 0005 §20) */
export const WATER_OCEAN = 1
export const WATER_FRESH = 2
/** Water data is missing (tile failed); neither water nor land for the distance field */
export const WATER_UNKNOWN = 4

type Pt = { x: number, y: number }

export interface WaterFeature {
  properties: Record<string, unknown>
  /** Rings in tile coordinates (0 .. extent) */
  rings: Pt[][]
}

/**
 * Water class -> mask bit (OpenMapTiles `water` layer).
 * Returns 0 for features that are not dug (swimming pools, tunnels, intermittent water; ADR 0005 §16).
 */
/** Waterway classes that can be drawn as water lines (OpenMapTiles `waterway` layer) */
export const WATERWAY_CLASSES = ['river', 'canal', 'stream', 'drain', 'ditch'] as const
export type WaterwayClass = typeof WATERWAY_CLASSES[number]

/** Whether a waterway line is drawn: one of the chosen classes, not in a tunnel, not intermittent (like the polygons) */
export const acceptWaterway = (properties: Record<string, unknown>, classes: readonly string[]) =>
  classes.includes(String(properties.class)) && properties.brunnel !== 'tunnel' && !isIntermittent(properties)

/** intermittent may come as a number or a string ('0' must not count) */
const isIntermittent = (properties: Record<string, unknown>) => properties.intermittent === 1 || properties.intermittent === '1'

export const classifyWater = (properties: Record<string, unknown>): number => {
  if (properties.brunnel === 'tunnel') return 0
  if (isIntermittent(properties)) return 0
  switch (properties.class) {
    case 'swimming_pool':
      return 0
    case 'ocean':
    case 'dock':
      return WATER_OCEAN
    default:
      return WATER_FRESH
  }
}

export class WaterRasterizer {
  public readonly mask: Uint8Array
  /** Polygon edges in grid coordinates, clipped to each tile's own area: x0, y0, x1, y1, ... (ADR 0005 §18) */
  private segments: number[] = []
  /** Fresh water polygon edges oriented with the water on the left (thin water detection, ADR 0005 §25) */
  private freshShore: number[] = []
  /** Waterway line segments (water lines, ADR 0005 §26), clipped to each tile's own area */
  private lines: number[] = []
  private side: number
  private zoomScale: number
  /** World pixels at the rasterizer's zoom -> grid indices */
  public readonly toGrid: (x: number, y: number) => Pt

  constructor(private grid: SampleGrid, private zoom: number) {
    this.side = grid.side
    this.mask = new Uint8Array(grid.side * grid.side)
    this.zoomScale = 2 ** zoom
    // Inverse of gridToWorld (world pixels at zoom z -> grid indices)
    const scale = grid.spacing * grid.worldPxPerMeter * this.zoomScale
    const theta = -grid.angle * Math.PI / 180
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    const half = (grid.n - 1) / 2 + grid.padding
    const cx = grid.centerX * this.zoomScale
    const cy = grid.centerY * this.zoomScale
    this.toGrid = (x, y) => {
      const dx = x - cx
      const dy = y - cy
      return { x: half + (cos * dx - sin * dy) / scale, y: half + (sin * dx + cos * dy) / scale }
    }
  }

  /** Rasterize the water features of one tile, clipped to the tile's own area (tile buffers are ignored) */
  public addTile(tileX: number, tileY: number, extent: number, features: WaterFeature[]) {
    const tileQuad = this.tileQuad(tileX, tileY)
    const clip = rowSpans([tileQuad], this.side)
    if (clip.rowMin > clip.rowMax) return
    const k = WORLD_TILE_SIZE / extent
    const ox = tileX * WORLD_TILE_SIZE
    const oy = tileY * WORLD_TILE_SIZE

    for (const f of features) {
      const bit = classifyWater(f.properties)
      if (!bit) continue
      const rings = f.rings.map(r => r.map(p => this.toGrid(ox + p.x * k, oy + p.y * k)))
      this.collectSegments(f.rings, extent, ox, oy, k)
      if (bit === WATER_FRESH) this.collectFreshShore(f.rings, extent, ox, oy, k)
      const spans = rowSpans(rings, this.side, clip.rowMin, clip.rowMax)
      for (let j = spans.rowMin; j <= spans.rowMax; j++) {
        const xs = spans.rows[j - spans.rowMin]
        const c = clip.rows[j - clip.rowMin]
        if (!xs || !c || c.length < 2) continue
        const ca = c[0]!
        const cb = c[1]!
        const row = j * this.side
        for (let s = 0; s + 1 < xs.length; s += 2) {
          const a = Math.max(xs[s]!, ca, 0)
          const b = Math.min(xs[s + 1]!, cb, this.side)
          for (let i = a; i < b; i++) this.mask[row + i]! |= bit
        }
      }
    }
  }

  /** Mark the area of a tile whose data could not be fetched */
  public markUnknown(tileX: number, tileY: number) {
    const spans = rowSpans([this.tileQuad(tileX, tileY)], this.side)
    for (let j = spans.rowMin; j <= spans.rowMax; j++) {
      const c = spans.rows[j - spans.rowMin]
      if (!c || c.length < 2) continue
      const row = j * this.side
      for (let i = Math.max(c[0]!, 0); i < Math.min(c[1]!, this.side); i++) this.mask[row + i]! |= WATER_UNKNOWN
    }
  }

  /** Ocean wins where ocean and fresh water overlap (ADR 0005 §20) */
  /** Collect waterway lines of one tile (tile coordinates), clipped to the tile's own square */
  public addWaterways(tileX: number, tileY: number, extent: number, lines: Pt[][]) {
    const k = WORLD_TILE_SIZE / extent
    const ox = tileX * WORLD_TILE_SIZE
    const oy = tileY * WORLD_TILE_SIZE
    for (const line of lines) {
      for (let e = 0; e + 1 < line.length; e++) {
        const p = line[e]!
        const q = line[e + 1]!
        if (p.x === q.x && p.y === q.y) continue
        const c = clipSegment(p.x, p.y, q.x, q.y, extent)
        if (!c) continue
        const a = this.toGrid(ox + c[0] * k, oy + c[1] * k)
        const b = this.toGrid(ox + c[2] * k, oy + c[3] * k)
        this.lines.push(a.x, a.y, b.x, b.y)
      }
    }
  }

  public finish(): { mask: Uint8Array, segments: Float32Array, freshShore: Float32Array, lines: Float32Array } {
    const m = this.mask
    for (let i = 0; i < m.length; i++) {
      if (m[i]! & WATER_OCEAN) m[i]! &= ~WATER_FRESH
    }
    return { mask: m, segments: new Float32Array(this.segments), freshShore: new Float32Array(this.freshShore), lines: new Float32Array(this.lines) }
  }

  /**
   * Edges of a fresh water feature, clipped like collectSegments, oriented so that the water is on the left
   * (left normal (−dy, dx)). MVT rings: exteriors share one winding and holes have the other, so with the first
   * ring's signed area A, the water is on the left of every edge when A > 0. The grid transform has no reflection.
   */
  private collectFreshShore(rings: Pt[][], extent: number, ox: number, oy: number, k: number) {
    if (rings.length === 0) return
    let area = 0
    const r0 = rings[0]!
    for (let e = 0; e < r0.length; e++) {
      const p = r0[e]!
      const q = r0[(e + 1) % r0.length]!
      area += p.x * q.y - q.x * p.y
    }
    if (area === 0) return
    const flip = area < 0
    for (const r of rings) {
      const n = r.length
      for (let e = 0; e < n; e++) {
        const p = r[e]!
        const q = r[(e + 1) % n]!
        if (p.x === q.x && p.y === q.y) continue
        const c = clipSegment(p.x, p.y, q.x, q.y, extent)
        if (!c) continue
        const a = this.toGrid(ox + c[0] * k, oy + c[1] * k)
        const b = this.toGrid(ox + c[2] * k, oy + c[3] * k)
        if (flip) this.freshShore.push(b.x, b.y, a.x, a.y)
        else this.freshShore.push(a.x, a.y, b.x, b.y)
      }
    }
  }

  /**
   * Keep the polygon edges for exact shoreline distances. Each edge is clipped to the tile's own square
   * [0, extent]^2 so that the cut lines of the tile buffer drop out and neighbor tiles do not duplicate edges.
   * Which edges are shorelines (water on one side, land on the other) is decided later from the mask.
   */
  private collectSegments(rings: Pt[][], extent: number, ox: number, oy: number, k: number) {
    for (const r of rings) {
      const n = r.length
      for (let e = 0; e < n; e++) {
        const p = r[e]!
        const q = r[(e + 1) % n]!
        if (p.x === q.x && p.y === q.y) continue
        const c = clipSegment(p.x, p.y, q.x, q.y, extent)
        if (!c) continue
        const a = this.toGrid(ox + c[0] * k, oy + c[1] * k)
        const b = this.toGrid(ox + c[2] * k, oy + c[3] * k)
        this.segments.push(a.x, a.y, b.x, b.y)
      }
    }
  }

  private tileQuad(tileX: number, tileY: number): Pt[] {
    const x0 = tileX * WORLD_TILE_SIZE
    const y0 = tileY * WORLD_TILE_SIZE
    const x1 = x0 + WORLD_TILE_SIZE
    const y1 = y0 + WORLD_TILE_SIZE
    return [this.toGrid(x0, y0), this.toGrid(x1, y0), this.toGrid(x1, y1), this.toGrid(x0, y1)]
  }
}

/** Liang-Barsky clip of a segment to [0, size]^2; null when outside or degenerate */
const clipSegment = (x0: number, y0: number, x1: number, y1: number, size: number): [number, number, number, number] | null => {
  const dx = x1 - x0
  const dy = y1 - y0
  let t0 = 0
  let t1 = 1
  const p = [-dx, dx, -dy, dy]
  const q = [x0, size - x0, y0, size - y0]
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i]! < 0) return null
    } else {
      const t = q[i]! / p[i]!
      if (p[i]! < 0) {
        if (t > t1) return null
        if (t > t0) t0 = t
      } else {
        if (t < t0) return null
        if (t < t1) t1 = t
      }
    }
  }
  if (t1 - t0 <= 0) return null
  return [x0 + dx * t0, y0 + dy * t0, x0 + dx * t1, y0 + dy * t1]
}

/**
 * Even-odd spans of a set of rings per grid row: for each row, sorted column bounds [a0, b0, a1, b1, ...]
 * where columns a .. b - 1 are inside.
 */
const rowSpans = (rings: Pt[][], side: number, limitMin = 0, limitMax = side - 1) => {
  let minY = Infinity
  let maxY = -Infinity
  for (const r of rings) {
    for (const p of r) {
      if (p.y < minY) minY = p.y
      if (p.y > maxY) maxY = p.y
    }
  }
  const rowMin = Math.max(Math.ceil(minY), limitMin)
  const rowMax = Math.min(Math.ceil(maxY) - 1, limitMax)
  const rows: number[][] = []
  if (rowMin > rowMax) return { rowMin, rowMax, rows }
  const crossings: number[][] = Array.from({ length: rowMax - rowMin + 1 }, () => [])

  for (const r of rings) {
    const n = r.length
    for (let e = 0; e < n; e++) {
      const p = r[e]!
      const q = r[(e + 1) % n]!
      if (p.y === q.y) continue
      const lo = p.y < q.y ? p : q
      const hi = p.y < q.y ? q : p
      const j0 = Math.max(Math.ceil(lo.y), rowMin)
      const j1 = Math.min(Math.ceil(hi.y) - 1, rowMax)
      const slope = (hi.x - lo.x) / (hi.y - lo.y)
      for (let j = j0; j <= j1; j++) crossings[j - rowMin]!.push(lo.x + (j - lo.y) * slope)
    }
  }
  for (let k = 0; k < crossings.length; k++) {
    const xs = crossings[k]!.sort((a, b) => a - b)
    const cols: number[] = []
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const a = Math.ceil(xs[s]!)
      const b = Math.ceil(xs[s + 1]!)
      if (b > a) cols.push(a, b)
    }
    rows.push(cols)
  }
  return { rowMin, rowMax, rows }
}
