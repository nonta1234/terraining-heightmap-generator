/**
 * Water polygons as triangles in grid coordinates, for drawing the water surface as a semi-transparent mesh
 * (user decision 2026-12-04: on / off, the bottom slope shows through; thin rivers stay continuous because
 * the polygons are drawn as they are instead of being sampled on the grid).
 * Each tile's polygons are clipped to the tile's own square so that tile buffers do not overlap.
 */
import earcut from 'earcut'
import { WORLD_TILE_SIZE } from '~/core/grid/sampleGrid'

type Pt = { x: number, y: number }

export interface WaterMesh {
  /** x, y per vertex (grid coordinates) */
  positions: Float32Array
  /** Mask bit per vertex (1 = ocean, 2 = fresh water) */
  types: Uint8Array
  indices: Uint32Array
}

export class WaterMeshBuilder {
  private positions: number[] = []
  private types: number[] = []
  private indices: number[] = []

  constructor(private toGrid: (x: number, y: number) => Pt) {}

  /**
   * polygon: [outer ring, ...holes] in tile coordinates (0 .. extent).
   * The whole polygon (with the tile buffer) is triangulated first and the triangles are clipped to the tile's
   * square afterwards; clipping rings first would make holes touch the outer ring along the tile edge.
   */
  public addPolygon(tileX: number, tileY: number, extent: number, polygon: Pt[][], bit: number) {
    const k = WORLD_TILE_SIZE / extent
    const ox = tileX * WORLD_TILE_SIZE
    const oy = tileY * WORLD_TILE_SIZE
    const flat: number[] = []
    const holes: number[] = []
    for (let r = 0; r < polygon.length; r++) {
      const ring = polygon[r]!
      if (ring.length < 3) continue
      if (r > 0) holes.push(flat.length / 2)
      for (const p of ring) flat.push(p.x, p.y)
    }
    const tri = earcut(flat, holes.length > 0 ? holes : undefined, 2)
    const at = (i: number): Pt => ({ x: flat[i * 2]!, y: flat[i * 2 + 1]! })
    for (let t = 0; t < tri.length; t += 3) {
      const a = at(tri[t]!)
      const b = at(tri[t + 1]!)
      const c = at(tri[t + 2]!)
      const inside = (p: Pt) => p.x >= 0 && p.x <= extent && p.y >= 0 && p.y <= extent
      const poly = inside(a) && inside(b) && inside(c) ? [a, b, c] : clipRing([a, b, c], extent)
      if (poly.length < 3) continue
      const base = this.positions.length / 2
      for (const p of poly) {
        const g = this.toGrid(ox + p.x * k, oy + p.y * k)
        this.positions.push(g.x, g.y)
        this.types.push(bit)
      }
      // Clipped triangle is convex: fan
      for (let i = 1; i + 1 < poly.length; i++) this.indices.push(base, base + i, base + i + 1)
    }
  }

  public finish(): WaterMesh {
    return {
      positions: new Float32Array(this.positions),
      types: new Uint8Array(this.types),
      indices: new Uint32Array(this.indices),
    }
  }
}

/** Sutherland-Hodgman clip of a ring to the square [0, size]^2 */
const clipRing = (ring: Pt[], size: number): Pt[] => {
  let out = ring
  const planes: [(p: Pt) => boolean, (a: Pt, b: Pt) => Pt][] = [
    [p => p.x >= 0, (a, b) => lerpAt(a, b, (0 - a.x) / (b.x - a.x))],
    [p => p.x <= size, (a, b) => lerpAt(a, b, (size - a.x) / (b.x - a.x))],
    [p => p.y >= 0, (a, b) => lerpAt(a, b, (0 - a.y) / (b.y - a.y))],
    [p => p.y <= size, (a, b) => lerpAt(a, b, (size - a.y) / (b.y - a.y))],
  ]
  for (const [inside, cut] of planes) {
    if (out.length === 0) break
    const next: Pt[] = []
    for (let i = 0; i < out.length; i++) {
      const a = out[i]!
      const b = out[(i + 1) % out.length]!
      const ia = inside(a)
      const ib = inside(b)
      if (ia) next.push(a)
      if (ia !== ib) next.push(cut(a, b))
    }
    out = next
  }
  return out
}

const lerpAt = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
