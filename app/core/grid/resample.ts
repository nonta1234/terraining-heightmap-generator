import { gridToWorld, type SampleGrid } from './sampleGrid'

type CubicKernel = (x: number) => number

/** Cubic of the Mitchell-Netravali family with parameters B and C (support |x| < 2) */
const bcCubic = (B: number, C: number): CubicKernel => {
  const P0 = 2 - 1.5 * B - C
  const P1 = -3 + 2 * B + C
  const P3 = 1 - B / 3
  const Q0 = -B / 6 - C
  const Q1 = B + 5 * C
  const Q2 = -2 * B - 8 * C
  const Q3 = (4 / 3) * B + 4 * C
  return (x: number) => {
    const ax = x < 0 ? -x : x
    if (ax < 1) return ((P0 * ax + P1) * ax) * ax + P3
    if (ax < 2) return ((Q0 * ax + Q1) * ax + Q2) * ax + Q3
    return 0
  }
}

/** Cubic B-spline (B = 1, C = 0): C2-continuous, no ringing. Bathymetry upsampling (ADR 0006 §2) */
export const B_SPLINE = bcCubic(1, 0)

export interface Mosaic {
  data: Float32Array
  width: number
  height: number
  /** World pixel (zoom z) of mosaic pixel (0, 0)'s top-left corner */
  originX: number
  originY: number
  zoom: number
  /**
   * Sub-pixel position of the values (pixels of this zoom, both axes): pixel j stands for world j + 0.5 + shift
   * (the source's levelShift; doubled by each GBS step). Absent: 0
   */
  shift?: number
}

/**
 * Affine coefficients of gridToWorld in mosaic pixel coordinates centered on pixel centers:
 * (sx, sy) = (x0 + i * dxi + j * dxj, y0 + i * dyi + j * dyj). Avoids an object per sample.
 */
export const mosaicAffine = (mosaic: Mosaic, grid: SampleGrid) => {
  const { map } = gridToWorld(grid, mosaic.zoom)
  const o = map(0, 0)
  const a = map(1, 0)
  const b = map(0, 1)
  const shift = mosaic.shift ?? 0
  return {
    x0: o.x - mosaic.originX - 0.5 - shift,
    y0: o.y - mosaic.originY - 0.5 - shift,
    dxi: a.x - o.x,
    dyi: a.y - o.y,
    dxj: b.x - o.x,
    dyj: b.y - o.y,
  }
}

const clamp = (v: number, max: number) => (v < 0 ? 0 : v > max ? max : v)

/**
 * Fill NaN pixels from their surroundings with a push-pull pyramid
 * (averages of valid pixels pushed up, then pulled back down into the holes, bilinear from the coarser level so that
 * large holes are filled smoothly instead of in blocks).
 * Returns the number of filled pixels. Throws if there is no valid pixel at all.
 */
export const fillMissing = (data: Float32Array, width: number, height: number): number => {
  let missing = 0
  for (let i = 0; i < data.length; i++) {
    if (Number.isNaN(data[i])) missing++
  }
  if (missing === 0) return 0
  if (missing === data.length) throw new Error('No elevation data was received for this range.')

  // Push: build coarser levels of (sum, count)
  const levels: { v: Float32Array, w: number, h: number }[] = [{ v: data, w: width, h: height }]
  while (true) {
    const prev = levels[levels.length - 1]!
    if (prev.w === 1 && prev.h === 1) break
    const w = Math.ceil(prev.w / 2)
    const h = Math.ceil(prev.h / 2)
    const v = new Float32Array(w * h)
    let holes = 0
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0
        let count = 0
        for (let dy = 0; dy < 2; dy++) {
          const py = y * 2 + dy
          if (py >= prev.h) continue
          for (let dx = 0; dx < 2; dx++) {
            const px = x * 2 + dx
            if (px >= prev.w) continue
            const val = prev.v[py * prev.w + px]!
            if (!Number.isNaN(val)) {
              sum += val
              count++
            }
          }
        }
        if (count > 0) {
          v[y * w + x] = sum / count
        } else {
          v[y * w + x] = Number.NaN
          holes++
        }
      }
    }
    levels.push({ v, w, h })
    if (holes === 0) break
  }

  // Pull: fill holes of each level from the next coarser level (already complete), bilinear between the coarse pixel
  // centers: fine pixel x is at coarse coordinate (x + 0.5) / 2 − 0.5, edges clamped
  for (let l = levels.length - 2; l >= 0; l--) {
    const fine = levels[l]!
    const coarse = levels[l + 1]!
    const cw = coarse.w
    for (let y = 0; y < fine.h; y++) {
      const cy = (y + 0.5) / 2 - 0.5
      const y0 = Math.floor(cy)
      const fy = cy - y0
      const ra = clamp(y0, coarse.h - 1) * cw
      const rb = clamp(y0 + 1, coarse.h - 1) * cw
      for (let x = 0; x < fine.w; x++) {
        const idx = y * fine.w + x
        if (!Number.isNaN(fine.v[idx])) continue
        const cx = (x + 0.5) / 2 - 0.5
        const x0 = Math.floor(cx)
        const fx = cx - x0
        const xa = clamp(x0, cw - 1)
        const xb = clamp(x0 + 1, cw - 1)
        const top = coarse.v[ra + xa]! * (1 - fx) + coarse.v[ra + xb]! * fx
        const bottom = coarse.v[rb + xa]! * (1 - fx) + coarse.v[rb + xb]! * fx
        fine.v[idx] = top * (1 - fy) + bottom * fy
      }
    }
  }
  return missing
}

/**
 * Write the quadrant of a parent tile (zoom z - 1) into a child tile area of the mosaic,
 * upsampled x2 with bilinear interpolation. Used when the child tile has no data (ADR 0012 §6).
 * On the two sides that lie on the parent tile's edge the parent has no pixel beyond, so the outermost row / column
 * takes the edge value; blendParentEdges corrects it once the neighbours are in the mosaic.
 */
export const writeFromParent = (
  mosaic: Mosaic,
  parent: Float32Array,
  tileSize: number,
  childX: number,
  childY: number,
  col: number,
  row: number,
) => {
  const half = tileSize / 2
  const offX = (childX & 1) * half
  const offY = (childY & 1) * half
  const last = tileSize - 1
  for (let y = 0; y < tileSize; y++) {
    // Child pixel center y + 0.5 maps to parent coordinate offY + (y + 0.5) / 2, centered at -0.5
    const py = offY + (y + 0.5) / 2 - 0.5
    const y0 = Math.floor(py)
    const fy = py - y0
    const ya = clamp(y0, last) * tileSize
    const yb = clamp(y0 + 1, last) * tileSize
    const dst = (row * tileSize + y) * mosaic.width + col * tileSize
    for (let x = 0; x < tileSize; x++) {
      const px = offX + (x + 0.5) / 2 - 0.5
      const x0 = Math.floor(px)
      const fx = px - x0
      const xa = clamp(x0, last)
      const xb = clamp(x0 + 1, last)
      const top = parent[ya + xa]! * (1 - fx) + parent[ya + xb]! * fx
      const bottom = parent[yb + xa]! * (1 - fx) + parent[yb + xb]! * fx
      mosaic.data[dst + x] = top * (1 - fy) + bottom * fy
    }
  }
}

/** A tile of the mosaic written from its parent (writeFromParent): tile x, y and its column / row in the mosaic */
export interface ParentFilledTile {
  x: number
  y: number
  col: number
  row: number
}

/**
 * After every tile is written: the outermost row / column of a parent-filled tile on the parent tile's edge
 * (writeFromParent extended the edge value there) is interpolated towards the mosaic pixel just outside, when that one
 * has data. In child pixels, the neighbour's center is 1 before the edge pixel's and the parent pixel's center 0.5
 * after it, so the edge pixel P becomes P + (N − P) / 3. Reads a copy, so the order of the tiles does not matter;
 * a corner pixel takes both corrections
 */
export const blendParentEdges = (mosaic: Mosaic, tiles: readonly ParentFilledTile[], tileSize: number) => {
  if (tiles.length === 0) return
  const { width, height } = mosaic
  const src = mosaic.data.slice()
  const out = mosaic.data
  const last = tileSize - 1
  for (const t of tiles) {
    const x0 = t.col * tileSize
    const y0 = t.row * tileSize
    // Sides on the parent's edge: left for an even x, right for an odd x; top for an even y, bottom for an odd y
    const ex = (t.x & 1) === 0 ? x0 : x0 + last
    const nx = (t.x & 1) === 0 ? ex - 1 : ex + 1
    const ey = (t.y & 1) === 0 ? y0 : y0 + last
    const ny = (t.y & 1) === 0 ? ey - 1 : ey + 1
    if (nx >= 0 && nx < width) {
      for (let y = y0; y <= y0 + last; y++) {
        const p = src[y * width + ex]!
        const n = src[y * width + nx]!
        if (!Number.isNaN(n) && !Number.isNaN(p)) out[y * width + ex]! += (n - p) / 3
      }
    }
    if (ny >= 0 && ny < height) {
      for (let x = x0; x <= x0 + last; x++) {
        const p = src[ey * width + x]!
        const n = src[ny * width + x]!
        if (!Number.isNaN(n) && !Number.isNaN(p)) out[ey * width + x]! += (n - p) / 3
      }
    }
  }
}

/** Copy a decoded tile into the mosaic */
export const writeTile = (mosaic: Mosaic, tile: Float32Array, tileSize: number, col: number, row: number) => {
  for (let y = 0; y < tileSize; y++) {
    mosaic.data.set(tile.subarray(y * tileSize, (y + 1) * tileSize), (row * tileSize + y) * mosaic.width + col * tileSize)
  }
}
