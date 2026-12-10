import { gridToWorld, kernelRadius, type SampleGrid } from './sampleGrid'

export type CubicKernel = (x: number) => number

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

/** Mitchell-Netravali (B = C = 1/3), same as Ver2 getHeightMapBicubic. Terrain DEM */
export const MITCHELL = bcCubic(1 / 3, 1 / 3)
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
 * Reference implementation on the CPU; wasm/pipeline_lib/src/resample.rs follows it operation by operation
 * (resampleWasm.ts calls it). Keep the two in step.
 * Sample the mosaic at the sample grid positions with bicubic interpolation.
 * DEM pixel j is centered at world coordinate j + 0.5 (ADR 0008).
 * When downscaling (source px per grid px > 1) the kernel is widened by the scale and normalized,
 * so that every source pixel under a grid pixel contributes (anti-aliasing; user decision 2026-12-04).
 * Indices outside the mosaic are clamped to the edge. No overshoot clamping (same as Ver2).
 */
export const resampleToGrid = (mosaic: Mosaic, grid: SampleGrid, cubic: CubicKernel = MITCHELL): Float32Array => {
  const { scale } = gridToWorld(grid, mosaic.zoom)
  return scale > 1 ? resampleWidened(mosaic, grid, scale, cubic) : resampleBicubic(mosaic, grid, cubic)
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

/** Bicubic with the kernel widened by `scale` (> 1) in source pixels, weights normalized per axis */
const resampleWidened = (mosaic: Mosaic, grid: SampleGrid, scale: number, cubic: CubicKernel): Float32Array => {
  const { data, width, height } = mosaic
  const side = grid.side
  const out = new Float32Array(side * side)
  const { x0, y0, dxi, dyi, dxj, dyj } = mosaicAffine(mosaic, grid)
  const maxX = width - 1
  const maxY = height - 1
  const radius = kernelRadius(scale)
  const inv = 1 / scale
  const maxTaps = Math.ceil(2 * radius) + 1
  const wx = new Float64Array(maxTaps)
  const ix = new Int32Array(maxTaps)
  const wy = new Float64Array(maxTaps)
  const iy = new Int32Array(maxTaps)

  for (let j = 0; j < side; j++) {
    const rowX = x0 + j * dxj
    const rowY = y0 + j * dyj
    for (let i = 0; i < side; i++) {
      const sx = rowX + i * dxi
      const sy = rowY + i * dyi

      // Taps strictly inside the kernel support (weights at |t| = 2 are zero)
      const xa = Math.floor(sx - radius) + 1
      const xb = Math.ceil(sx + radius) - 1
      const ya = Math.floor(sy - radius) + 1
      const yb = Math.ceil(sy + radius) - 1
      const nx = xb - xa + 1
      const ny = yb - ya + 1

      let sumWx = 0
      for (let a = 0; a < nx; a++) {
        const w = cubic((xa + a - sx) * inv)
        wx[a] = w
        sumWx += w
      }
      let sumWy = 0
      for (let b = 0; b < ny; b++) {
        const w = cubic((ya + b - sy) * inv)
        wy[b] = w
        sumWy += w
      }

      let sum = 0
      if (xa >= 0 && xb <= maxX && ya >= 0 && yb <= maxY) {
        // Interior: no clamping
        let row = ya * width + xa
        for (let b = 0; b < ny; b++, row += width) {
          let v = 0
          for (let a = 0; a < nx; a++) v += wx[a]! * data[row + a]!
          sum += wy[b]! * v
        }
      } else {
        for (let a = 0; a < nx; a++) ix[a] = clamp(xa + a, maxX)
        for (let b = 0; b < ny; b++) iy[b] = clamp(ya + b, maxY) * width
        for (let b = 0; b < ny; b++) {
          const row = iy[b]!
          let v = 0
          for (let a = 0; a < nx; a++) v += wx[a]! * data[row + ix[a]!]!
          sum += wy[b]! * v
        }
      }
      out[j * side + i] = sum / (sumWx * sumWy)
    }
  }
  return out
}

/** Plain 4 x 4 bicubic (upscaling or equal scale) */
const resampleBicubic = (mosaic: Mosaic, grid: SampleGrid, cubic: CubicKernel): Float32Array => {
  const { data, width, height } = mosaic
  const side = grid.side
  const out = new Float32Array(side * side)
  const { x0, y0, dxi, dyi, dxj, dyj } = mosaicAffine(mosaic, grid)
  const maxX = width - 1
  const maxY = height - 1

  for (let j = 0; j < side; j++) {
    const rowX = x0 + j * dxj
    const rowY = y0 + j * dyj
    for (let i = 0; i < side; i++) {
      const sx = rowX + i * dxi
      const sy = rowY + i * dyi
      const fx = Math.floor(sx)
      const fy = Math.floor(sy)
      const tx = sx - fx
      const ty = sy - fy

      const wx0 = cubic(1 + tx)
      const wx1 = cubic(tx)
      const wx2 = cubic(1 - tx)
      const wx3 = cubic(2 - tx)

      let sum = 0
      if (fx >= 1 && fx + 2 <= maxX && fy >= 1 && fy + 2 <= maxY) {
        // Interior: no clamping
        let row = (fy - 1) * width + fx - 1
        for (let k = 0; k < 4; k++, row += width) {
          const v = wx0 * data[row]! + wx1 * data[row + 1]! + wx2 * data[row + 2]! + wx3 * data[row + 3]!
          sum += cubic(k - 1 - ty) * v
        }
      } else {
        const xa = clamp(fx - 1, maxX)
        const xb = clamp(fx, maxX)
        const xc = clamp(fx + 1, maxX)
        const xd = clamp(fx + 2, maxX)
        for (let k = 0; k < 4; k++) {
          const row = clamp(fy - 1 + k, maxY) * width
          const v = wx0 * data[row + xa]! + wx1 * data[row + xb]! + wx2 * data[row + xc]! + wx3 * data[row + xd]!
          sum += cubic(k - 1 - ty) * v
        }
      }
      out[j * side + i] = sum
    }
  }
  return out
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
