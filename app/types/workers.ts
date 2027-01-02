// What each worker offers through Comlink (ADR 0010, ADR 0012): the worker implements it, its client calls it through
// Comlink.Remote. Results named "transferred" are moved to the caller, not copied
import type { ChunkTask, DownloadJob, DownloadProgress, DownloadResult } from './dl'
import type { ErosionGrid, ErosionParams, ErosionPhase } from './effects'
import type {
  BathymetryRequest,
  BathymetryResult,
  LandCoverMosaic,
  LandCoverRequest,
  LandCoverResult,
  PreviewDemProgress,
  PreviewDemRequest,
  PreviewDemResult,
  SeabedDetailRequest,
  SeabedDetailResult,
  TileCount,
  WaterRequest,
  WaterResult,
} from './fetch'
import type { MapImageJob, MapImageProgress, MapImageResult, TileRequest } from './mapImage'
import type { OsmJob, OsmProgress, OsmResult } from './osm'
import type { DemEncoding, ImageFormat } from './sources'
import type { RasterSize, SampleGrid } from './grid'
import type { UpsampleBlock } from '~/core/grid/resampleWasm'
import type { PackedWaterLevel, WaterFields, WaterLevelFields, WaterLevelInput, WaterLevelRows, WaterLevelSetup, WaterLook } from './water'

/** Tile decoding (one of the coordinator's decode workers) */
export interface DecodeWorkerApi {
  /** One tile image into elevations (m), transferred */
  decode(bytes: ArrayBuffer, options: { format: ImageFormat, encoding: DemEncoding }): Promise<Float32Array>
}

/** The coordinator of the fetching, the Preview layers and the DL (ADR 0012) */
export interface FetchCoordinatorWorkerApi {
  /** Stops what runs: the fetching, the chunks of a DL */
  cancel(): void
  buildPreviewDem(
    request: PreviewDemRequest,
    onProgress?: (p: PreviewDemProgress) => void,
    onInterim?: (r: PreviewDemResult) => void,
  ): Promise<PreviewDemResult>
  buildWater(request: WaterRequest, onTiles?: (c: TileCount) => void): Promise<WaterResult>
  buildBathymetry(request: BathymetryRequest, onTiles?: (c: TileCount) => void): Promise<BathymetryResult>
  buildLandCover(request: LandCoverRequest): Promise<LandCoverResult>
  buildSeabedDetail(request: SeabedDetailRequest): Promise<SeabedDetailResult>
  download(job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult>
  /** Changes the size of the archive tile cache (archiveCache.ts): now, or when the running DL ends */
  limitArchiveCache(bytes: number): Promise<void>
  dispose(): void
}

/** One chunk of a DL (ADR 0009) */
export interface DlChunkWorkerApi {
  process(task: ChunkTask, onStep?: (step: string, done?: number) => void): Promise<{ ms: number }>
}

/** The Erosion stage of the preview (ADR 0021) */
export interface ErosionWorkerApi {
  /** The change of height (m) per sample, transferred */
  erode(
    input: Float32Array,
    reference: Float32Array,
    grid: ErosionGrid,
    params: ErosionParams,
    mask: Uint8Array | null,
    onProgress?: (phase: ErosionPhase, done: number, total: number) => void,
  ): Promise<{ delta: Float32Array, ms: number }>
  cancel(): void
}

/** The surface of the fresh water for changed settings (core/water/level.ts): begin, the rows in order, finish */
export interface WaterLevelWorkerApi {
  begin(setup: WaterLevelSetup): Promise<void>
  add(rows: WaterLevelRows): void
  /** Transferred */
  finish(): Promise<PackedWaterLevel>
  /** All of it at once, for a new Preview. The input comes back transferred, but for the heights */
  whole(input: WaterLevelInput, grid: SampleGrid): Promise<{ level: PackedWaterLevel, input: Omit<WaterLevelInput, 'heights'> }>
  /** The surface alone, for a DL. Transferred */
  plain(input: WaterLevelInput, grid: SampleGrid): Promise<Pick<WaterLevelFields, 'level' | 'path' | 'half'>>
}

/** One part of a Preview beside the others (core/fetch/previewParts.ts). The results are transferred */
export interface PreviewPartWorkerApi {
  /** Starts the Wasm module ahead of the first block */
  warm(): Promise<void>
  /** One block of the terrain (upsampleBlock) */
  terrain(block: UpsampleBlock): Float32Array | Promise<Float32Array>
  field(name: keyof WaterFields, mask: Uint8Array, size: RasterSize, spacing: number, segments: Float32Array): Promise<Float32Array>
  look(shape: Float32Array, half: Float32Array, sea: Uint8Array, size: RasterSize, spacing: number): WaterLook
  landCover(mosaic: LandCoverMosaic, grid: SampleGrid, heights?: Float32Array): Pick<LandCoverResult, 'data' | 'wet' | 'aridity'>
}

/** Map images (ADR 0016). `render`: the sections drawn on the main thread (OpenFreeMap) */
export interface MapImageWorkerApi {
  make(job: MapImageJob, onProgress?: (p: MapImageProgress) => void, render?: (t: TileRequest) => Promise<ImageBitmap>): Promise<MapImageResult>
  cancel(): void
}

/** OSM data (ADR 0016) */
export interface OsmWorkerApi {
  make(job: OsmJob, onProgress?: (p: OsmProgress) => void): Promise<OsmResult>
  cancel(): void
}
