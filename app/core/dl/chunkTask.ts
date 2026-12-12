/** Work of one DL chunk, sent from the fetch coordinator to a chunk worker (ADR 0009 / 0010) */
import type { Chunk } from './plan'
import type { ChunkEffects } from './stages'
import type { ErosionParams } from '~/core/effects/erosion'
import type { SampleGrid } from '~/core/grid/sampleGrid'
import type { Mosaic } from '~/core/grid/resample'
import type { GbsParams } from '~/core/grid/gbs'
import type { WaterStageSettings } from '~/core/water/stage'
import type { SeabedDetailFields, SeabedDetailWeights } from '~/core/water/seabedDetail'

export interface ChunkTask {
  chunk: Chunk
  grid: SampleGrid
  /** Samples per side of the whole output */
  n: number
  /** Half width of the seam crossfade (samples) */
  blend: number
  /** Samples kept beyond the whole grid's edge (storedRange) */
  outer: number
  /** The page's DL folder (opfs.ts) */
  storage: string
  fileName: string
  /** Filled DEM mosaic (subdivided and resampled in the worker) */
  dem: Mosaic
  /** GBS Oversampling; steps = target zoom − the mosaic's zoom */
  gbs: GbsParams
  /** Filled Ocean mosaic, or null when the bathymetry is not used */
  bathymetry: Mosaic | null
  /** Rasterized water (WaterRasterizer.finish); the worker builds the distance fields from it */
  water: { mask: Uint8Array, segments: Float32Array, freshShore: Float32Array, lines: Float32Array }
  /** coarseCorrection() of the depth points, or null */
  coarse: Float32Array | null
  /** Seabed detail fields over the output range (size², shared by the chunks) and their weights, or null when off */
  seabedDetail: { fields: SeabedDetailFields, size: number, weights: SeabedDetailWeights } | null
  settings: WaterStageSettings | null
  table: Float32Array
  effects: ChunkEffects
  erosion: ErosionParams | null
}

export const chunkTaskBuffers = (t: ChunkTask): ArrayBuffer[] => [
  t.dem.data.buffer,
  ...(t.bathymetry ? [t.bathymetry.data.buffer] : []),
  ...Object.values(t.water).map(a => (a as Float32Array | Uint8Array).buffer),
] as ArrayBuffer[]
