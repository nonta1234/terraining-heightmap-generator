/**
 * resampleToGrid with the Wasm port (wasm/pipeline_lib/src/resample.rs, bit-identical to resample.ts).
 * Call `await init()` of pipeline_lib before use.
 */
import { resample_to_grid } from '~~/wasm/pipeline_lib/pkg'
import { gridToWorld, type ProxyGrid } from './grid'
import { mosaicAffine, type Mosaic } from './resample'

export type ResampleKernel = 'mitchell' | 'b-spline'

export const resampleToGridWasm = (mosaic: Mosaic, grid: ProxyGrid, kernel: ResampleKernel = 'mitchell'): Float32Array => {
  const { scale } = gridToWorld(grid, mosaic.zoom)
  const a = mosaicAffine(mosaic, grid)
  return resample_to_grid(mosaic.data, mosaic.width, mosaic.height, grid.side, a.x0, a.y0, a.dxi, a.dyi, a.dxj, a.dyj, scale, kernel === 'b-spline' ? 1 : 0)
}

/** Seabed on the grid (ADR 0006 §2): B-spline upsampling of the filled Ocean mosaic, limited to ≤ 0 m */
export const seabedOnGrid = (mosaic: Mosaic, grid: ProxyGrid): Float32Array => {
  const data = resampleToGridWasm(mosaic, grid, 'b-spline')
  for (let i = 0; i < data.length; i++) if (data[i]! > 0) data[i] = 0
  return data
}
