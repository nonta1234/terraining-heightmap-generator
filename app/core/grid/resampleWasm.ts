/**
 * resampleToGrid with the Wasm port (wasm/pipeline_lib/src/resample.rs, bit-identical to resample.ts).
 * Call `await init()` of pipeline_lib before use.
 */
import { resample_to_grid, subdivide_mosaic } from '~~/wasm/pipeline_lib/pkg'
import type { GbsParams } from './gbs'
import { gridToWorld, type SampleGrid } from './sampleGrid'
import { mosaicAffine, type Mosaic } from './resample'

export type ResampleKernel = 'mitchell' | 'b-spline'

export const resampleToGridWasm = (mosaic: Mosaic, grid: SampleGrid, kernel: ResampleKernel = 'mitchell'): Float32Array => {
  const { scale } = gridToWorld(grid, mosaic.zoom)
  const a = mosaicAffine(mosaic, grid)
  return resample_to_grid(mosaic.data, mosaic.width, mosaic.height, grid.side, a.x0, a.y0, a.dxi, a.dyi, a.dxj, a.dyj, scale, kernel === 'b-spline' ? 1 : 0)
}

/** Seabed on the grid (ADR 0006 §2): B-spline upsampling of the filled Ocean mosaic, limited to ≤ 0 m */
export const seabedOnGrid = (mosaic: Mosaic, grid: SampleGrid): Float32Array => {
  const data = resampleToGridWasm(mosaic, grid, 'b-spline')
  for (let i = 0; i < data.length; i++) if (data[i]! > 0) data[i] = 0
  return data
}

/** GBS Oversampling of a filled mosaic with the Wasm port (subdivideMosaic in gbs.ts) */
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
