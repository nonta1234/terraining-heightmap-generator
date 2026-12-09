import * as Comlink from 'comlink'
import { VectorTile } from 'mapbox-vector-tile'
import DecodeWorker from '~/core/workers/decodeWorker.ts?worker'
import type { DecodeWorkerType } from '~/core/workers/decodeWorker'
import { getSource, getSourceKey, waterVectorSource, type AvailableSourceId } from '~/core/sources/definitions'
import type { RasterDemSource, SourceKeys } from '~/core/sources/types'
import { createProxyGrid, gridToWorld, requiredZoom, WORLD_TILE_SIZE, type ProxyGrid, type ProxyGridInput } from '~/core/proxy/grid'
import { fillMissing, writeFromParent, writeTile, type Mosaic } from '~/core/proxy/resample'
import { resampleToGridWasm, seabedOnGrid, subdivideMosaicWasm } from '~/core/proxy/resampleWasm'
import { GBS_PLAN_MARGIN_PX, type GbsParams } from '~/core/proxy/gbs'
import { planTiles } from '~/core/fetch/plan'
import { AuthError, CancelledError, FetchScheduler, sleep, type FetchOutcome, type SchedulerStats, type SourceTally } from '~/core/fetch/scheduler'
import { TileCache } from '~/core/fetch/tileCache'
import { acceptWaterway, classifyWater, WaterRasterizer, type WaterFeature, type WaterwayClass } from '~/core/water/rasterize'
import { WaterMeshBuilder, type WaterMesh } from '~/core/water/polygons'
import { buildWaterFields, type WaterFields } from '~/core/water/distance'
import { buildWaterFieldsWasm } from '~/core/water/distanceWasm'
import { buildLineDistance, buildThinWater } from '~/core/water/thin'
import initPipeline from '~~/wasm/pipeline_lib/pkg'
import initPng, { PngStream } from '~~/wasm/png_lib/pkg'
import { chunkGrid } from '~/core/proxy/grid'
import { axisWeight, blendSamples, planChunks, storedRange, type Chunk } from '~/core/dl/plan'
import { encodeRow, encodeTransform, type EncodeSettings } from '~/core/dl/encode'
import { clearDlDir, openAppender, openDlDir, openOutDir, readFloats } from '~/core/dl/opfs'
import type { ChunkEffects } from '~/core/dl/stages'
import { chunkTaskBuffers, type ChunkTask } from '~/core/dl/chunkTask'
import { CS2_RING_M, composeWorldRow, playableGrid, playableMeans, ringWorldPixels } from '~/core/dl/cs2'
import { dlPaddingMeters } from '~/core/dl/padding'
import { chunkBytes, deviceMemoryGb, memoryBudget, parallelChunks } from '~/core/dl/budget'
import DlChunkWorker from '~/core/workers/dlChunkWorker.ts?worker'
import type { DlChunkWorkerType } from '~/core/workers/dlChunkWorker'
import type { ErosionParams } from '~/core/effects/erosion'
import { coarseCorrection, type DepthPoint } from '~/core/water/depthCorrection'
import { buildSeabedDetail, detailGrid, mosaicRelief, seabedDetailActive, seabedDetailNeed, type SeabedDetailFields, type SeabedDetailNeed, type SeabedDetailWeights } from '~/core/water/seabedDetail'
import { profileTable, type WaterProfile } from '~/core/water/profile'

export interface ProxyRequest {
  grid: ProxyGridInput
  sourceId: AvailableSourceId
  keys: SourceKeys
  /** GBS Oversampling (ADR 0011); steps 0 or absent = Off */
  oversampling?: GbsParams
}

export interface ProxyProgress {
  phase: 'fetching' | 'refetching' | 'assembling' | 'done'
  done: number
  total: number
}

export interface ProxyStats {
  /** Fetched zoom */
  zoom: number
  /** Zoom of the resampled mosaic: above `zoom` when GBS Oversampling subdivided it */
  targetZoom: number
  tiles: number
  fromCache: number
  /** Tiles with no data, filled from the parent zoom */
  fromParent: number
  /** Tiles still missing after delayed refetch, filled from the surroundings */
  missingTiles: number
  filledPixels: number
  scheduler: SchedulerStats
  /** decode: sum of decode durations of this build (decode workers run in parallel) */
  ms: { total: number, fetchDecode: number, resample: number, decode: number }
}

export interface ProxyResult {
  grid: ProxyGrid
  data: Float32Array
  /** True while transient failures are being refetched; a final result follows */
  interim: boolean
  stats: ProxyStats
}

export interface WaterRequest {
  grid: ProxyGridInput
  keys: SourceKeys
  /** Waterway classes collected as water lines (ADR 0005 §26) */
  lineClasses: WaterwayClass[]
  /** Development: also build the fields with the TS reference and compare (time, differing samples) */
  compareTs?: boolean
}

export interface WaterResult extends WaterFields {
  grid: ProxyGrid
  /** Water type mask (bit0 ocean, bit1 fresh water, bit2 unknown; ADR 0005 §20) */
  mask: Uint8Array
  /** Water polygons as triangles for the semi-transparent water surface (display only) */
  mesh: WaterMesh
  /** Water narrower than the grid (ADR 0005 §25): distance to the centerline point and its half width (m) */
  thinDist: Float32Array
  thinHalf: Float32Array
  /** Water lines (ADR 0005 §26): distance to the nearest waterway segment (m) */
  lineDist: Float32Array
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
    /** compareTs: TS reference time and samples whose bits differ from the Wasm fields (all four fields) */
    compare?: { tsMs: number, differing: number, segments: number }
    ms: { total: number, fetch: number, rasterize: number, distance: number, thin: number, mesh: number }
  }
}

export interface BathymetryRequest {
  grid: ProxyGridInput
  keys: SourceKeys
}

export interface BathymetryResult {
  grid: ProxyGrid
  /** Seabed height B (m, ≤ 0) on the proxy grid, B-spline upsampled (ADR 0006) */
  data: Float32Array
  stats: {
    zoom: number
    tiles: number
    fromCache: number
    fromParent: number
    missingTiles: number
    /** Source pixels per proxy pixel (< 1: upsampling) */
    scale: number
    ms: { total: number, fetchDecode: number, resample: number }
  }
}

export interface SeabedDetailRequest {
  /** The map range (the detail grid covers it whatever the preview resolution) */
  area: Pick<ProxyGridInput, 'lng' | 'lat' | 'sizeKm' | 'angle'>
  keys: SourceKeys
  /** Fields to build (the items that are not None) */
  need: SeabedDetailNeed
}

export interface SeabedDetailResult {
  /** Gullies and noise fields on a size² vertex grid over the map range (seabedDetail.ts) */
  fields: SeabedDetailFields
  size: number
  ms: number
}

/** Water stage settings of a DL (WaterStageParams of the preview plus its options) */
export interface DownloadWater {
  depthOcean: number
  depthFresh: number
  ocean: WaterProfile
  fresh: WaterProfile
  landOffset: number
  useBathymetry: boolean
  thinWater: boolean
  waterLines: boolean
  lineWidth: number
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
  grid: ProxyGridInput
  sourceId: AvailableSourceId
  keys: SourceKeys
  lineClasses: WaterwayClass[]
  /** Largest chunk core side (samples) */
  maxChunk: number
  /** Chunks in flight; 0 = from the memory budget and the cores */
  parallel: number
  effects: ChunkEffects
  /** null: no erosion */
  erosion: ErosionParams | null
  /** GBS Oversampling (ADR 0011); steps 0 = Off */
  oversampling: GbsParams
  /** null: water stages off */
  water: DownloadWater | null
  format: 'raw' | 'png'
  /** PNG only: zlib level (lossless either way; Fast is several times quicker, Best gives smaller files) */
  pngCompression: 'fast' | 'best'
  encode: EncodeSettings
  /** CS2: `grid` is the world map; the playable map (central quarter, 4 × finer) is made too and put into it */
  cs2: boolean
  /** Phone or tablet (useMobileOrTablet on the page): the memory assumption when the browser does not tell */
  mobile: boolean
  /** Development: the first attempt of chunk 0 fails as if its worker crashed (checks the retry) */
  simulateFailure?: boolean
}

export interface DownloadProgress {
  phase: 'chunks' | 'assembling' | 'encoding' | 'done'
  /** Output being made ('heightmap', 'playable map', 'world map') */
  output: string
  cols: number
  /** State per chunk, row by row */
  chunks: ('waiting' | 'fetching' | 'processing' | 'retrying' | 'done' | 'retried')[]
  /** Step of the running chunk */
  step: string
}

/** One output grid of a DL (pass 1) */
export interface DownloadOutputStats {
  output: string
  n: number
  spacing: number
  chunks: number
  core: number
  padding: number
  /** DEM zoom: required by the output, and fetched (lower by the oversampling steps) */
  zoom: { target: number, fetched: number }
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
  sourceId: AvailableSourceId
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

/** Vector tiles: DEM zoom + 1 for less generalized shorelines (same as Ver2 `waterside` default) */
const WATER_ZOOM_OFFSET = 1
/** DL pass 2 and encoding: samples per band (64 MB of f32) */
const BAND_SAMPLES = 16 * 1024 * 1024
/** DL: attempts after the first for a failed chunk (ADR 0013) */
const MAX_CHUNK_RETRIES = 2
const VECTOR_CACHE_BYTES = 64 * 1024 * 1024

// Delayed refetch of transient failures (ADR 0012 §6, user decision 2026-12-03)
const REFETCH_DELAYS_MS = [5_000, 10_000]
const CACHE_BYTES = 256 * 1024 * 1024

type DecoderSlot = { remote: Comlink.Remote<DecodeWorkerType>, worker: Worker }

class FetchCoordinatorWorker {
  private decoders: DecoderSlot[] = []
  private nextDecoder = 0
  private scheduler = new FetchScheduler()
  private cache = new TileCache(CACHE_BYTES)
  private vectorCache = new TileCache<Uint8Array>(VECTOR_CACHE_BYTES)
  private generation = 0

  private ensureDecoders() {
    if (this.decoders.length > 0) return
    const count = Math.min(Math.max((navigator.hardwareConcurrency || 4) - 2, 1), 3)
    for (let i = 0; i < count; i++) {
      const worker = new DecodeWorker()
      this.decoders.push({ remote: Comlink.wrap<DecodeWorkerType>(worker), worker })
    }
  }

  private decode(bytes: ArrayBuffer, source: RasterDemSource) {
    this.ensureDecoders()
    const slot = this.decoders[this.nextDecoder % this.decoders.length]!
    this.nextDecoder = (this.nextDecoder + 1) % this.decoders.length
    return slot.remote.decode(Comlink.transfer(bytes, [bytes]), { format: source.format, encoding: source.encoding })
  }

  /** Chunk workers of the running DL */
  private chunkWorkers: { remote: Comlink.Remote<DlChunkWorkerType>, worker: Worker, crashed: Promise<never> }[] = []
  /** Rejects the waits on the chunk workers of the running DL (a terminated worker never answers) */
  private abortDl?: (error: Error) => void

  private stopChunkWorkers() {
    for (const w of this.chunkWorkers) {
      w.remote[Comlink.releaseProxy]()
      w.worker.terminate()
    }
    this.chunkWorkers = []
  }

  /** Raster tiles being fetched and decoded, shared by concurrent requests of the same tile (DL chunks overlap) */
  private tileLoads = new Map<string, Promise<{ tile?: Float32Array, status: FetchOutcome['status'], decodeMs: number }>>()

  /**
   * Fetch and decode one raster tile once, however many callers ask for it at the same time. The scheduler shares the
   * response bytes of concurrent requests, and decode() transfers them, so the decode must be shared too
   */
  private loadRasterTile(source: RasterDemSource, k: string, url: string) {
    let load = this.tileLoads.get(k)
    if (!load) {
      load = (async () => {
        const outcome = await this.scheduler.fetch(source.id, source.concurrency, k, url)
        if (outcome.status !== 'ok') return { status: outcome.status, decodeMs: 0 }
        const t = performance.now()
        const tile = await this.decode(outcome.bytes, source)
        this.cache.set(k, tile)
        return { tile, status: 'ok' as const, decodeMs: performance.now() - t }
      })().finally(() => this.tileLoads.delete(k))
      this.tileLoads.set(k, load)
    }
    return load
  }

  /** Drop the queue and abort running requests (Preview pressed again, range changed); stops a running DL */
  public cancel() {
    this.generation++
    this.scheduler.cancel()
    this.stopChunkWorkers()
    this.abortDl?.(new CancelledError())
  }

  /** A check that throws CancelledError once cancel() or a new buildProxy has run */
  private canceller() {
    const generation = this.generation
    return () => {
      if (generation !== this.generation) throw new CancelledError()
    }
  }

  public async buildProxy(
    request: ProxyRequest,
    onProgress?: (p: ProxyProgress) => void,
    onInterim?: (r: ProxyResult) => void,
  ): Promise<ProxyResult> {
    this.cancel()
    const check = this.canceller()
    const grid = createProxyGrid(request.grid)
    const gbs = request.oversampling
    let fetchZoom: number | undefined
    if (gbs && gbs.steps > 0) {
      // Fetch at the DL's zoom (n below the output's) and subdivide up to the preview's zoom only: GBS levels depend
      // on the world position alone, so the preview shows the level the DL passes through (ADR 0011)
      const source = getSource(request.sourceId)
      const output = createProxyGrid({ ...request.grid, previewResolution: request.grid.outputResolution })
      const dlFetch = requiredZoom(output, source.maxZoom, source.minZoom) - gbs.steps
      fetchZoom = Math.max(Math.min(requiredZoom(grid, source.maxZoom, source.minZoom), dlFetch), source.minZoom)
    }
    const result = await this.assembleDem(grid, request.sourceId, request.keys, check, { onProgress, onInterim, fetchZoom, gbs })
    return Comlink.transfer(result, [result.data.buffer])
  }

  /** Wasm modules of this worker (resample, DL stages are in the chunk workers) */
  private wasmReady?: Promise<unknown>
  private initWasm() {
    this.wasmReady ??= Promise.all([initPipeline(), initPng()])
    return this.wasmReady
  }

  /**
   * DEM on any proxy grid (preview or DL chunk): fetch, decode, delayed refetch of transient failures, resample.
   * keepMosaic: return the filled mosaic instead of resampling (`data` is empty); a DL chunk worker resamples.
   * fetchZoom: fetch at this zoom (≤ the required one) for GBS Oversampling (ADR 0011), with the plan widened by the
   * pixels the subdivision consumes. Without keepMosaic the mosaic is subdivided with `gbs` up to the required zoom
   * before resampling; with keepMosaic the chunk worker does it. `stats.zoom` is the fetched zoom
   */
  private async assembleDem(
    grid: ProxyGrid,
    sourceId: AvailableSourceId,
    keys: SourceKeys,
    check: () => void,
    opts: {
      onProgress?: (p: ProxyProgress) => void
      onInterim?: (r: ProxyResult) => void
      keepMosaic?: boolean
      fetchZoom?: number
      gbs?: GbsParams
    } = {},
  ): Promise<ProxyResult & { mosaic?: Mosaic }> {
    const { onProgress, onInterim, keepMosaic = false, gbs } = opts
    await this.initWasm()
    const t0 = performance.now()
    const statsAtStart = this.scheduler.getStats()
    let decodeMs = 0
    this.ensureDecoders()

    const source = getSource(sourceId)
    const key = getSourceKey(source, keys)
    const targetZoom = requiredZoom(grid, source.maxZoom, source.minZoom)
    const zoom = Math.min(opts.fetchZoom ?? targetZoom, targetZoom)
    const plan = planTiles(grid, zoom, source.tileSize, zoom < targetZoom ? GBS_PLAN_MARGIN_PX : 0)
    const ts = source.tileSize
    const cols = plan.tileX1 - plan.tileX0 + 1
    const rows = plan.tileY1 - plan.tileY0 + 1
    const mosaic: Mosaic = {
      data: new Float32Array(cols * ts * rows * ts).fill(Number.NaN),
      width: cols * ts,
      height: rows * ts,
      originX: plan.tileX0 * ts,
      originY: plan.tileY0 * ts,
      zoom,
      shift: source.levelShift?.(zoom) ?? 0,
    }

    const total = plan.tiles.length
    let done = 0
    let fromCache = 0
    let fromParent = 0
    const report = (phase: ProxyProgress['phase']) => onProgress?.({ phase, done, total })
    report('fetching')

    const cacheKey = (z: number, x: number, y: number) => `${source.id}/${z}/${x}/${y}`

    const getTile = async (z: number, x: number, y: number): Promise<{ tile?: Float32Array, outcome: FetchOutcome['status'] }> => {
      const k = cacheKey(z, x, y)
      const cached = this.cache.get(k)
      if (cached) return { tile: cached, outcome: 'ok' }
      const loaded = await this.loadRasterTile(source, k, source.url(z, x, y, key))
      check()
      decodeMs += loaded.decodeMs
      return { tile: loaded.tile, outcome: loaded.status }
    }

    type PlannedTile = (typeof plan.tiles)[number]
    const transient: PlannedTile[] = []

    const loadOne = async (t: PlannedTile) => {
      const wasCached = this.cache.get(cacheKey(t.z, t.x, t.y)) !== undefined
      const { tile, outcome } = await getTile(t.z, t.x, t.y)
      if (tile) {
        writeTile(mosaic, tile, ts, t.col, t.row)
        if (wasCached) fromCache++
      } else if (outcome === 'nodata') {
        // No data at this zoom: use the parent tile of the same source (ADR 0018 §2)
        if (t.z > source.minZoom) {
          const parent = await getTile(t.z - 1, t.x >> 1, t.y >> 1)
          if (parent.tile) {
            writeFromParent(mosaic, parent.tile, ts, t.x, t.y, t.col, t.row)
            fromParent++
          }
        }
      } else {
        transient.push(t)
        return
      }
      done++
      report('fetching')
    }

    const tFetch = performance.now()
    try {
      await Promise.all(plan.tiles.map(loadOne))

      const finish = (interim: boolean): ProxyResult & { mosaic?: Mosaic } => {
        const work = new Float32Array(mosaic.data) // keep the mosaic intact for later refetch
        const filledPixels = fillMissing(work, mosaic.width, mosaic.height)
        const tResample = performance.now()
        const filled = { ...mosaic, data: work }
        const data = keepMosaic && !interim
          ? new Float32Array(0)
          : resampleToGridWasm(gbs && zoom < targetZoom ? subdivideMosaicWasm(filled, targetZoom - zoom, gbs) : filled, grid)
        const now = performance.now()
        return {
          grid,
          data,
          ...(keepMosaic && !interim ? { mosaic: filled } : {}),
          interim,
          stats: {
            zoom,
            targetZoom,
            tiles: total,
            fromCache,
            fromParent,
            missingTiles: transient.length,
            filledPixels,
            scheduler: statsSince(statsAtStart, this.scheduler.getStats()),
            ms: { total: now - t0, fetchDecode: tResample - tFetch, resample: now - tResample, decode: decodeMs },
          },
        }
      }

      // Refetch transient failures after a delay; show an interim proxy meanwhile
      for (const delay of REFETCH_DELAYS_MS) {
        if (transient.length === 0) break
        report('assembling')
        if (onInterim) {
          const interim = finish(true)
          onInterim(Comlink.transfer(interim, [interim.data.buffer]))
        }
        report('refetching')
        await sleep(delay)
        check()
        const retry = transient.splice(0)
        await Promise.all(retry.map(loadOne))
      }

      report('assembling')
      const result = finish(false)
      report('done')
      return result
    } catch (error) {
      if (error instanceof AuthError || error instanceof CancelledError) {
        this.scheduler.cancel()
      }
      throw error
    }
  }

  /**
   * Water type mask and distance fields on the proxy grid (ADR 0005 §17 steps 1-4).
   * Call right after buildProxy; it does not cancel the running build, and buildProxy / cancel cancel it.
   */
  public async buildWater(request: WaterRequest): Promise<WaterResult> {
    const result = await this.assembleWater(createProxyGrid(request.grid), request.keys, request.lineClasses, this.canceller(), request.compareTs)
    return Comlink.transfer(result, waterBuffers(result))
  }

  /** Water mask and distance fields on any proxy grid */
  private async assembleWater(grid: ProxyGrid, keys: SourceKeys, lineClasses: WaterwayClass[], check: () => void, compareTs = false): Promise<WaterResult> {
    await this.initWasm()
    const t0 = performance.now()
    const r = await this.rasterizeWater(grid, keys, lineClasses, check, true)
    const tFields = performance.now()
    const { mask, segments, freshShore, lines } = r.raster
    const { rasterizeMs, ...counts } = r.stats
    const fields = buildWaterFieldsWasm(mask, grid.side, grid.spacing, segments)
    check()
    const tDistance = performance.now()
    let compare: WaterResult['stats']['compare']
    if (compareTs) {
      const tc = performance.now()
      const ts = buildWaterFields(mask, grid.side, grid.spacing, segments)
      const tsMs = performance.now() - tc
      let differing = 0
      for (const k of ['sdf', 'toOcean', 'toFresh', 'estuary'] as const) {
        for (let i = 0; i < mask.length; i++) if (!Object.is(ts[k][i], fields[k][i])) differing++
      }
      compare = { tsMs, differing, segments: segments.length / 4 }
    }
    const tThin = performance.now() // after the comparison, so that it is not counted as thin water
    const thin = buildThinWater(freshShore, grid.side, grid.spacing)
    const lineDist = buildLineDistance(lines, grid.side, grid.spacing)
    check()
    const tMesh = performance.now()
    const mesh = r.meshBuilder!.finish()
    const now = performance.now()
    return {
      grid,
      mask,
      mesh,
      ...fields,
      thinDist: thin.thinDist,
      thinHalf: thin.thinHalf,
      lineDist,
      stats: {
        ...counts,
        thinPoints: thin.points,
        compare,
        ms: { total: now - t0, fetch: tFields - t0 - rasterizeMs, rasterize: rasterizeMs, distance: tDistance - tFields, thin: tMesh - tThin, mesh: now - tMesh },
      },
    }
  }

  /**
   * Water vector tiles of a proxy grid rasterized (mask, shoreline segments, fresh shores, waterway lines), and the
   * water surface mesh when `mesh` (preview only). The distance fields are built from this by the caller: on this
   * thread for the preview (assembleWater), in the chunk workers for a DL (they are the heavy part)
   */
  private async rasterizeWater(grid: ProxyGrid, keys: SourceKeys, lineClasses: WaterwayClass[], check: () => void, mesh: boolean) {
    const source = waterVectorSource
    const key = getSourceKey(source, keys)
    const zoom = Math.min(requiredZoom(grid, source.maxZoom, source.minZoom) + WATER_ZOOM_OFFSET, source.maxZoom)
    const plan = planTiles(grid, zoom, WORLD_TILE_SIZE)
    const rasterizer = new WaterRasterizer(grid, zoom)
    const meshBuilder = mesh ? new WaterMeshBuilder(rasterizer.toGrid) : null
    let fromCache = 0
    let missingTiles = 0
    let rasterizeMs = 0

    try {
      await Promise.all(plan.tiles.map(async (t) => {
        const k = `${source.id}/${t.z}/${t.x}/${t.y}`
        let bytes = this.vectorCache.get(k)
        if (bytes) {
          fromCache++
        } else {
          const outcome = await this.scheduler.fetch(source.id, source.concurrency, k, source.url(t.z, t.x, t.y, key))
          check()
          if (outcome.status === 'transient') {
            missingTiles++
            rasterizer.markUnknown(plan.tileX0 + t.col, t.y)
            return
          }
          bytes = outcome.status === 'ok' ? new Uint8Array(outcome.bytes) : new Uint8Array(0)
          this.vectorCache.set(k, bytes)
        }
        if (bytes.byteLength === 0) return // no features: land
        const tr = performance.now()
        const tile = new VectorTile(bytes)
        const layer = tile.layers.water
        if (layer) {
          const features: WaterFeature[] = []
          for (let i = 0; i < layer.length; i++) {
            const f = layer.feature(i)
            if (f.type !== 3) continue // polygons only
            const properties = f.properties as Record<string, unknown>
            features.push({ properties, rings: f.loadGeometry() })
            const bit = classifyWater(properties)
            if (bit && meshBuilder) {
              for (const polygon of f.asPolygons() ?? []) meshBuilder?.addPolygon(plan.tileX0 + t.col, t.y, layer.extent, polygon, bit)
            }
          }
          // Unwrapped tile x so that geometry lands on the right side of the antimeridian
          rasterizer.addTile(plan.tileX0 + t.col, t.y, layer.extent, features)
        }
        const ways = tile.layers.waterway
        if (ways && lineClasses.length > 0) {
          const lines: { x: number, y: number }[][] = []
          for (let i = 0; i < ways.length; i++) {
            const f = ways.feature(i)
            if (f.type !== 2 || !acceptWaterway(f.properties as Record<string, unknown>, lineClasses)) continue
            lines.push(...f.loadGeometry())
          }
          rasterizer.addWaterways(plan.tileX0 + t.col, t.y, ways.extent, lines)
        }
        rasterizeMs += performance.now() - tr
      }))
      const raster = rasterizer.finish()
      return {
        raster,
        meshBuilder,
        stats: { lineSegments: raster.lines.length / 4, zoom, tiles: plan.tiles.length, fromCache, missingTiles, rasterizeMs },
      }
    } catch (error) {
      if (error instanceof AuthError) this.scheduler.cancel()
      throw error
    }
  }

  /**
   * Seabed of the proxy range from MapTiler Ocean (max zoom 7), B-spline upsampled to the proxy grid and limited
   * to ≤ 0 m (ADR 0006 §1 / §2). Call right after buildProxy; it does not cancel the running build.
   * Missing tiles are filled from the surroundings (no delayed refetch; test).
   */
  public async buildBathymetry(request: BathymetryRequest): Promise<BathymetryResult> {
    const result = await this.assembleBathymetry(createProxyGrid(request.grid), request.keys, this.canceller())
    return Comlink.transfer(result, [result.data.buffer])
  }

  /**
   * Seabed detail field of a map range (ADR 0006 §2): built once on its own grid and shared by the preview and the
   * DL chunks, which upsample it. Call after buildBathymetry (the tiles are then mostly in the cache)
   */
  public async buildSeabedDetail(request: SeabedDetailRequest): Promise<SeabedDetailResult> {
    const t0 = performance.now()
    const r = await this.seabedDetailOf(request.area, request.keys, this.canceller(), request.need)
    const result = { ...r, ms: performance.now() - t0 }
    return Comlink.transfer(result, [result.fields.gullies, result.fields.noise].filter(f => !!f).map(f => f.buffer))
  }

  private async seabedDetailOf(area: SeabedDetailRequest['area'], keys: SourceKeys, check: () => void, need: SeabedDetailNeed) {
    const g = detailGrid(area)
    const b = await this.assembleBathymetry(g, keys, check, true)
    const mosaic = b.mosaic!
    const base = resampleToGridWasm(mosaic, g, 'b-spline')
    // The relief feeds the gullies only
    const relief = need.gullies ? resampleToGridWasm(mosaicRelief(mosaic), g, 'b-spline') : null
    check()
    const fields = buildSeabedDetail(base, relief, g, need)
    check()
    return { fields, size: g.n }
  }

  /** Seabed on any proxy grid. With `keepMosaic` the filled mosaic is returned instead (`data` is empty) */
  private async assembleBathymetry(grid: ProxyGrid, keys: SourceKeys, check: () => void, keepMosaic = false): Promise<BathymetryResult & { mosaic?: Mosaic }> {
    await this.initWasm()
    const t0 = performance.now()
    this.ensureDecoders()
    const source = getSource('maptiler-ocean')
    const key = getSourceKey(source, keys)
    const zoom = requiredZoom(grid, source.maxZoom, source.minZoom)
    const plan = planTiles(grid, zoom, source.tileSize)
    const ts = source.tileSize
    const cols = plan.tileX1 - plan.tileX0 + 1
    const rows = plan.tileY1 - plan.tileY0 + 1
    const mosaic: Mosaic = {
      data: new Float32Array(cols * ts * rows * ts).fill(Number.NaN),
      width: cols * ts,
      height: rows * ts,
      originX: plan.tileX0 * ts,
      originY: plan.tileY0 * ts,
      zoom,
      shift: source.levelShift?.(zoom) ?? 0,
    }
    let fromCache = 0
    let fromParent = 0
    let missingTiles = 0

    const getTile = async (z: number, x: number, y: number): Promise<{ tile?: Float32Array, status: FetchOutcome['status'] }> => {
      const k = `${source.id}/${z}/${x}/${y}`
      const cached = this.cache.get(k)
      if (cached) {
        fromCache++
        return { tile: cached, status: 'ok' }
      }
      const loaded = await this.loadRasterTile(source, k, source.url(z, x, y, key))
      check()
      return { tile: loaded.tile, status: loaded.status }
    }

    try {
      await Promise.all(plan.tiles.map(async (t) => {
        const { tile, status } = await getTile(t.z, t.x, t.y)
        if (tile) {
          writeTile(mosaic, tile, ts, t.col, t.row)
          return
        }
        if (status === 'nodata' && t.z > source.minZoom) {
          const parent = await getTile(t.z - 1, t.x >> 1, t.y >> 1)
          if (parent.tile) {
            writeFromParent(mosaic, parent.tile, ts, t.x, t.y, t.col, t.row)
            fromParent++
            return
          }
        }
        missingTiles++
      }))
      const tResample = performance.now()
      fillMissing(mosaic.data, mosaic.width, mosaic.height)
      const data = keepMosaic ? new Float32Array(0) : seabedOnGrid(mosaic, grid)
      check()
      const now = performance.now()
      const result: BathymetryResult & { mosaic?: Mosaic } = {
        grid,
        data,
        ...(keepMosaic ? { mosaic } : {}),
        stats: {
          zoom,
          tiles: plan.tiles.length,
          fromCache,
          fromParent,
          missingTiles,
          scale: gridToWorld(grid, zoom).scale,
          ms: { total: now - t0, fetchDecode: tResample - t0, resample: now - tResample },
        },
      }
      return result
    } catch (error) {
      if (error instanceof AuthError) this.scheduler.cancel()
      throw error
    }
  }

  /**
   * DL (ADR 0009 / 0013). Each output grid is made by renderOutput (chunks in parallel, seams blended) and assembled
   * band by band into an f32 image file in OPFS; CS2 makes the playable map first and puts its 4 × 4 means into the
   * world map rows. All outputs share one 16-bit scale, so the files are encoded (RAW or streamed PNG) after all
   * images are assembled. Memory stays at the chunks in flight plus one band. Cancelled by cancel() or a new buildProxy
   */
  public async download(job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult> {
    const check = this.canceller()
    const t0 = performance.now()
    await this.initWasm()
    await clearDlDir()
    const outDir = await openOutDir()
    const aborted = new Promise<never>((_, reject) => {
      this.abortDl = reject
    })
    aborted.catch(() => undefined)
    const paddingMeters = dlPaddingMeters(job)
    const world = createProxyGrid({ ...job.grid, previewResolution: job.grid.outputResolution, paddingMeters })
    this.scheduler.startTally()
    try {
      const dir = await openDlDir()
      const images: { name: string, file: string, n: number }[] = []
      const outputs: DownloadOutputStats[] = []
      let retries = 0
      let min = Infinity
      let max = -Infinity
      const range = (row: Float32Array) => {
        for (let i = 0; i < row.length; i++) {
          const v = row[i]!
          if (v < min) min = v
          if (v > max) max = v
        }
      }
      /** Output rows 0 … n − 1 go to the image file (after `edit`), with the elevation range */
      const imageSink = async (name: string, n: number, edit?: (row: Float32Array, y: number) => void) => {
        const file = `${name}.image.f32`
        images.push({ name, file, n })
        const out = await openAppender(dir, file)
        return {
          row(y: number, row: Float32Array) {
            if (y < 0 || y >= n) return
            edit?.(row, y)
            range(row)
            out.append(row)
          },
          close: () => out.close(),
        }
      }
      const render = async (output: string, grid: ProxyGrid, outer: number, sink: (y: number, row: Float32Array) => void) => {
        const o = await this.renderOutput(output, grid, outer, job, check, aborted, sink, onProgress)
        outputs.push(o.stats)
        retries += o.retries
      }

      let cs2Ring: number | undefined
      if (job.cs2) {
        // The ring beyond the playable edge must be complete as well: it is inside the padding, so add its width
        const playable = playableGrid(world, paddingMeters + CS2_RING_M)
        const ring = ringWorldPixels(world, playable)
        cs2Ring = ring
        const outer = 4 * ring
        const means = playableMeans(world.n, ring)
        const ps = await imageSink('heightmap', playable.n)
        try {
          // The ring rows feed the means only; the core rows also go to the image (outer samples cut off)
          await render('playable map', playable, outer, (y, row) => {
            means.addRow(y + outer, row)
            ps.row(y, row.subarray(outer, outer + playable.n))
          })
        } finally {
          ps.close()
        }
        const ws = await imageSink('worldmap', world.n, (row, y) => composeWorldRow(row, y, world.n, means, ring))
        try {
          await render('world map', world, 0, ws.row)
        } finally {
          ws.close()
        }
      } else {
        const hs = await imageSink('heightmap', world.n)
        try {
          await render('heightmap', world, 0, hs.row)
        } finally {
          hs.close()
        }
      }

      // 16 bit (big-endian) with one scale for all outputs (Ver2: min / max over the heightmap and the world map)
      const te = performance.now()
      const t = encodeTransform(job.encode, min, max)
      const files: DownloadResult['files'] = []
      for (const im of images) {
        const fileName = `${im.name}-v3-${im.n}.${job.format}`
        const rows = Math.max(1, Math.floor(BAND_SAMPLES / im.n))
        const out = await openAppender(outDir, fileName)
        const png = job.format === 'png' ? new PngStream(im.n, im.n, job.pngCompression === 'fast' ? 'Fast' : 'Best') : null
        try {
          for (let y0 = 0; y0 < im.n; y0 += rows) {
            check()
            onProgress?.({ phase: 'encoding', output: im.name, cols: 1, chunks: [], step: `${Math.round(100 * y0 / im.n)}%` })
            const h = Math.min(rows, im.n - y0)
            const heights = await readFloats(dir, im.file, y0 * im.n, h * im.n)
            const be = new Uint8Array(h * im.n * 2)
            encodeRow(heights, be, 0, t)
            out.append(png ? png.push(be) : be)
          }
          if (png) out.append(png.finish())
        } finally {
          png?.free()
          out.close()
        }
        files.push({ name: fileName, file: await out.file() })
      }
      const now = performance.now()
      onProgress?.({ phase: 'done', output: '', cols: 1, chunks: [], step: '' })
      const w = job.water
      const z = outputs[0]!.zoom
      return {
        files,
        sourceId: job.sourceId,
        min,
        max,
        outputs,
        cs2Ring,
        retries,
        paddingMeters,
        requests: this.scheduler.takeTally(),
        stages: [
          ...(z.target > z.fetched ? [`oversampling x${2 ** (z.target - z.fetched)}`] : []),
          ...(job.effects.blur.enabled && job.effects.blur.amount > 0 ? ['blur'] : []),
          ...(job.effects.sharpen.enabled && job.effects.sharpen.amount > 0 ? ['sharpen'] : []),
          ...(job.effects.noise.enabled && job.effects.noise.amplitude > 0 ? ['noise'] : []),
          ...(job.erosion?.hydraulic ? ['hydraulic'] : []),
          ...(job.erosion?.thermal ? ['thermal'] : []),
          ...(w ? ['water'] : []),
          ...(w?.depthPoints && w.depthPoints.some(p => p.depth !== 0) ? ['depth correction'] : []),
          ...(w?.useBathymetry && seabedDetailActive(w.seabedDetail) ? ['seabed detail'] : []),
        ],
        ms: { total: now - t0, encode: now - te },
      }
    } finally {
      // A failed chunk ends the DL: release the waits of the other workers before terminating them
      this.abortDl?.(new CancelledError())
      this.abortDl = undefined
      this.stopChunkWorkers()
      this.scheduler.takeTally()
      await clearDlDir()
    }
  }

  /**
   * Development (Safari check, ADR 0013 "確認すること"): what a DL needs from the browser, step by step — secure context,
   * OPFS and its sync access handle here and in a nested chunk worker, Wasm in the nested worker and how far its
   * memory grows, and writing / reading a large OPFS file (sizeMB, within the free quota)
   */
  public async envCheck(sizeMB: number, mobile: boolean) {
    const steps: { name: string, result: string }[] = []
    const step = async (name: string, fn: () => Promise<string> | string) => {
      try {
        steps.push({ name, result: await fn() })
      } catch (e) {
        steps.push({ name, result: `FAILED: ${(e as Error).message || String(e)}` })
      }
    }
    const nav = navigator as Navigator & { deviceMemory?: number }
    await step('browser', () => `secure context ${self.isSecureContext}, cores ${nav.hardwareConcurrency ?? '?'}, ${mobile ? 'phone / tablet' : 'desktop'}, deviceMemory ${nav.deviceMemory ?? `not given (assumed ${deviceMemoryGb(mobile)}`} GB${nav.deviceMemory ? '' : ')'}, DL budget ${Math.round(memoryBudget(mobile) / 1048576)} MB (16321 px chunk ${Math.round(chunkBytes(2173) / 1048576)} MB → parallel ${parallelChunks(2173, 64, 0, mobile)})`)
    let free = Infinity
    await step('storage', async () => {
      const e = await navigator.storage.estimate()
      free = (e.quota ?? 0) - (e.usage ?? 0)
      return `quota ${Math.round((e.quota ?? 0) / 1048576)} MB, used ${Math.round((e.usage ?? 0) / 1048576)} MB`
    })
    await step('OPFS sync access (coordinator)', async () => {
      const dir = await openDlDir()
      const file = await dir.getFileHandle('env-check.bin', { create: true })
      const handle = await file.createSyncAccessHandle()
      try {
        handle.write(new Uint8Array([1, 2, 3, 4]), { at: 0 })
        const size: unknown = handle.getSize()
        return typeof size === 'number' ? `ok (sync, ${size} bytes)` : `async API (getSize returned ${Object.prototype.toString.call(size)})`
      } finally {
        handle.close()
        await dir.removeEntry('env-check.bin').catch(() => undefined)
      }
    })
    await step('nested chunk worker', async () => {
      const w = this.startChunkWorker()
      try {
        const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no answer in 20 s')), 20_000))
        const r = await Promise.race([w.remote.envCheck(), w.crashed, timeout])
        return `started; Wasm ${r.wasm}; OPFS ${r.opfs}; Wasm memory grew to ${r.wasmMemoryMB} MB`
      } finally {
        w.remote[Comlink.releaseProxy]()
        w.worker.terminate()
      }
    })
    await step('large OPFS file', async () => {
      const mb = Math.max(Math.min(sizeMB, Math.floor((free * 0.8) / 1048576)), 16)
      const block = new Uint8Array(16 * 1048576)
      for (let i = 0; i < block.length; i++) block[i] = i & 255
      const dir = await openDlDir()
      const out = await openAppender(dir, 'env-check-large.bin')
      const tw = performance.now()
      try {
        for (let k = 0; k < mb / 16; k++) out.append(block)
      } finally {
        out.close()
      }
      const writeS = (performance.now() - tw) / 1000
      const tr = performance.now()
      let bad = 0
      for (const at of [0, Math.floor(mb / 2) * 1048576, (mb - 16) * 1048576]) {
        const f = await readFloats(dir, 'env-check-large.bin', at / 4, 1024)
        const bytes = new Uint8Array(f.buffer)
        for (let i = 0; i < bytes.length; i++) if (bytes[i] !== ((at + i) & 255)) bad++
      }
      const file = await (await dir.getFileHandle('env-check-large.bin')).getFile()
      const size = file.size
      await dir.removeEntry('env-check-large.bin')
      return `${mb} MB written in ${writeS.toFixed(1)} s (${(mb / writeS).toFixed(0)} MB/s), size ${Math.round(size / 1048576)} MB, read back ${bad === 0 ? 'ok' : `${bad} wrong bytes`} (${((performance.now() - tr) / 1000).toFixed(2)} s)`
    })
    await clearDlDir()
    return steps
  }

  /** A DL chunk worker; `crashed` rejects when the worker fails outside a call (e.g. out of memory) */
  private startChunkWorker() {
    const worker = new DlChunkWorker()
    const crashed = new Promise<never>((_, reject) => {
      worker.addEventListener('error', e => reject(new Error(`Chunk worker crashed: ${e.message || 'unknown error'}`)))
      worker.addEventListener('messageerror', () => reject(new Error('Chunk worker: message could not be read')))
    })
    crashed.catch(() => undefined)
    return { remote: Comlink.wrap<DlChunkWorkerType>(worker), worker, crashed }
  }

  /**
   * One output grid of a DL. Pass 1: chunks in parallel; this worker fetches each chunk (one scheduler keeps the API
   * limits) and a chunk worker resamples, runs stages 2–6 and writes its stored part to OPFS. A failed chunk is run
   * again on a new worker (MAX_CHUNK_RETRIES; not after an auth error or a cancel); the other chunks keep their files.
   * Pass 2: weighted sum of the chunks (crossfade at the seams; weight 1 on owned samples without it), band by band;
   * each row (y from −outer to n + outer − 1, side n + 2 × outer) is handed to `sink` in order, then reused
   */
  private async renderOutput(
    output: string,
    whole: ProxyGrid,
    outer: number,
    job: DownloadJob,
    check: () => void,
    aborted: Promise<never>,
    sink: (y: number, row: Float32Array) => void,
    onProgress?: (p: DownloadProgress) => void,
  ): Promise<{ stats: DownloadOutputStats, retries: number }> {
    const plan = planChunks(whole.n, job.maxChunk)
    const chunkSide = plan.core + 2 * whole.padding
    const parallel = parallelChunks(chunkSide, plan.chunks.length, job.parallel, job.mobile)
    const states: DownloadProgress['chunks'] = plan.chunks.map(() => 'waiting')
    const steps = new Map<number, string>()
    const report = (phase: DownloadProgress['phase'], step?: string) => onProgress?.({
      phase,
      output,
      cols: plan.cols,
      chunks: [...states],
      step: step ?? [...steps].map(([i, st]) => `#${i} ${st}`).join(', '),
    })
    const w = job.water
    const coarse = w?.depthPoints && w.depthPoints.some(p => p.depth !== 0) ? coarseCorrection(w.depthPoints) : null
    const table = w ? profileTable(w.ocean, w.fresh) : new Float32Array(0)
    const useBathymetry = !!w && w.useBathymetry
    // Seabed detail: one field over this output's range, upsampled by each chunk (no padding, no seams)
    const seabedDetail = useBathymetry && seabedDetailActive(w.seabedDetail)
      ? { ...(await this.seabedDetailOf(whole, job.keys, check, seabedDetailNeed(w.seabedDetail))), weights: w.seabedDetail }
      : null
    const n = whole.n
    const eroding = !!job.erosion && (job.erosion.hydraulic || job.erosion.thermal)
    const blend = eroding ? blendSamples(plan, whole.spacing, whole.padding) : 0
    const demSource = getSource(job.sourceId)
    const targetZoom = requiredZoom(whole, demSource.maxZoom, demSource.minZoom)
    const fetchedZoom = Math.max(targetZoom - job.oversampling.steps, demSource.minZoom)
    let fetchMs = 0
    let stagesMs = 0
    let retries = 0
    let rasterizeMs = 0
    const timeline: DownloadOutputStats['timeline'] = []
    const tp = performance.now()
    const sec = (t: number) => Math.round((t - tp) / 100) / 10

    const dir = await openDlDir()
    const prefix = output.replace(/\W+/g, '_')
    const name = (c: Chunk) => `${prefix}_${c.row}_${c.col}.f32`
    this.stopChunkWorkers()
    for (let i = 0; i < parallel; i++) this.chunkWorkers.push(this.startChunkWorker())
    let next = 0
    let failed = false

    // A chunk run again stays 'retrying' until it is done (its refetch is quick from the cache), then 'retried'
    const processChunk = async (slot: number, c: Chunk, attempt: number) => {
      if (attempt === 0) states[c.index] = 'fetching'
      report('chunks')
      const g = chunkGrid(whole, c.x.start, c.y.start, plan.core)
      const tf = performance.now()
      const [dem, water, bathymetry] = await Promise.all([
        this.assembleDem(g, job.sourceId, job.keys, check, { keepMosaic: true, fetchZoom: fetchedZoom }),
        this.rasterizeWater(g, job.keys, job.lineClasses, check, false),
        useBathymetry ? this.assembleBathymetry(g, job.keys, check, true) : null,
      ])
      check()
      const tProcess = performance.now()
      fetchMs += tProcess - tf
      rasterizeMs += water.stats.rasterizeMs
      if (attempt === 0) states[c.index] = 'processing'
      report('chunks')
      const task: ChunkTask = {
        chunk: c,
        grid: g,
        n,
        blend,
        outer,
        fileName: name(c),
        dem: dem.mosaic!,
        gbs: { ...job.oversampling, steps: targetZoom - dem.stats.zoom },
        bathymetry: bathymetry?.mosaic ?? null,
        water: water.raster,
        coarse,
        seabedDetail,
        settings: w
          ? {
              depthOcean: w.depthOcean,
              depthFresh: w.depthFresh,
              widthOcean: w.ocean.waterWidth,
              widthFresh: w.fresh.waterWidth,
              landWidthOcean: w.ocean.landWidth,
              landWidthFresh: w.fresh.landWidth,
              landOffset: w.landOffset,
              useBathymetry,
              thinWater: w.thinWater,
              waterLines: w.waterLines,
              lineWidth: w.lineWidth,
              spacing: g.spacing,
            }
          : null,
        table,
        effects: job.effects,
        erosion: job.erosion,
      }
      const worker = this.chunkWorkers[slot]!
      if (job.simulateFailure && c.index === 0 && attempt === 0) {
        worker.worker.dispatchEvent(new ErrorEvent('error', { message: 'simulated crash' }))
      }
      const out = await Promise.race([
        worker.remote.process(Comlink.transfer(task, chunkTaskBuffers(task)), Comlink.proxy((step: string) => {
          steps.set(c.index, step)
          report('chunks')
        })),
        worker.crashed,
        aborted,
      ])
      check()
      timeline.push({ chunk: c.index, slot, fetch: [sec(tf), sec(tProcess)], process: [sec(tProcess), sec(performance.now())] })
      stagesMs += out.ms
      steps.delete(c.index)
      states[c.index] = attempt === 0 ? 'done' : 'retried'
      report('chunks')
    }

    const runChunk = async (slot: number, c: Chunk) => {
      for (let attempt = 0; ; attempt++) {
        try {
          await processChunk(slot, c, attempt)
          return
        } catch (error) {
          if (error instanceof AuthError || error instanceof CancelledError || failed || attempt >= MAX_CHUNK_RETRIES) throw error
          check()
          retries++
          states[c.index] = 'retrying'
          steps.set(c.index, `retry ${attempt + 1} (${error instanceof Error ? error.message : String(error)})`)
          report('chunks')
          // The worker may be broken (crash, out of memory): run the chunk again on a new one
          const old = this.chunkWorkers[slot]!
          old.remote[Comlink.releaseProxy]()
          old.worker.terminate()
          this.chunkWorkers[slot] = this.startChunkWorker()
        }
      }
    }

    // Each worker takes the next chunk when it is free; fetching of a chunk overlaps the stages of the others
    await Promise.all(this.chunkWorkers.map(async (_, slot) => {
      while (!failed && next < plan.chunks.length) {
        const c = plan.chunks[next++]!
        try {
          await runChunk(slot, c)
        } catch (error) {
          failed = true
          throw error
        }
      }
    }))
    this.stopChunkWorkers()

    // Pass 2, band by band: rows [b0, b1) of the image (−outer … n + outer), each chunk adds its weighted rows
    const ta = performance.now()
    const side = n + 2 * outer
    const rows = Math.max(1, Math.floor(BAND_SAMPLES / side))
    const band = new Float32Array(rows * side)
    const ranges = plan.chunks.map((c) => {
      const rx = storedRange(c.x, blend, n, outer)
      const ry = storedRange(c.y, blend, n, outer)
      const sw = rx.ext1 - rx.ext0
      const wx = new Float64Array(sw)
      for (let x = 0; x < sw; x++) wx[x] = axisWeight(c.x, blend, n, rx.ext0 + x)
      return { c, rx, ry, sw, wx }
    })
    for (let b0 = -outer; b0 < n + outer; b0 += rows) {
      check()
      report('assembling', `${Math.round(100 * (b0 + outer) / side)}%`)
      const b1 = Math.min(b0 + rows, n + outer)
      band.fill(0)
      for (const { c, rx, ry, sw, wx } of ranges) {
        const y0 = Math.max(b0, ry.ext0)
        const y1 = Math.min(b1, ry.ext1)
        if (y0 >= y1) continue
        const stored = await readFloats(dir, name(c), (y0 - ry.ext0) * sw, (y1 - y0) * sw)
        for (let y = y0; y < y1; y++) {
          const wy = axisWeight(c.y, blend, n, y)
          if (wy === 0) continue
          const src = (y - y0) * sw
          const dst = (y - b0) * side + rx.ext0 + outer
          for (let x = 0; x < sw; x++) {
            const wt = wy * wx[x]!
            if (wt !== 0) band[dst + x]! += wt * stored[src + x]!
          }
        }
      }
      for (let y = b0; y < b1; y++) sink(y, band.subarray((y - b0) * side, (y - b0 + 1) * side))
    }
    check()
    return {
      retries,
      stats: {
        retries,
        output,
        n,
        spacing: whole.spacing,
        chunks: plan.chunks.length,
        core: plan.core,
        padding: whole.padding,
        zoom: { target: targetZoom, fetched: fetchedZoom },
        parallel,
        memory: { perChunk: chunkBytes(chunkSide), budget: memoryBudget(job.mobile) },
        blend,
        ms: { fetch: fetchMs, stages: stagesMs, assemble: performance.now() - ta },
        rasterizeMs,
        timeline,
      },
    }
  }

  /**
   * Development: registration of source B against source A at `zoom` around (lng, lat). Fits B − A ≈ c + d · ∇A on the
   * tile (c: elevation offset, d: B's pixel x holds A's value at x + d, in pixels of `zoom`). `residual` removes the two
   * sources' levelShift (d − (s_B − s_A)): the misregistration that remains after the corrections.
   * coast: compare the shorelines instead of the elevations. Terrain sources are 0 at sea and bathymetry is 0 on land,
   * so each tile becomes a land mask (terrain > 0, bathymetry ≥ 0), smoothed by a 5 × 5 box so that it has gradients
   * across the shoreline; then the same fit (c absorbs a different land share)
   */
  public async sourceAlignment(a: AvailableSourceId, b: AvailableSourceId, keys: SourceKeys, lng: number, lat: number, zoom: number, coast = false) {
    this.ensureDecoders()
    const n = 2 ** zoom
    const s = Math.sin(lat * Math.PI / 180)
    const tx = Math.floor((lng + 180) / 360 * n)
    const ty = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)
    const load = async (id: AvailableSourceId) => {
      const source = getSource(id)
      const k = `${source.id}/${zoom}/${tx}/${ty}`
      const tile = this.cache.get(k) ?? (await this.loadRasterTile(source, k, source.url(zoom, tx, ty, getSourceKey(source, keys)))).tile
      if (!tile) throw new Error(`No tile ${k}`)
      return { tile: coast ? landMask(tile, source.tileSize, source.role === 'bathymetry') : tile, shift: source.levelShift?.(zoom) ?? 0, size: source.tileSize }
    }
    const [A, B] = await Promise.all([load(a), load(b)])
    const ts = A.size
    // Samples on the shoreline (where the smoothed mask of A is neither land nor sea)
    let shore = 0
    if (coast) for (let i = 0; i < A.tile.length; i++) if (A.tile[i]! > 0.05 && A.tile[i]! < 0.95) shore++
    // Normal equations of r = c + dx gx + dy gy
    const m = new Float64Array(9)
    const v = new Float64Array(3)
    let rms0 = 0
    let count = 0
    for (let y = 2; y < ts - 2; y++) {
      for (let x = 2; x < ts - 2; x++) {
        const i = y * ts + x
        const f = [1, (A.tile[i + 1]! - A.tile[i - 1]!) / 2, (A.tile[i + ts]! - A.tile[i - ts]!) / 2]
        const r = B.tile[i]! - A.tile[i]!
        for (let p = 0; p < 3; p++) {
          v[p]! += f[p]! * r
          for (let q = 0; q < 3; q++) m[p * 3 + q]! += f[p]! * f[q]!
        }
        rms0 += r * r
        count++
      }
    }
    const sol = solve3(m, v)
    let rms1 = 0
    for (let y = 2; y < ts - 2; y++) {
      for (let x = 2; x < ts - 2; x++) {
        const i = y * ts + x
        const r = B.tile[i]! - A.tile[i]! - sol[0]! - sol[1]! * (A.tile[i + 1]! - A.tile[i - 1]!) / 2 - sol[2]! * (A.tile[i + ts]! - A.tile[i - ts]!) / 2
        rms1 += r * r
      }
    }
    const expected = B.shift - A.shift
    return {
      offset: sol[0]!,
      dx: sol[1]!,
      dy: sol[2]!,
      residual: { dx: sol[1]! - expected, dy: sol[2]! - expected },
      rmsBefore: Math.sqrt(rms0 / count),
      rmsAfter: Math.sqrt(rms1 / count),
      shore,
    }
  }

  /**
   * Development: position of a zoom level's pixels relative to the source's max zoom, around (lng, lat). The max-zoom
   * tile at the point is box-averaged down to `zoom` (2 × 2 per level, so its pixels stand for their centers) and
   * compared with the same area of the tile at `zoom`. Result in pixels of `zoom`: + = the level's value belongs
   * further right / down than its pixel center. Least squares on P(x) ≈ D(x) + d · ∇D over the area interior
   */
  public async zoomAlignment(sourceId: AvailableSourceId, keys: SourceKeys, lng: number, lat: number, zoom: number, refZoom?: number) {
    this.ensureDecoders()
    const source = getSource(sourceId)
    const key = getSourceKey(source, keys)
    const ref = refZoom ?? source.maxZoom
    const tileAt = (z: number) => {
      const n = 2 ** z
      const s = Math.sin(lat * Math.PI / 180)
      return { x: Math.floor((lng + 180) / 360 * n), y: Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n) }
    }
    const load = async (z: number, x: number, y: number) => {
      const k = `${source.id}/${z}/${x}/${y}`
      const tile = this.cache.get(k) ?? (await this.loadRasterTile(source, k, source.url(z, x, y, key))).tile
      if (!tile) throw new Error(`No tile ${k}`)
      return tile
    }
    const ts = source.tileSize
    const f = 2 ** (ref - zoom)
    const r = tileAt(ref)
    const fine = await load(ref, r.x, r.y)
    // The max-zoom tile covers a (ts / f)² block of the zoom tile, starting at (ox, oy)
    const px = Math.floor(r.x / f)
    const py = Math.floor(r.y / f)
    const parent = await load(zoom, px, py)
    const bs = ts / f
    const ox = (r.x - px * f) * bs
    const oy = (r.y - py * f) * bs
    // D: box average of f × f fine pixels per zoom pixel
    const d = new Float64Array(bs * bs)
    for (let y = 0; y < bs; y++) {
      for (let x = 0; x < bs; x++) {
        let sum = 0
        for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) sum += fine[(y * f + j) * ts + x * f + i]!
        d[y * bs + x] = sum / (f * f)
      }
    }
    const p = (x: number, y: number) => parent[(oy + y) * ts + ox + x]!
    let sxx = 0
    let sxy = 0
    let syy = 0
    let sxr = 0
    let syr = 0
    let rms0 = 0
    let count = 0
    for (let y = 2; y < bs - 2; y++) {
      for (let x = 2; x < bs - 2; x++) {
        const i = y * bs + x
        const gx = (d[i + 1]! - d[i - 1]!) / 2
        const gy = (d[i + bs]! - d[i - bs]!) / 2
        const res = p(x, y) - d[i]!
        sxx += gx * gx
        sxy += gx * gy
        syy += gy * gy
        sxr += gx * res
        syr += gy * res
        rms0 += res * res
        count++
      }
    }
    const det = sxx * syy - sxy * sxy
    const dx = (syy * sxr - sxy * syr) / det
    const dy = (sxx * syr - sxy * sxr) / det
    let rms1 = 0
    for (let y = 2; y < bs - 2; y++) {
      for (let x = 2; x < bs - 2; x++) {
        const i = y * bs + x
        const res = p(x, y) - d[i]! - dx * (d[i + 1]! - d[i - 1]!) / 2 - dy * (d[i + bs]! - d[i - bs]!) / 2
        rms1 += res * res
      }
    }
    return { ref, dx, dy, rmsBefore: Math.sqrt(rms0 / count), rmsAfter: Math.sqrt(rms1 / count) }
  }

  public dispose() {
    this.cancel()
    for (const d of this.decoders) {
      d.remote[Comlink.releaseProxy]()
      d.worker.terminate()
    }
    this.decoders = []
    this.cache.clear()
    this.vectorCache.clear()
  }
}

Comlink.expose(new FetchCoordinatorWorker())
export type FetchCoordinatorWorkerType = InstanceType<typeof FetchCoordinatorWorker>

/** Scheduler counters of this build only (the scheduler keeps totals since the worker started) */
const statsSince = (start: SchedulerStats, now: SchedulerStats): SchedulerStats => ({
  requests: now.requests - start.requests,
  retries: now.retries - start.retries,
  bytes: now.bytes - start.bytes,
  requestMs: now.requestMs - start.requestMs,
  concurrency: now.concurrency,
})

const waterBuffers = (w: WaterResult): ArrayBuffer[] => [
  w.mask.buffer,
  w.sdf.buffer,
  w.toOcean.buffer,
  w.toFresh.buffer,
  w.estuary.buffer,
  w.thinDist.buffer,
  w.thinHalf.buffer,
  w.lineDist.buffer,
  w.mesh.positions.buffer,
  w.mesh.types.buffer,
  w.mesh.indices.buffer,
] as ArrayBuffer[]

/** Solve the symmetric 3 × 3 system m x = v (Cramer's rule) */
const solve3 = (m: Float64Array, v: Float64Array): number[] => {
  const det = (a: number[]) => a[0]! * (a[4]! * a[8]! - a[5]! * a[7]!) - a[1]! * (a[3]! * a[8]! - a[5]! * a[6]!) + a[2]! * (a[3]! * a[7]! - a[4]! * a[6]!)
  const base = [...m]
  const d = det(base)
  return [0, 1, 2].map((c) => {
    const a = [...base]
    for (let r = 0; r < 3; r++) a[r * 3 + c] = v[r]!
    return det(a) / d
  })
}

/** Land mask of a DEM tile (terrain > 0 m, or bathymetry ≥ 0 m) smoothed by a 5 × 5 box (edges clamped) */
const landMask = (tile: Float32Array, ts: number, bathymetry: boolean): Float32Array => {
  const m = new Float32Array(tile.length)
  for (let i = 0; i < tile.length; i++) m[i] = (bathymetry ? tile[i]! >= 0 : tile[i]! > 0) ? 1 : 0
  const pass = (src: Float32Array, alongX: boolean) => {
    const out = new Float32Array(src.length)
    for (let y = 0; y < ts; y++) {
      for (let x = 0; x < ts; x++) {
        let sum = 0
        for (let k = -2; k <= 2; k++) {
          const xx = alongX ? Math.min(Math.max(x + k, 0), ts - 1) : x
          const yy = alongX ? y : Math.min(Math.max(y + k, 0), ts - 1)
          sum += src[yy * ts + xx]!
        }
        out[y * ts + x] = sum / 5
      }
    }
    return out
  }
  return pass(pass(m, true), false)
}
