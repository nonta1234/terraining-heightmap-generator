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
 * (averages of valid pixels pushed up, then pulled back down into the holes).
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

  // Pull: fill holes of each level from the next coarser level
  for (let l = levels.length - 2; l >= 0; l--) {
    const fine = levels[l]!
    const coarse = levels[l + 1]!
    for (let y = 0; y < fine.h; y++) {
      for (let x = 0; x < fine.w; x++) {
        const idx = y * fine.w + x
        if (Number.isNaN(fine.v[idx])) {
          fine.v[idx] = coarse.v[(y >> 1) * coarse.w + (x >> 1)]!
        }
      }
    }
  }
  return missing
}

/**
 * Write the quadrant of a parent tile (zoom z - 1) into a child tile area of the mosaic,
 * upsampled x2 with bilinear interpolation. Used when the child tile has no data (ADR 0012 §6).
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

/** Copy a decoded tile into the mosaic */
export const writeTile = (mosaic: Mosaic, tile: Float32Array, tileSize: number, col: number, row: number) => {
  for (let y = 0; y < tileSize; y++) {
    mosaic.data.set(tile.subarray(y * tileSize, (y + 1) * tileSize), (row * tileSize + y) * mosaic.width + col * tileSize)
  }
}
