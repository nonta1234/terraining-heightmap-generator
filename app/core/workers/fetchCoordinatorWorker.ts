import * as Comlink from 'comlink'
import { VectorTile } from 'mapbox-vector-tile'
import DecodeWorker from '~/core/workers/decodeWorker.ts?worker'
import type { DecodeWorkerType } from '~/core/workers/decodeWorker'
import { getSource, getSourceKey, waterVectorSource, type AvailableSourceId } from '~/core/sources/definitions'
import type { RasterDemSource, SourceKeys } from '~/core/sources/types'
import { createProxyGrid, gridToWorld, requiredZoom, WORLD_TILE_SIZE, type ProxyGrid, type ProxyGridInput } from '~/core/proxy/grid'
import { fillMissing, writeFromParent, writeTile, type Mosaic } from '~/core/proxy/resample'
import { resampleToGridWasm, seabedOnGrid } from '~/core/proxy/resampleWasm'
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
}

export interface ProxyProgress {
  phase: 'fetching' | 'refetching' | 'assembling' | 'done'
  done: number
  total: number
}

export interface ProxyStats {
  zoom: number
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
  /** null: water stages off */
  water: DownloadWater | null
  format: 'raw' | 'png'
  encode: EncodeSettings
}

export interface DownloadProgress {
  phase: 'chunks' | 'encoding' | 'done'
  cols: number
  /** State per chunk, row by row */
  chunks: ('waiting' | 'fetching' | 'processing' | 'done')[]
  /** Step of the running chunk */
  step: string
}

export interface DownloadResult {
  bytes: Uint8Array
  n: number
  min: number
  max: number
  chunks: number
  core: number
  padding: number
  /** Chunks that were processed at the same time */
  parallel: number
  /** Estimated peak per chunk worker and the budget (bytes) */
  memory: { perChunk: number, budget: number }
  /** Half width of the seam crossfade (samples; 0 without erosion or with one chunk) */
  blend: number
  /** Stages that ran (check of the settings the DL used) */
  stages: string[]
  ms: { total: number, fetch: number, stages: number, encode: number }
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
    const result = await this.assembleDem(createProxyGrid(request.grid), request.sourceId, request.keys, check, onProgress, onInterim)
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
   * With `keepMosaic` the filled mosaic is returned instead of resampling (`data` is empty): a DL chunk worker resamples
   */
  private async assembleDem(
    grid: ProxyGrid,
    sourceId: AvailableSourceId,
    keys: SourceKeys,
    check: () => void,
    onProgress?: (p: ProxyProgress) => void,
    onInterim?: (r: ProxyResult) => void,
    keepMosaic = false,
  ): Promise<ProxyResult & { mosaic?: Mosaic }> {
    await this.initWasm()
    const t0 = performance.now()
    const statsAtStart = this.scheduler.getStats()
    let decodeMs = 0
    this.ensureDecoders()

    const source = getSource(sourceId)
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
        const data = keepMosaic && !interim ? new Float32Array(0) : resampleToGridWasm(filled, grid)
        const now = performance.now()
        return {
          grid,
          data,
          ...(keepMosaic && !interim ? { mosaic: filled } : {}),
          interim,
          stats: {
            zoom,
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
   * DL (ADR 0009 / 0013). Pass 1: chunks in parallel; this worker fetches each chunk (one scheduler keeps the API
   * limits) and a chunk worker resamples, runs stages 2–6 and writes the result to OPFS. Pass 2 blends the seams and
   * converts to 16 bit. Cancelled by cancel() or a new buildProxy
   */
  public async download(job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult> {
    const check = this.canceller()
    const t0 = performance.now()
    await this.initWasm()
    const whole = createProxyGrid({ ...job.grid, previewResolution: job.grid.outputResolution })
    const plan = planChunks(whole.n, job.maxChunk)
    const chunkSide = plan.core + 2 * whole.padding
    const parallel = parallelChunks(chunkSide, plan.chunks.length, job.parallel)
    const states: DownloadProgress['chunks'] = plan.chunks.map(() => 'waiting')
    const steps = new Map<number, string>()
    const report = (phase: DownloadProgress['phase']) => onProgress?.({
      phase,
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
    let fetchMs = 0
    let stagesMs = 0

    await clearDlDir()
    await openDlDir()
    const name = (c: Chunk) => `chunk_${c.row}_${c.col}.f32`
    this.stopChunkWorkers()
    for (let i = 0; i < parallel; i++) {
      const worker = new DlChunkWorker()
      this.chunkWorkers.push({ remote: Comlink.wrap<DlChunkWorkerType>(worker), worker })
    }
    const workers = [...this.chunkWorkers]
    const aborted = new Promise<never>((_, reject) => {
      this.abortDl = reject
    })
    aborted.catch(() => undefined)
    let next = 0
    let failed = false

    const processChunk = async (slot: (typeof workers)[number], c: Chunk) => {
      states[c.index] = 'fetching'
      report('chunks')
      const g = chunkGrid(whole, c.x.start, c.y.start, plan.core)
      const tf = performance.now()
      const [dem, water, bathymetry] = await Promise.all([
        this.assembleDem(g, job.sourceId, job.keys, check, undefined, undefined, true),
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
        fileName: name(c),
        dem: dem.mosaic!,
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

    try {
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
      const dir = await openDlDir()

      // Pass 2: weighted sum of the chunks (crossfade at the seams; weight 1 on owned samples without it), then
      // 16 bit (big-endian) over the whole image
      report('encoding')
      const te = performance.now()
      const image = new Float32Array(n * n)
      for (const c of plan.chunks) {
        const stored = await readChunk(dir, name(c))
        const rx = storedRange(c.x, blend, n)
        const ry = storedRange(c.y, blend, n)
        const sw = rx.ext1 - rx.ext0
        const wx = new Float64Array(sw)
        for (let x = 0; x < sw; x++) wx[x] = axisWeight(c.x, blend, n, rx.ext0 + x)
        for (let y = ry.ext0; y < ry.ext1; y++) {
          const wy = axisWeight(c.y, blend, n, y)
          if (wy === 0) continue
          const src = (y - ry.ext0) * sw
          const dst = y * n + rx.ext0
          for (let x = 0; x < sw; x++) {
            const w = wy * wx[x]!
            if (w !== 0) image[dst + x] += w * stored[src + x]!
          }
        }
      }
      check()
      let min = Infinity
      let max = -Infinity
      for (let i = 0; i < image.length; i++) {
        const v = image[i]!
        if (v < min) min = v
        if (v > max) max = v
      }
      const t = encodeTransform(job.encode, min, max)
      const be = new Uint8Array(n * n * 2)
      for (let y = 0; y < n; y++) encodeRow(image.subarray(y * n, (y + 1) * n), be, y * n, t)
      check()
      // encode_png returns { data: Uint8Array } (as Ver2 uses it)
      const bytes: Uint8Array = job.format === 'png' ? new Uint8Array((encode_png({ data: be }, n, n, 'Grayscale', 'Sixteen', 'Best') as { data: Uint8Array }).data) : be
      const now = performance.now()
      report('done')
      const result: DownloadResult = {
        bytes,
        n,
        min,
        max,
        chunks: plan.chunks.length,
        core: plan.core,
        padding: whole.padding,
        parallel,
        memory: { perChunk: chunkBytes(chunkSide), budget: memoryBudget() },
        blend,
        stages: [
          ...(job.effects.blur.enabled && job.effects.blur.amount > 0 ? ['blur'] : []),
          ...(job.effects.sharpen.enabled && job.effects.sharpen.amount > 0 ? ['sharpen'] : []),
          ...(job.effects.noise.enabled && job.effects.noise.amplitude > 0 ? ['noise'] : []),
          ...(job.erosion?.hydraulic ? ['hydraulic'] : []),
          ...(job.erosion?.thermal ? ['thermal'] : []),
          ...(w ? ['water'] : []),
          ...(coarse ? ['depth correction'] : []),
        ],
        ms: { total: now - t0, fetch: fetchMs, stages: stagesMs, encode: now - te },
      }
      return Comlink.transfer(result, [bytes.buffer as ArrayBuffer])
    } finally {
      // A failed chunk ends the DL: release the waits of the other workers before terminating them
      this.abortDl?.(new CancelledError())
      this.abortDl = undefined
      this.stopChunkWorkers()
      await clearDlDir()
    }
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
