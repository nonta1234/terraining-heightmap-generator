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
 * Write the part of an ancestor tile (zoom z - depth) that covers a child tile into the child's area of the mosaic,
 * upsampled ×2^depth with bilinear interpolation. Used when the child tile has no data (ADR 0012 §6): the source's
 * pyramid can be sparse (Mapterhorn: no tile where a coarser one already holds the data), so the nearest ancestor
 * that has data is used. On the sides that lie on the ancestor tile's edge the ancestor has no pixel beyond, so the
 * pixels within half an ancestor pixel of the edge take the edge value; blendParentEdges corrects them once the
 * neighbours are in the mosaic.
 */
export const writeFromAncestor = (
  mosaic: Mosaic,
  ancestor: Float32Array,
  tileSize: number,
  childX: number,
  childY: number,
  depth: number,
  col: number,
  row: number,
) => {
  const scale = 2 ** depth
  const part = tileSize / scale
  const offX = (childX % scale) * part
  const offY = (childY % scale) * part
  const last = tileSize - 1
  for (let y = 0; y < tileSize; y++) {
    // Child pixel center y + 0.5 maps to ancestor coordinate offY + (y + 0.5) / scale, centered at -0.5
    const py = offY + (y + 0.5) / scale - 0.5
    const y0 = Math.floor(py)
    const fy = py - y0
    const ya = clamp(y0, last) * tileSize
    const yb = clamp(y0 + 1, last) * tileSize
    const dst = (row * tileSize + y) * mosaic.width + col * tileSize
    for (let x = 0; x < tileSize; x++) {
      const px = offX + (x + 0.5) / scale - 0.5
      const x0 = Math.floor(px)
      const fx = px - x0
      const xa = clamp(x0, last)
      const xb = clamp(x0 + 1, last)
      const top = ancestor[ya + xa]! * (1 - fx) + ancestor[ya + xb]! * fx
      const bottom = ancestor[yb + xa]! * (1 - fx) + ancestor[yb + xb]! * fx
      mosaic.data[dst + x] = top * (1 - fy) + bottom * fy
    }
  }
}

/** writeFromAncestor from the parent (zoom z - 1) */
export const writeFromParent = (
  mosaic: Mosaic,
  parent: Float32Array,
  tileSize: number,
  childX: number,
  childY: number,
  col: number,
  row: number,
) => writeFromAncestor(mosaic, parent, tileSize, childX, childY, 1, col, row)

/**
 * A tile of the mosaic written from an ancestor (writeFromAncestor): tile x, y, its column / row in the mosaic and the
 * ancestor's depth (absent: 1, the parent)
 */
export interface ParentFilledTile {
  x: number
  y: number
  col: number
  row: number
  depth?: number
}

/**
 * After every tile is written: on the sides of an ancestor-filled tile that lie on the ancestor tile's edge,
 * writeFromAncestor extended the edge value over the scale / 2 outermost pixels (scale = 2^depth); they are
 * interpolated towards the mosaic pixel just outside, when that one has data. In child pixels, the neighbour's center
 * is i + 1 before pixel i of the band and the ancestor pixel's center (scale − 1) / 2 after pixel 0, so pixel i
 * becomes P + (N − P) × (1 − 2 (i + 1) / (scale + 1)): P + (N − P) / 3 on the edge pixel of a parent (depth 1).
 * Reads a copy, so the order of the tiles does not matter; a corner pixel takes both corrections
 */
export const blendParentEdges = (mosaic: Mosaic, tiles: readonly ParentFilledTile[], tileSize: number) => {
  if (tiles.length === 0) return
  const { width, height } = mosaic
  const src = mosaic.data.slice()
  const out = mosaic.data
  const last = tileSize - 1
  for (const t of tiles) {
    const scale = 2 ** (t.depth ?? 1)
    const band = Math.min(scale / 2, tileSize)
    const x0 = t.col * tileSize
    const y0 = t.row * tileSize
    // Sides on the ancestor's edge: left for the first child column of the ancestor, right for the last; same for y.
    // A child inside the ancestor (depth ≥ 2) may have neither
    const mx = t.x % scale
    const my = t.y % scale
    const sidesX: { edge: number, dir: number }[] = []
    if (mx === 0) sidesX.push({ edge: x0, dir: 1 })
    if (mx === scale - 1) sidesX.push({ edge: x0 + last, dir: -1 })
    const sidesY: { edge: number, dir: number }[] = []
    if (my === 0) sidesY.push({ edge: y0, dir: 1 })
    if (my === scale - 1) sidesY.push({ edge: y0 + last, dir: -1 })
    for (const { edge, dir } of sidesX) {
      const nx = edge - dir
      if (nx < 0 || nx >= width) continue
      for (let y = y0; y <= y0 + last; y++) {
        const n = src[y * width + nx]!
        if (Number.isNaN(n)) continue
        for (let i = 0; i < band; i++) {
          const idx = y * width + edge + dir * i
          const p = src[idx]!
          if (!Number.isNaN(p)) out[idx]! += (n - p) * (1 - (2 * (i + 1)) / (scale + 1))
        }
      }
    }
    for (const { edge, dir } of sidesY) {
      const ny = edge - dir
      if (ny < 0 || ny >= height) continue
      for (let x = x0; x <= x0 + last; x++) {
        const n = src[ny * width + x]!
        if (Number.isNaN(n)) continue
        for (let i = 0; i < band; i++) {
          const idx = (edge + dir * i) * width + x
          const p = src[idx]!
          if (!Number.isNaN(p)) out[idx]! += (n - p) * (1 - (2 * (i + 1)) / (scale + 1))
        }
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
