/**
 * Resampling and GBS with the Wasm port (wasm/pipeline_lib/src/resample.rs, gbs.rs). Call `await init()` of
 * pipeline_lib before use.
 * Resampling: the mosaic sampled at the sample grid positions with bicubic interpolation (Mitchell-Netravali
 * B = C = 1/3 for the DEM, same as Ver2 getHeightMapBicubic; cubic B-spline for the bathymetry). DEM pixel j is
 * centered at world coordinate j + 0.5 (ADR 0008). When downscaling (source px per grid px > 1) the kernel is widened
 * by the scale and normalized, so that every source pixel under a grid pixel contributes (anti-aliasing; user
 * decision 2026-12-04). Indices outside the mosaic are clamped to the edge. No overshoot clamping (same as Ver2).
 */
import { resample_to_grid, subdivide_mosaic } from '~~/wasm/pipeline_lib/pkg'
import { gridToWorld, kernelRadius } from './sampleGrid'
import { GBS_PLAN_MARGIN_PX } from './gbs'
import { mosaicAffine } from './resample'
import type { GbsParams, Mosaic, SampleGrid } from '~/types/grid'

type ResampleKernel = 'mitchell' | 'b-spline'

export const resampleToGridWasm = (mosaic: Mosaic, grid: SampleGrid, kernel: ResampleKernel = 'mitchell'): Float32Array => {
  const { scale } = gridToWorld(grid, mosaic.zoom)
  const a = mosaicAffine(mosaic, grid)
  return resample_to_grid(mosaic.data, mosaic.width, mosaic.height, grid.width, grid.height, a.x0, a.y0, a.dxi, a.dyi, a.dxj, a.dyj, scale, kernel === 'b-spline' ? 1 : 0)
}

/** Seabed on the grid (ADR 0006 §2): B-spline upsampling of the filled Ocean mosaic, limited to ≤ 0 m */
export const seabedOnGrid = (mosaic: Mosaic, grid: SampleGrid): Float32Array => {
  const data = resampleToGridWasm(mosaic, grid, 'b-spline')
  for (let i = 0; i < data.length; i++) if (data[i]! > 0) data[i] = 0
  return data
}

/** `steps` x2 GBS steps of a filled mosaic (as in the header of gbs.ts) */
const subdivideMosaic = (m: Mosaic, steps: number, p: GbsParams): Mosaic => {
  let { width, height, originX, originY } = m
  for (let i = 0; i < steps; i++) {
    width = (width - 4) * 2
    height = (height - 4) * 2
    originX = (originX + 2) * 2
    originY = (originY + 2) * 2
  }
  const data = subdivide_mosaic(m.data, m.width, m.height, m.originX, m.originY, m.zoom, steps, p.margin, p.enhance, p.damping)
  return { data, width, height, originX, originY, zoom: m.zoom + steps, shift: (m.shift ?? 0) * 2 ** steps }
}

/** Part of a mosaic, [x0, x1) × [y0, y1) */
const cropMosaic = (m: Mosaic, x0: number, y0: number, x1: number, y1: number): Mosaic => {
  const width = x1 - x0
  const height = y1 - y0
  const data = new Float32Array(width * height)
  for (let y = 0; y < height; y++) data.set(m.data.subarray((y0 + y) * m.width + x0, (y0 + y) * m.width + x1), y * width)
  return { ...m, data, width, height, originX: m.originX + x0, originY: m.originY + y0 }
}

/** Samples per side subdivided and resampled at a time */
const UPSAMPLE_BLOCK = 1024

/**
 * Upsampling (GBS) of a filled mosaic, resampled to the grid; 0 steps: the resampling alone. Block by block, each from
 * the part of the mosaic it needs: the subdivided pixels (4 times as many per step, and whole tiles at that) never
 * exist all at once. The GBS values depend on the world position alone, so the blocks meet without a seam. The mosaic
 * has GBS_PLAN_MARGIN_PX more than the resampling needs
 */
export const upsampleToGridWasm = (m: Mosaic, grid: SampleGrid, p: GbsParams): Float32Array => {
  if (p.steps <= 0) return resampleToGridWasm(m, grid)
  const out = new Float32Array(grid.width * grid.height)
  const from = mosaicAffine(m, grid)
  const margin = Math.ceil(kernelRadius(gridToWorld(grid, m.zoom).scale)) + 1 + GBS_PLAN_MARGIN_PX
  const { scale } = gridToWorld(grid, m.zoom + p.steps)
  for (let j0 = 0; j0 < grid.height; j0 += UPSAMPLE_BLOCK) {
    const h = Math.min(UPSAMPLE_BLOCK, grid.height - j0)
    for (let i0 = 0; i0 < grid.width; i0 += UPSAMPLE_BLOCK) {
      const w = Math.min(UPSAMPLE_BLOCK, grid.width - i0)
      const corners = [[i0, j0], [i0 + w - 1, j0], [i0, j0 + h - 1], [i0 + w - 1, j0 + h - 1]] as const
      const xs = corners.map(([i, j]) => from.x0 + i * from.dxi + j * from.dxj)
      const ys = corners.map(([i, j]) => from.y0 + i * from.dyi + j * from.dyj)
      const part = subdivideMosaic(cropMosaic(
        m,
        Math.max(Math.floor(Math.min(...xs)) - margin, 0),
        Math.max(Math.floor(Math.min(...ys)) - margin, 0),
        Math.min(Math.ceil(Math.max(...xs)) + margin + 1, m.width),
        Math.min(Math.ceil(Math.max(...ys)) + margin + 1, m.height),
      ), p.steps, p)
      const a = mosaicAffine(part, grid)
      const block = resample_to_grid(part.data, part.width, part.height, w, h, a.x0 + i0 * a.dxi + j0 * a.dxj, a.y0 + i0 * a.dyi + j0 * a.dyj, a.dxi, a.dyi, a.dxj, a.dyj, scale, 0)
      for (let y = 0; y < h; y++) out.set(block.subarray(y * w, (y + 1) * w), (j0 + y) * grid.width + i0)
    }
  }
  return out
}
