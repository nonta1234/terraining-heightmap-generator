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
import { gridToWorld } from './sampleGrid'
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

/** GBS Oversampling of a filled mosaic with the Wasm port (steps as in the header of gbs.ts) */
export const subdivideMosaicWasm = (m: Mosaic, steps: number, p: GbsParams): Mosaic => {
  if (steps <= 0) return m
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
