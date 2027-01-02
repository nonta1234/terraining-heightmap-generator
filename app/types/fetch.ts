// Tile fetching (ADR 0012): the scheduler's outcomes and the requests and results of the fetch coordinator worker

import type { Interpolation, RasterSize, SampleGrid, SampleGridInput, TerrainZoom, Upsampling } from './grid'
import type { BathymetrySourceId, RasterDemSourceId, SourceKeys, VectorWaterSource, WaterDetail, WaterSource } from './sources'
import type { CoarseNodes, PackedWaterLevel, SeabedDetailFields, SeabedDetailNeed, WaterFields, WaterLevelOptions, WaterwayClass } from './water'

/** Requests at a time of a connection (core/fetch/connections.ts) */
export interface ConnectionLimit {
  /** Requests at a time when a lane starts */
  initial: number
  /** The ceiling of the scheduler's AIMD increase; equal to initial, the lane stays there */
  max: number
  /** Requests at a time over every thread and tab of this origin (Web Locks). Absent: per thread only */
  shared?: number
}

export interface BathymetryRequest {
  grid: SampleGridInput
  source: BathymetrySourceId
  keys: SourceKeys
}

export interface BathymetryResult {
  grid: SampleGrid
  /** Seabed height B (m, ≤ 0) on the sample grid, B-spline upsampled (ADR 0006) */
  data: Float32Array
  stats: {
    zoom: number
    tiles: number
    fromCache: number
    fromParent: number
    missingTiles: number
    /** Source pixels per grid pixel (< 1: upsampling) */
    scale: number
    ms: { total: number, fetchDecode: number, resample: number }
  }
}

export interface SeabedDetailRequest {
  /** The map range (the detail grid covers it whatever the preview resolution) */
  area: Pick<SampleGridInput, 'lng' | 'lat' | 'sizeKm' | 'angle'> & { heightKm: number }
  source: BathymetrySourceId
  keys: SourceKeys
  /** Fields to build (the items that are not None) */
  need: SeabedDetailNeed
}

export interface SeabedDetailResult {
  /** Gullies and noise fields on a vertex grid over the map range (seabedDetail.ts) */
  fields: SeabedDetailFields
  nodes: CoarseNodes
  ms: number
}

export interface PreviewDemRequest {
  grid: SampleGridInput
  sourceId: RasterDemSourceId
  keys: SourceKeys
  /** Water of the same Preview (buildWater follows): its tiles are asked for before the terrain */
  water?: { source: WaterSource, detail: WaterDetail }
  /** Fetch zoom and Upsampling (ADR 0029) */
  upsampling: Upsampling
  /** Interpolation onto the grid (ADR 0031) */
  interpolation: Interpolation
  /** CS2: the playable map's zoom ceiling is found too (ZoomCaps) */
  cs2?: boolean
}

/** Tiles in (or given up) of the tiles a layer needs */
export interface TileCount {
  done: number
  total: number
  /** Preview: the layer's steps after its tiles that are done, in their order (STEP_WEIGHTS, core/progress.ts); 1.4: one
   * done and 40% of the second */
  steps?: number
}

/** Progress of assembling a DEM (a Preview's, or a DL chunk's) */
export interface DemProgress extends TileCount {
  phase: 'fetching' | 'refetching' | 'assembling' | 'done'
  /** Fetched zoom */
  zoom: number
  /** Zoom of the resampled mosaic: above `zoom` when Upsampling subdivides it */
  reachedZoom: number
  /** Zoom the grid calls for, fractional and uncapped (effectiveZoom) */
  effectiveZoom: number
  /** Preview only: the zooms of its DL */
  downloadZoom?: TerrainZoom
}

/** preparing: the zoom is being checked (settleZoom), `share` of it done */
export type PreviewDemProgress = DemProgress | { phase: 'preparing', share: number }

export interface PreviewDemStats {
  /** Fetched zoom */
  zoom: number
  /** Zoom of the resampled mosaic: above `zoom` when Upsampling subdivided it */
  reachedZoom: number
  /** Zoom the grid calls for, fractional and uncapped (effectiveZoom) */
  effectiveZoom: number
  tiles: number
  fromCache: number
  /** Tiles with no data, filled from an ancestor zoom */
  fromParent: number
  /** Tiles still missing after delayed refetch, filled from the surroundings */
  missingTiles: number
  filledPixels: number
  scheduler: SchedulerStats
  /** decode: sum of decode durations of this build (decode workers run in parallel) */
  ms: { total: number, fetchDecode: number, resample: number, decode: number }
}

export interface PreviewDemResult {
  grid: SampleGrid
  data: Float32Array
  /** True while transient failures are being refetched; a final result follows */
  interim: boolean
  stats: PreviewDemStats
  /** Preview only: the zoom ceilings of the area, kept for its DL (region.ts) */
  zoomCaps?: ZoomCaps
  /** Preview only: the zooms of its DL */
  downloadZoom?: TerrainZoom
}

export interface TileCoord {
  z: number
  x: number
  y: number
}

export interface TilePlan {
  zoom: number
  tileSize: number
  /** Tile range of the mosaic (unwrapped x; may exceed 2^z - 1 across the antimeridian) */
  tileX0: number
  tileY0: number
  tileX1: number
  tileY1: number
  /** Tiles to fetch, nearest to the center first (ADR 0012 §4). x is wrapped. */
  tiles: (TileCoord & { col: number, row: number })[]
}

/** Max zoom of the regions (`x/y` at the region zoom) that have levels above the source's maxZoom */
export type RegionZooms = ReadonlyMap<string, number>

/** Zoom ceilings of an area, found by each Preview and each DL for itself (region.ts): the world (whole area) and the CS2 playable map */
export interface ZoomCaps {
  world: number
  playable?: number
}

export type FetchOutcome =
  /** lastModified: the response's Last-Modified (byte ranges of one file must agree on it) */
  | { status: 'ok', bytes: ArrayBuffer, lastModified?: string }
  /** 404 / empty / other non-retryable 4xx: no data, refetching will not help */
  | { status: 'nodata', httpStatus?: number }
  /** Network error, timeout, 5xx or 429 that still failed after retries: try again later */
  | { status: 'transient', reason: string }

export interface SchedulerStats {
  requests: number
  retries: number
  bytes: number
  /** Sum of request durations (request start to body received), all attempts */
  requestMs: number
  concurrency: Record<string, number>
}

/** Requests of one source during a tally (DL measurement): network requests, distinct tiles, bytes, durations */
export interface SourceTally {
  requests: number
  /** Tiles the requests carried: more than the requests when byte ranges of an archive hold several */
  tiles: number
  unique: number
  bytes: number
  requestMs: number
}

export interface LandCoverRequest {
  grid: SampleGridInput
}

/** The classes of the land cover map around a grid, one byte per pixel (fetch/landCoverBlend.ts) */
export interface LandCoverMosaic extends RasterSize {
  data: Uint8Array
  /** World pixel of the upper left corner at `zoom` (512 px tiles) */
  originX: number
  originY: number
  zoom: number
}

/** Land cover of the sample grid (fetch/landCover.ts), display only */
export interface LandCoverResult {
  grid: SampleGrid
  /**
   * Four bytes per sample (row-major, padding included), 0..255: the share of bare ground or sparse vegetation
   * (desert), of shrubland or moss and lichen (dry scrub), of both over the surroundings (how dry the land is), and of
   * snow and ice; all but the third blurred over the class edges
   */
  data: Uint8Array
  /**
   * Four bytes per sample, as `data`: the share of herbaceous wetland, of mangroves and of tree cover, blurred over the
   * class edges, and the share of the samples around that the map covers (0 where a tile failed or there is no map)
   */
  wet: Uint8Array
  /** Share of desert and scrub below the tree line over the inner area, 0..1 (raises the tree line, treeLine.ts) */
  aridity: number
  stats: { zoom: number, tiles: number, fromCache: number, missingTiles: number, ms: number }
}

export interface WaterRequest {
  grid: SampleGridInput
  source: WaterSource
  detail: WaterDetail
  keys: SourceKeys
  /** Waterway classes collected as water lines (ADR 0005 §26) */
  lineClasses: WaterwayClass[]
  /** What the surface is made with */
  level: WaterLevelOptions
}

export interface WaterResult extends WaterFields {
  grid: SampleGrid
  /** Water type mask (bit0 ocean, bit1 fresh water, bit2 unknown; ADR 0005 §20) */
  mask: Uint8Array
  /** Water narrower than the grid (ADR 0005 §25): distance to the centerline point and its half width (m) */
  thinDist: Float32Array
  thinHalf: Float32Array
  /** Water lines (ADR 0005 §26): x0, y0, x1, y1 per piece (grid coordinates) */
  lines: Float32Array
  /** The surface of the fresh water with the preview DEM of the same Preview (water/level.ts); missing when that DEM did not come */
  level?: PackedWaterLevel
  stats: {
    zoom: number
    tiles: number
    fromCache: number
    /** Tiles that could not be fetched; their area is marked unknown */
    missingTiles: number
    /** Centerline points of thin water */
    thinPoints: number
    /** Waterway line segments */
    lineSegments: number
    /** distance: until the workers' fields were in, the thin water and the terrain meanwhile included */
    ms: { total: number, fetch: number, rasterize: number, distance: number, thin: number, level?: number }
  }
}

/** Where the tiles of a water source come from for one Preview or DL: the source, its tile URL and the cache id */
export interface WaterTiles {
  source: VectorWaterSource
  /** Sets the zoom (core/grid/waterZoom.ts) */
  detail: WaterDetail
  url: (z: number, x: number, y: number) => string
  /** Id of the tiles in the vector cache: the source, and the version of a TileJSON source (no key) */
  cacheId: string
}
