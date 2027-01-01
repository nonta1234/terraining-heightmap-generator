/**
 * Resampling, GBS and the smoothing of height steps with the Wasm port (wasm/pipeline_lib/src/resample.rs, gbs.rs, unstep.rs). Call `await init()` of
 * pipeline_lib before use.
 * Resampling: the mosaic sampled at the sample grid positions with the interpolation of the project (ADR 0031;
 * the default is Mitchell-Netravali B = C = 1/3, same as Ver2 getHeightMapBicubic; cubic B-spline for the bathymetry). DEM pixel j is
 * centered at world coordinate j + 0.5 (ADR 0008). When downscaling (source px per grid px > 1) the kernel is widened
 * by the scale and normalized, so that every source pixel under a grid pixel contributes (anti-aliasing; user
 * decision 2026-12-04). Indices outside the mosaic are clamped to the edge. No overshoot clamping (same as Ver2).
 */
import { resample_to_grid, smooth_steps, subdivide_mosaic } from '~~/wasm/pipeline_lib/pkg'
import { gridToWorld, kernelRadius } from './sampleGrid'
import { GBS_PLAN_MARGIN_PX } from './gbs'
import { STEP_CELL_PX, STEP_MARGIN_PX } from './heightStep'
import { mosaicAffine } from './resample'
import type { GbsParams, Interpolation, Mosaic, ResampleKernel, SampleGrid } from '~/types/grid'

/** Kernel numbers of resample_to_grid */
const KERNELS: Record<ResampleKernel, number> = { 'mitchell': 0, 'b-spline': 1, 'catmull-rom': 2, 'bilinear': 3, 'lanczos': 4 }

export const resampleToGridWasm = (mosaic: Mosaic, grid: SampleGrid, kernel: ResampleKernel): Float32Array => {
  const { scale } = gridToWorld(grid, mosaic.zoom)
  const a = mosaicAffine(mosaic, grid)
  return resample_to_grid(mosaic.data, mosaic.width, mosaic.height, grid.width, grid.height, a.x0, a.y0, a.dxi, a.dyi, a.dxj, a.dyj, scale, KERNELS[kernel])
}

/** Seabed on the grid (ADR 0006 §2): B-spline upsampling of the filled Ocean mosaic, limited to ≤ 0 m */
export const seabedOnGrid = (mosaic: Mosaic, grid: SampleGrid): Float32Array => {
  const data = resampleToGridWasm(mosaic, grid, 'b-spline')
  for (let i = 0; i < data.length; i++) if (data[i]! > 0) data[i] = 0
  return data
}

/** A filled mosaic without the terraces of its rounded heights (heightStep.ts) */
const smoothSteps = (m: Mosaic): Mosaic =>
  m.heightStep ? { ...m, data: smooth_steps(m.data, m.width, m.height, m.heightStep) } : m

/** `steps` x2 GBS steps of a filled mosaic (as in the header of gbs.ts) */
const subdivideMosaic = (m: Mosaic, steps: number, p: GbsParams): Mosaic => {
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

/** Part of a mosaic, [x0, x1) × [y0, y1) */
const cropMosaic = (m: Mosaic, x0: number, y0: number, x1: number, y1: number): Mosaic => {
  const width = x1 - x0
  const height = y1 - y0
  const data = new Float32Array(width * height)
  for (let y = 0; y < height; y++) data.set(m.data.subarray((y0 + y) * m.width + x0, (y0 + y) * m.width + x1), y * width)
  return { ...m, data, width, height, originX: m.originX + x0, originY: m.originY + y0 }
}

/** Samples per side worked on at a time (fewer where a sample is more than a source pixel) */
const BLOCK = 1024

/** One block of upsampleToGridWasm, with all it needs: for this thread or a worker */
export interface UpsampleBlock {
  /** The part of the filled mosaic it is made from */
  part: Mosaic
  grid: SampleGrid
  /** Its first sample and its size (samples) */
  i0: number
  j0: number
  width: number
  height: number
  gbs: GbsParams
  interpolation: Interpolation
}

/**
 * The blocks of a grid, each with its part of the mosaic, which is copied when the block is asked for. Without steps to
 * smooth and Upsampling a single one with the mosaic itself
 */
export const upsampleBlocks = function* (m: Mosaic, grid: SampleGrid, gbs: GbsParams, interpolation: Interpolation): Generator<UpsampleBlock> {
  if (gbs.steps <= 0 && !m.heightStep) {
    yield { part: m, grid, i0: 0, j0: 0, width: grid.width, height: grid.height, gbs, interpolation }
    return
  }
  const from = mosaicAffine(m, grid)
  const sourceScale = gridToWorld(grid, m.zoom).scale
  const margin = Math.ceil(kernelRadius(sourceScale, interpolation)) + 1 + (gbs.steps > 0 ? GBS_PLAN_MARGIN_PX : 0) + (m.heightStep ? STEP_MARGIN_PX : 0)
  const block = Math.ceil(BLOCK / Math.max(sourceScale, 1))
  // The mosaic starts at a tile, so multiples of its cells are multiples in the world too
  const cell = m.heightStep ? STEP_CELL_PX : 1
  const down = (v: number) => Math.max(Math.floor((v - margin) / cell) * cell, 0)
  const up = (v: number, end: number) => Math.min(Math.ceil((v + margin + 1) / cell) * cell, end)
  for (let j0 = 0; j0 < grid.height; j0 += block) {
    const height = Math.min(block, grid.height - j0)
    for (let i0 = 0; i0 < grid.width; i0 += block) {
      const width = Math.min(block, grid.width - i0)
      const corners = [[i0, j0], [i0 + width - 1, j0], [i0, j0 + height - 1], [i0 + width - 1, j0 + height - 1]] as const
      const xs = corners.map(([i, j]) => from.x0 + i * from.dxi + j * from.dxj)
      const ys = corners.map(([i, j]) => from.y0 + i * from.dyi + j * from.dyj)
      const part = cropMosaic(
        m,
        down(Math.floor(Math.min(...xs))),
        down(Math.floor(Math.min(...ys))),
        up(Math.ceil(Math.max(...xs)), m.width),
        up(Math.ceil(Math.max(...ys)), m.height),
      )
      yield { part, grid, i0, j0, width, height, gbs, interpolation }
    }
  }
}

/** The heights of a block */
export const upsampleBlock = ({ part, grid, i0, j0, width, height, gbs, interpolation }: UpsampleBlock): Float32Array => {
  if (gbs.steps <= 0 && !part.heightStep) return resampleToGridWasm(part, grid, interpolation)
  const fine = subdivideMosaic(smoothSteps(part), gbs.steps, gbs)
  const a = mosaicAffine(fine, grid)
  const { scale } = gridToWorld(grid, fine.zoom)
  return resample_to_grid(fine.data, fine.width, fine.height, width, height, a.x0 + i0 * a.dxi + j0 * a.dxj, a.y0 + i0 * a.dyi + j0 * a.dyj, a.dxi, a.dyi, a.dxj, a.dyj, scale, KERNELS[interpolation])
}

/** Writes the heights of a block into those of its grid */
export const putBlock = (out: Float32Array, { grid, i0, j0, width, height }: Omit<UpsampleBlock, 'part'>, heights: Float32Array) => {
  for (let y = 0; y < height; y++) out.set(heights.subarray(y * width, (y + 1) * width), (j0 + y) * grid.width + i0)
}

/**
 * A filled mosaic resampled to the grid, after the smoothing of its height steps (a source that has them) and Upsampling
 * (GBS; 0 steps: none). Block by block, each from the part of the mosaic it needs: the subdivided pixels (4 times as many
 * per step, and whole tiles at that) never exist all at once. The GBS values depend on the world position alone and
 * the smoothing on the pixels nearby, so the blocks meet without a seam. The mosaic has demPlanMargin more than the
 * resampling needs. The Preview does the blocks in workers (previewParts.ts)
 */
export const upsampleToGridWasm = (m: Mosaic, grid: SampleGrid, gbs: GbsParams, interpolation: Interpolation): Float32Array => {
  let out: Float32Array | undefined
  for (const block of upsampleBlocks(m, grid, gbs, interpolation)) {
    const heights = upsampleBlock(block)
    if (heights.length === grid.width * grid.height) return heights
    putBlock(out ??= new Float32Array(grid.width * grid.height), block, heights)
  }
  return out!
}
