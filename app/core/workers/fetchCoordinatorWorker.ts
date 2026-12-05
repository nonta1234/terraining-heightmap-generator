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
import { AuthError, CancelledError, FetchScheduler, sleep, type FetchOutcome, type SchedulerStats } from '~/core/fetch/scheduler'
import { TileCache } from '~/core/fetch/tileCache'
import { acceptWaterway, classifyWater, WaterRasterizer, type WaterFeature, type WaterwayClass } from '~/core/water/rasterize'
import { WaterMeshBuilder, type WaterMesh } from '~/core/water/polygons'
import { buildWaterFields, type WaterFields } from '~/core/water/distance'
import { buildLineDistance, buildThinWater } from '~/core/water/thin'
import initPipeline from '~~/wasm/pipeline_lib/pkg'
import initPng, { encode_png } from '~~/wasm/png_lib/pkg'
import { chunkGrid } from '~/core/proxy/grid'
import { axisWeight, blendSamples, planChunks, storedRange, type Chunk } from '~/core/dl/plan'
import { encodeRow, encodeTransform, type EncodeSettings } from '~/core/dl/encode'
import { clearDlDir, openDlDir, readChunk } from '~/core/dl/opfs'
import type { ChunkEffects } from '~/core/dl/stages'
import { chunkTaskBuffers, type ChunkTask } from '~/core/dl/chunkTask'
import { composeWorldMap, playableGrid, ringWorldPixels } from '~/core/dl/cs2'
import { chunkBytes, memoryBudget, parallelChunks } from '~/core/dl/budget'
import DlChunkWorker from '~/core/workers/dlChunkWorker.ts?worker'
import type { DlChunkWorkerType } from '~/core/workers/dlChunkWorker'
import type { ErosionParams } from '~/core/effects/erosion'
import { coarseCorrection, type DepthPoint } from '~/core/water/depthCorrection'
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
    ms: { total: number, fetch: number, rasterize: number, distance: number, thin: number }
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
}

export interface DownloadJob {
  /** The whole output grid; previewResolution is ignored (the DL uses the output resolution) */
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
  encode: EncodeSettings
  /** CS2: `grid` is the world map; the playable map (central quarter, 4 × finer) is made too and put into it */
  cs2: boolean
}

export interface DownloadProgress {
  phase: 'chunks' | 'encoding' | 'done'
  /** Output being made ('heightmap', 'playable map', 'world map') */
  output: string
  cols: number
  /** State per chunk, row by row */
  chunks: ('waiting' | 'fetching' | 'processing' | 'done')[]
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
  ms: { fetch: number, stages: number }
}

export interface DownloadResult {
  /** Files to save (CS2: heightmap and worldmap) */
  files: { name: string, bytes: Uint8Array }[]
  /** DEM source used */
  sourceId: AvailableSourceId
  /** Elevation range of all outputs (they share the 16-bit scale) */
  min: number
  max: number
  outputs: DownloadOutputStats[]
  /** CS2: width of the crossfade outside the playable area (world pixels) */
  cs2Ring?: number
  /** Stages that ran (check of the settings the DL used) */
  stages: string[]
  ms: { total: number, encode: number }
}

/** Vector tiles: DEM zoom + 1 for less generalized shorelines (same as Ver2 `waterside` default) */
const WATER_ZOOM_OFFSET = 1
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
    const slot = this.decoders[this.nextDecoder]
    this.nextDecoder = (this.nextDecoder + 1) % this.decoders.length
    return slot.remote.decode(Comlink.transfer(bytes, [bytes]), { format: source.format, encoding: source.encoding })
  }

  /** Chunk workers of the running DL */
  private chunkWorkers: { remote: Comlink.Remote<DlChunkWorkerType>, worker: Worker }[] = []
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
    const result = await this.assembleWater(createProxyGrid(request.grid), request.keys, request.lineClasses, this.canceller())
    return Comlink.transfer(result, waterBuffers(result))
  }

  /** Water mask and distance fields on any proxy grid */
  private async assembleWater(grid: ProxyGrid, keys: SourceKeys, lineClasses: WaterwayClass[], check: () => void): Promise<WaterResult> {
    const t0 = performance.now()
    const source = waterVectorSource
    const key = getSourceKey(source, keys)
    const zoom = Math.min(requiredZoom(grid, source.maxZoom, source.minZoom) + WATER_ZOOM_OFFSET, source.maxZoom)
    const plan = planTiles(grid, zoom, WORLD_TILE_SIZE)
    const rasterizer = new WaterRasterizer(grid, zoom)
    const meshBuilder = new WaterMeshBuilder(rasterizer.toGrid)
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
            if (bit) {
              for (const polygon of f.asPolygons() ?? []) meshBuilder.addPolygon(plan.tileX0 + t.col, t.y, layer.extent, polygon, bit)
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
      const tFields = performance.now()
      const { mask, segments, freshShore, lines } = rasterizer.finish()
      const fields = buildWaterFields(mask, grid.side, grid.spacing, segments)
      check()
      const tThin = performance.now()
      const thin = buildThinWater(freshShore, grid.side, grid.spacing)
      const lineDist = buildLineDistance(lines, grid.side, grid.spacing)
      check()
      const now = performance.now()
      const mesh = meshBuilder.finish()
      const result: WaterResult = {
        grid,
        mask,
        mesh,
        ...fields,
        thinDist: thin.thinDist,
        thinHalf: thin.thinHalf,
        lineDist,
        stats: {
          lineSegments: lines.length / 4,
          thinPoints: thin.points,
          zoom,
          tiles: plan.tiles.length,
          fromCache,
          missingTiles,
          ms: { total: now - t0, fetch: tFields - t0 - rasterizeMs, rasterize: rasterizeMs, distance: tThin - tFields, thin: now - tThin },
        },
      }
      return result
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
   * DL (ADR 0009 / 0013). Each output grid is made by renderOutput (chunks in parallel, seams blended); CS2 makes the
   * playable map and the world map and puts the first into the second. All outputs share one 16-bit scale.
   * Cancelled by cancel() or a new buildProxy
   */
  public async download(job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult> {
    const check = this.canceller()
    const t0 = performance.now()
    await this.initWasm()
    await clearDlDir()
    const aborted = new Promise<never>((_, reject) => {
      this.abortDl = reject
    })
    aborted.catch(() => undefined)
    const world = createProxyGrid({ ...job.grid, previewResolution: job.grid.outputResolution })
    try {
      const images: { name: string, image: Float32Array, n: number, outer: number }[] = []
      const outputs: DownloadOutputStats[] = []
      let cs2Ring: number | undefined
      if (job.cs2) {
        const playable = playableGrid(world, job.grid.paddingMeters)
        cs2Ring = ringWorldPixels(world, playable)
        const p = await this.renderOutput('playable map', playable, 4 * cs2Ring, job, check, aborted, onProgress)
        const w = await this.renderOutput('world map', world, 0, job, check, aborted, onProgress)
        composeWorldMap(w.image, world.n, p.image, cs2Ring)
        images.push({ name: 'heightmap', image: p.image, n: playable.n, outer: 4 * cs2Ring }, { name: 'worldmap', image: w.image, n: world.n, outer: 0 })
        outputs.push(p.stats, w.stats)
      } else {
        const o = await this.renderOutput('heightmap', world, 0, job, check, aborted, onProgress)
        images.push({ name: 'heightmap', image: o.image, n: world.n, outer: 0 })
        outputs.push(o.stats)
      }

      // 16 bit (big-endian) with one scale for all outputs (Ver2: min / max over the heightmap and the world map)
      onProgress?.({ phase: 'encoding', output: images.map(i => i.name).join(' + '), cols: 1, chunks: [], step: '' })
      const te = performance.now()
      let min = Infinity
      let max = -Infinity
      const row = (im: (typeof images)[number], y: number) => {
        const side = im.n + 2 * im.outer
        const o = (y + im.outer) * side + im.outer
        return im.image.subarray(o, o + im.n)
      }
      for (const im of images) {
        for (let y = 0; y < im.n; y++) {
          const r = row(im, y)
          for (let i = 0; i < r.length; i++) {
            const v = r[i]!
            if (v < min) min = v
            if (v > max) max = v
          }
        }
      }
      const t = encodeTransform(job.encode, min, max)
      const files: DownloadResult['files'] = []
      for (const im of images) {
        const be = new Uint8Array(im.n * im.n * 2)
        for (let y = 0; y < im.n; y++) encodeRow(row(im, y), be, y * im.n, t)
        check()
        // encode_png returns { data: Uint8Array } (as Ver2 uses it)
        const bytes: Uint8Array = job.format === 'png' ? new Uint8Array((encode_png({ data: be }, im.n, im.n, 'Grayscale', 'Sixteen', 'Best') as { data: Uint8Array }).data) : be
        files.push({ name: `${im.name}-v3-${im.n}.${job.format}`, bytes })
      }
      const now = performance.now()
      onProgress?.({ phase: 'done', output: '', cols: 1, chunks: [], step: '' })
      const w = job.water
      const z = outputs[0]!.zoom
      const result: DownloadResult = {
        files,
        sourceId: job.sourceId,
        min,
        max,
        outputs,
        cs2Ring,
        stages: [
          ...(z.target > z.fetched ? [`oversampling x${2 ** (z.target - z.fetched)}`] : []),
          ...(job.effects.blur.enabled && job.effects.blur.amount > 0 ? ['blur'] : []),
          ...(job.effects.sharpen.enabled && job.effects.sharpen.amount > 0 ? ['sharpen'] : []),
          ...(job.effects.noise.enabled && job.effects.noise.amplitude > 0 ? ['noise'] : []),
          ...(job.erosion?.hydraulic ? ['hydraulic'] : []),
          ...(job.erosion?.thermal ? ['thermal'] : []),
          ...(w ? ['water'] : []),
          ...(w?.depthPoints && w.depthPoints.some(p => p.depth !== 0) ? ['depth correction'] : []),
        ],
        ms: { total: now - t0, encode: now - te },
      }
      return Comlink.transfer(result, files.map(f => f.bytes.buffer as ArrayBuffer))
    } finally {
      // A failed chunk ends the DL: release the waits of the other workers before terminating them
      this.abortDl?.(new CancelledError())
      this.abortDl = undefined
      this.stopChunkWorkers()
      await clearDlDir()
    }
  }

  /**
   * One output grid of a DL. Pass 1: chunks in parallel; this worker fetches each chunk (one scheduler keeps the API
   * limits) and a chunk worker resamples, runs stages 2–6 and writes its stored part to OPFS. Pass 2: weighted sum of
   * the chunks (crossfade at the seams; weight 1 on owned samples without it). Returns the image with `outer`
   * samples kept beyond the edge on each side (side n + 2 × outer)
   */
  private async renderOutput(
    output: string,
    whole: ProxyGrid,
    outer: number,
    job: DownloadJob,
    check: () => void,
    aborted: Promise<never>,
    onProgress?: (p: DownloadProgress) => void,
  ): Promise<{ image: Float32Array, stats: DownloadOutputStats }> {
    const plan = planChunks(whole.n, job.maxChunk)
    const chunkSide = plan.core + 2 * whole.padding
    const parallel = parallelChunks(chunkSide, plan.chunks.length, job.parallel)
    const states: DownloadProgress['chunks'] = plan.chunks.map(() => 'waiting')
    const steps = new Map<number, string>()
    const report = (phase: DownloadProgress['phase']) => onProgress?.({
      phase,
      output,
      cols: plan.cols,
      chunks: [...states],
      step: [...steps].map(([i, st]) => `#${i} ${st}`).join(', '),
    })
    const w = job.water
    const coarse = w?.depthPoints && w.depthPoints.some(p => p.depth !== 0) ? coarseCorrection(w.depthPoints) : null
    const table = w ? profileTable(w.ocean, w.fresh) : new Float32Array(0)
    const useBathymetry = !!w && w.useBathymetry
    const n = whole.n
    const eroding = !!job.erosion && (job.erosion.hydraulic || job.erosion.thermal)
    const blend = eroding ? blendSamples(plan, whole.spacing, whole.padding) : 0
    const demSource = getSource(job.sourceId)
    const targetZoom = requiredZoom(whole, demSource.maxZoom, demSource.minZoom)
    const fetchedZoom = Math.max(targetZoom - job.oversampling.steps, demSource.minZoom)
    let fetchMs = 0
    let stagesMs = 0

    const dir = await openDlDir()
    const prefix = output.replace(/\W+/g, '_')
    const name = (c: Chunk) => `${prefix}_${c.row}_${c.col}.f32`
    this.stopChunkWorkers()
    for (let i = 0; i < parallel; i++) {
      const worker = new DlChunkWorker()
      this.chunkWorkers.push({ remote: Comlink.wrap<DlChunkWorkerType>(worker), worker })
    }
    const workers = [...this.chunkWorkers]
    let next = 0
    let failed = false

    const processChunk = async (slot: (typeof workers)[number], c: Chunk) => {
      states[c.index] = 'fetching'
      report('chunks')
      const g = chunkGrid(whole, c.x.start, c.y.start, plan.core)
      const tf = performance.now()
      const [dem, water, bathymetry] = await Promise.all([
        this.assembleDem(g, job.sourceId, job.keys, check, { keepMosaic: true, fetchZoom: fetchedZoom }),
        this.assembleWater(g, job.keys, job.lineClasses, check),
        useBathymetry ? this.assembleBathymetry(g, job.keys, check, true) : null,
      ])
      check()
      fetchMs += performance.now() - tf
      states[c.index] = 'processing'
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
        water: {
          mask: water.mask,
          sdf: water.sdf,
          toOcean: water.toOcean,
          toFresh: water.toFresh,
          estuary: water.estuary,
          thinDist: water.thinDist,
          thinHalf: water.thinHalf,
          lineDist: water.lineDist,
        },
        coarse,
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
      const out = await Promise.race([
        slot.remote.process(Comlink.transfer(task, chunkTaskBuffers(task)), Comlink.proxy((step: string) => {
          steps.set(c.index, step)
          report('chunks')
        })),
        aborted,
      ])
      check()
      stagesMs += out.ms
      steps.delete(c.index)
      states[c.index] = 'done'
      report('chunks')
    }

    // Each worker takes the next chunk when it is free; fetching of a chunk overlaps the stages of the others
    await Promise.all(workers.map(async (slot) => {
      while (!failed && next < plan.chunks.length) {
        const c = plan.chunks[next++]!
        try {
          await processChunk(slot, c)
        } catch (error) {
          failed = true
          throw error
        }
      }
    }))
    this.stopChunkWorkers()

    report('encoding')
    const side = n + 2 * outer
    const image = new Float32Array(side * side)
    for (const c of plan.chunks) {
      const stored = await readChunk(dir, name(c))
      const rx = storedRange(c.x, blend, n, outer)
      const ry = storedRange(c.y, blend, n, outer)
      const sw = rx.ext1 - rx.ext0
      const wx = new Float64Array(sw)
      for (let x = 0; x < sw; x++) wx[x] = axisWeight(c.x, blend, n, rx.ext0 + x)
      for (let y = ry.ext0; y < ry.ext1; y++) {
        const wy = axisWeight(c.y, blend, n, y)
        if (wy === 0) continue
        const src = (y - ry.ext0) * sw
        const dst = (y + outer) * side + rx.ext0 + outer
        for (let x = 0; x < sw; x++) {
          const wt = wy * wx[x]!
          if (wt !== 0) image[dst + x] += wt * stored[src + x]!
        }
      }
    }
    check()
    return {
      image,
      stats: {
        output,
        n,
        spacing: whole.spacing,
        chunks: plan.chunks.length,
        core: plan.core,
        padding: whole.padding,
        zoom: { target: targetZoom, fetched: fetchedZoom },
        parallel,
        memory: { perChunk: chunkBytes(chunkSide), budget: memoryBudget() },
        blend,
        ms: { fetch: fetchMs, stages: stagesMs },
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
          v[p] += f[p]! * r
          for (let q = 0; q < 3; q++) m[p * 3 + q] += f[p]! * f[q]!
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
