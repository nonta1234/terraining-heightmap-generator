// Heightmap download (ADR 0009, ADR 0013): the job, its chunks, progress and results

import type { BarPosition } from './progress'
import type { GbsParams, Interpolation, Mosaic, SampleGrid, SampleGridInput, TerrainZoom, Upsampling } from './grid'
import type { CoarseNodes, DepthPoint, SeabedDetailFields, SeabedDetailWeights, WaterLevelGrid, WaterLevelOptions, WaterProfile, WaterStageSettings, WaterwayClass } from './water'
import type { BlurSharpenParams, ErosionParams, NoiseParams } from './effects'
import type { HeightConversion } from './area'
import type { BathymetrySourceId, RasterDemSourceId, SourceKeys, WaterDetail, WaterSource } from './sources'
import type { SourceTally, ZoomCaps } from './fetch'

export interface ChunkTask {
  chunk: Chunk
  grid: SampleGrid
  /** Samples of the whole output */
  nx: number
  ny: number
  /** Half width of the seam crossfade (samples) */
  blend: number
  /** Samples kept beyond the whole grid's edge (storedRange) */
  outer: number
  /** The page's DL folder (opfs.ts) */
  storage: string
  fileName: string
  /** Filled DEM mosaic (subdivided and resampled in the worker) */
  dem: Mosaic
  /** Upsampling; steps = the zoom to reach − the mosaic's zoom */
  gbs: GbsParams
  /** Interpolation onto the grid (ADR 0031) */
  interpolation: Interpolation
  /** Filled Ocean mosaic, or null when the bathymetry is not used */
  bathymetry: Mosaic | null
  /** Rasterized water (WaterRasterizer.finish); the worker builds the distance fields from it */
  water: { mask: Uint8Array, segments: Float32Array, freshShore: Float32Array, lines: Float32Array }
  /** The Preview's surface of the fresh water around the chunk (cropLevel); null: the chunk works one out from what it sees */
  level: WaterLevelGrid | null
  levelOptions: WaterLevelOptions
  /** coarseCorrection() of the depth points, or null */
  coarse: Float32Array | null
  /** Seabed detail fields over the output range (shared by the chunks) and their weights, or null when off */
  seabedDetail: { fields: SeabedDetailFields, nodes: CoarseNodes, weights: SeabedDetailWeights } | null
  settings: WaterStageSettings | null
  table: Float32Array
  effects: ChunkEffects
  erosion: ErosionParams | null
}

export type EncodeSettings = HeightConversion

/** Tiles per source of one DL */
export interface TileEstimate {
  /** Source id (the scheduler's lane) */
  id: string
  label: string
  /** The source's hourlyTileLimit (keyless sources of small providers); absent: no limit */
  hourlyLimit?: number
  tiles: number
}

/** Water stage settings of a DL (WaterStageParams of the preview plus its options) */
export interface DownloadWater {
  /** Height of the sea (m), found by the last Preview: one for every output and chunk */
  seaLevel: number
  depthOcean: number
  depthFresh: number
  ocean: WaterProfile
  fresh: WaterProfile
  landOffset: number
  /** Seabed source, or null when the ocean takes the fixed depth */
  bathymetry: BathymetrySourceId | null
  thinWater: boolean
  waterLines: boolean
  lineWidth: number
  /** Surface of the fresh water of the last Preview; null when its water did not come */
  level: WaterLevelGrid | null
  /** Area depth correction points (ADR 0007), or null when off */
  depthPoints: DepthPoint[] | null
  /** Seabed detail: gully strength and noise amplitude (m); both 0 = off. Used with the bathymetry only */
  seabedDetail: SeabedDetailWeights
}

export interface DownloadJob {
  /**
   * The whole output grid; previewResolution is ignored (the DL uses the output resolution) and so is paddingMeters
   * (the DL takes it from the stages that are on, dlPaddingMeters)
   */
  grid: SampleGridInput
  sourceId: RasterDemSourceId
  /** Zoom ceilings of the last Preview (region.ts); absent: the source's maxZoom */
  zoomCaps?: ZoomCaps
  keys: SourceKeys
  /** Water polygons and lines (ADR 0023); resolved once for the whole DL */
  waterSource: WaterSource
  waterDetail: WaterDetail
  lineClasses: WaterwayClass[]
  /** Longest chunk core side (samples) */
  maxChunk: number
  /** Chunks in flight; 0 = from the memory budget and the cores */
  parallel: number
  effects: ChunkEffects
  /** null: no erosion */
  erosion: ErosionParams | null
  /** Fetch zoom and Upsampling (ADR 0029) */
  upsampling: Upsampling
  /** Interpolation onto the grid (ADR 0031) */
  interpolation: Interpolation
  /** null: water stages off */
  water: DownloadWater | null
  format: HeightmapFormat
  /** PNG only: zlib level (lossless either way; Fast is several times quicker, Best gives smaller files) */
  pngCompression: 'fast' | 'best'
  encode: EncodeSettings
  /** CS2: `grid` is the world map; the playable map (central quarter, 4 × finer) is made too and put into it */
  cs2: boolean
  /** This page's DL folder (tabStorage.ts dlStorageId): the work files and the finished files go there */
  storage: string
  /** Most bytes of archive tiles kept for later DLs when this one ends (archiveCache.ts); 0: none */
  archiveCacheBytes: number
  /** Phone or tablet (useMobileOrTablet on the page): the memory assumption when the browser does not tell */
  mobile: boolean
}

export interface DownloadProgress {
  /** preparing: the zoom of the output is being settled */
  phase: 'preparing' | 'chunks' | 'assembling' | 'encoding' | 'done'
  /** Output being made ('heightmap', 'playable map', 'world map') */
  output: string
  /** Chunks per row */
  cols: number
  /** State per chunk, row by row */
  chunks: ('waiting' | 'fetching' | 'processing' | 'retrying' | 'done' | 'retried')[]
  /** Step of the running chunk */
  step: string
  /** The progress line: of this output from renderOutput, of the whole DL from runDownload */
  bar: BarPosition
  /** Chunks and assembling: the output's DEM zoom, settled (DownloadOutputStats.zoom) */
  zoom?: TerrainZoom
}

/** Terrain zooms of one output of a DL (zoom.ts) */
export interface DownloadZoom extends TerrainZoom {
  /** As DownloadProgress.output */
  output: string
  /** Zoom the output's resolution and size call for, fractional and uncapped (effectiveZoom) */
  effective: number
}

/** One output grid of a DL (pass 1) */
export interface DownloadOutputStats {
  output: string
  /** Output size (px) */
  nx: number
  ny: number
  spacing: number
  chunks: number
  /** Chunk core (samples) */
  coreX: number
  coreY: number
  padding: number
  /** DEM zooms, settled */
  zoom: TerrainZoom
  /** Chunks that were processed at the same time */
  parallel: number
  /** Estimated peak per chunk worker and the budget (bytes) */
  memory: { perChunk: number, budget: number }
  /** Half width of the seam crossfade (samples; 0 without erosion or with one chunk) */
  blend: number
  /** Chunk attempts that failed and were run again */
  retries: number
  ms: { fetch: number, stages: number, assemble: number }
  /** Rasterizing the water tiles on the coordinator thread, summed over the chunks (the fields are built in the chunk workers) */
  rasterizeMs: number
  /** Development: per chunk attempt, the worker slot and the fetch / process intervals (s from the start of pass 1) */
  timeline: { chunk: number, slot: number, fetch: [number, number], process: [number, number] }[]
}

export interface DownloadResult {
  /** Files to save (CS2: heightmap and worldmap) */
  files: { name: string, file: File }[]
  /** DEM source used */
  sourceId: RasterDemSourceId
  /** Elevation range of all outputs (they share the 16-bit scale) */
  min: number
  max: number
  outputs: DownloadOutputStats[]
  /** CS2: width of the crossfade outside the playable area (world pixels) */
  cs2Ring?: number
  /** Chunk attempts that failed and were run again */
  retries: number
  /** Padding from the stages that are on (m; the CS2 playable map adds its ring) */
  paddingMeters: number
  /** Requests per source during this DL (requests > unique: tiles fetched again after leaving the cache) */
  requests: Record<string, SourceTally>
  /** Stages that ran (check of the settings the DL used) */
  stages: string[]
  ms: { total: number, encode: number }
}

/** A source the DL may not use now */
export interface QuotaRefusal {
  id: string
  label: string
  /** Tiles the DL would take (estimate), taken in the last hour, and the limit */
  need: number
  used: number
  limit: number
  /** Minutes until the DL would fit; null: the DL alone is over the limit */
  waitMinutes: number | null
}

export interface ChunkAxis {
  /** First core sample of the chunk (global index) */
  start: number
  /** Owned range [own0, own1) (global indices) */
  own0: number
  own1: number
}

export interface Chunk {
  index: number
  col: number
  row: number
  x: ChunkAxis
  y: ChunkAxis
}

export interface ChunkEffects {
  blur: BlurSharpenParams
  sharpen: BlurSharpenParams
  noise: NoiseParams
}

/** File format of the heightmap */
export const HEIGHTMAP_FORMATS = ['raw', 'png'] as const
export type HeightmapFormat = typeof HEIGHTMAP_FORMATS[number]
