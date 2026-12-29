import { gridToWorld, kernelRadius, WORLD_TILE_SIZE } from '~/core/grid/sampleGrid'
import type { TilePlan } from '~/types/fetch'
import type { ResampleKernel, SampleGrid } from '~/types/grid'

/**
 * Plan the tiles that intersect the rotated rectangle of the sample grid (range + padding).
 * Corner tiles of the bounding box that do not touch the rectangle are skipped (ADR 0012 §3).
 */
export const planTiles = (grid: SampleGrid, zoom: number, tileSize: number, extraMargin = 0, kernel: ResampleKernel = 'mitchell'): TilePlan => {
  const { map, scale } = gridToWorld(grid, zoom)
  // Extra source pixels around the sample area for the kernel:
  // a sample at world coordinate p reads pixel centers within p ± kernel radius (pixel j is centered at j + 0.5)
  // extraMargin: source pixels consumed before resampling (Upsampling, ADR 0029)
  const margin = Math.ceil(kernelRadius(scale, kernel)) + 1 + extraMargin
  const lastX = grid.width - 1
  const lastY = grid.height - 1
  // Sample-area corners in world pixels
  const corners = [map(0, 0), map(lastX, 0), map(lastX, lastY), map(0, lastY)]

  const minX = Math.min(...corners.map(c => c.x)) - margin
  const maxX = Math.max(...corners.map(c => c.x)) + margin
  const minY = Math.min(...corners.map(c => c.y)) - margin
  const maxY = Math.max(...corners.map(c => c.y)) + margin

  const tileX0 = Math.floor(minX / tileSize)
  const tileX1 = Math.floor(maxX / tileSize)
  const tileY0 = Math.floor(minY / tileSize)
  const tileY1 = Math.floor(maxY / tileSize)

  // Tiles per axis: the world is 512 px × 2^zoom wide, so a 256 px source has twice as many (its zoom z + 1)
  const n = (2 ** zoom * WORLD_TILE_SIZE) / tileSize
  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2

  const tiles: TilePlan['tiles'] = []
  for (let ty = tileY0; ty <= tileY1; ty++) {
    if (ty < 0 || ty >= n) continue // outside the Web Mercator range; filled later
    for (let tx = tileX0; tx <= tileX1; tx++) {
      // The tile grown by the margin, not the quad: the kernel is a square along the axes at any rotation
      const box = { x0: tx * tileSize - margin, y0: ty * tileSize - margin, x1: (tx + 1) * tileSize + margin, y1: (ty + 1) * tileSize + margin }
      if (!quadIntersectsBox(corners, box)) continue
      tiles.push({ z: zoom, x: ((tx % n) + n) % n, y: ty, col: tx - tileX0, row: ty - tileY0 })
    }
  }

  const dist = (t: { col: number, row: number }) => {
    const cx = (tileX0 + t.col + 0.5) * tileSize - centerX
    const cy = (tileY0 + t.row + 0.5) * tileSize - centerY
    return cx * cx + cy * cy
  }
  tiles.sort((a, b) => dist(a) - dist(b))

  return { zoom, tileSize, tileX0, tileY0, tileX1, tileY1, tiles }
}

type Point = { x: number, y: number }

/** Separating axis test between a convex quad and an axis-aligned box */
const quadIntersectsBox = (quad: Point[], box: { x0: number, y0: number, x1: number, y1: number }) => {
  const boxPts = [
    { x: box.x0, y: box.y0 },
    { x: box.x1, y: box.y0 },
    { x: box.x1, y: box.y1 },
    { x: box.x0, y: box.y1 },
  ]
  const axes: Point[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }]
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i]!
    const b = quad[(i + 1) % quad.length]!
    axes.push({ x: -(b.y - a.y), y: b.x - a.x })
  }
  for (const axis of axes) {
    const project = (pts: Point[]) => {
      let min = Infinity
      let max = -Infinity
      for (const p of pts) {
        const v = p.x * axis.x + p.y * axis.y
        if (v < min) min = v
        if (v > max) max = v
      }
      return [min, max] as const
    }
    const [qMin, qMax] = project(quad)
    const [bMin, bMax] = project(boxPts)
    if (qMax < bMin || bMax < qMin) return false
  }
  return true
}
