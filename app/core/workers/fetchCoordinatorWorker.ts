import * as Comlink from 'comlink'
import { VectorTile } from 'mapbox-vector-tile'
import DecodeWorker from '~/core/workers/decodeWorker.ts?worker'
import type { DecodeWorkerType } from '~/core/workers/decodeWorker'
import { getSource, getSourceKey, waterVectorSource, type AvailableSourceId } from '~/core/sources/definitions'
import type { RasterDemSource, SourceKeys } from '~/core/sources/types'
import { createProxyGrid, gridToWorld, requiredZoom, WORLD_TILE_SIZE, type ProxyGrid, type ProxyGridInput } from '~/core/proxy/grid'
import { B_SPLINE, fillMissing, resampleToGrid, writeFromParent, writeTile, type Mosaic } from '~/core/proxy/resample'
import { planTiles } from '~/core/fetch/plan'
import { AuthError, CancelledError, FetchScheduler, sleep, type FetchOutcome, type SchedulerStats } from '~/core/fetch/scheduler'
import { TileCache } from '~/core/fetch/tileCache'
import { acceptWaterway, classifyWater, WaterRasterizer, type WaterFeature, type WaterwayClass } from '~/core/water/rasterize'
import { WaterMeshBuilder, type WaterMesh } from '~/core/water/polygons'
import { buildWaterFields, type WaterFields } from '~/core/water/distance'
import { buildLineDistance, buildThinWater } from '~/core/water/thin'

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

  /** Drop the queue and abort running requests (Preview pressed again, range changed) */
  public cancel() {
    this.generation++
    this.scheduler.cancel()
  }

  public async buildProxy(
    request: ProxyRequest,
    onProgress?: (p: ProxyProgress) => void,
    onInterim?: (r: ProxyResult) => void,
  ): Promise<ProxyResult> {
    this.cancel()
    const generation = this.generation
    const check = () => {
      if (generation !== this.generation) throw new CancelledError()
    }
    const t0 = performance.now()
    const statsAtStart = this.scheduler.getStats()
    let decodeMs = 0
    this.ensureDecoders()

    const source = getSource(request.sourceId)
    const key = getSourceKey(source, request.keys)
    const grid = createProxyGrid(request.grid)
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
      const outcome = await this.scheduler.fetch(source.id, source.concurrency, k, source.url(z, x, y, key))
      check()
      if (outcome.status !== 'ok') return { outcome: outcome.status }
      const tDecode = performance.now()
      const tile = await this.decode(outcome.bytes, source)
      decodeMs += performance.now() - tDecode
      check()
      this.cache.set(k, tile)
      return { tile, outcome: 'ok' }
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

      const finish = (interim: boolean): ProxyResult => {
        const work = new Float32Array(mosaic.data) // keep the mosaic intact for later refetch
        const filledPixels = fillMissing(work, mosaic.width, mosaic.height)
        const tResample = performance.now()
        const data = resampleToGrid({ ...mosaic, data: work }, grid)
        const now = performance.now()
        return {
          grid,
          data,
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
      return Comlink.transfer(result, [result.data.buffer])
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
    const generation = this.generation
    const check = () => {
      if (generation !== this.generation) throw new CancelledError()
    }
    const t0 = performance.now()
    const source = waterVectorSource
    const key = getSourceKey(source, request.keys)
    const grid = createProxyGrid(request.grid)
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
        if (ways && request.lineClasses.length > 0) {
          const lines: { x: number, y: number }[][] = []
          for (let i = 0; i < ways.length; i++) {
            const f = ways.feature(i)
            if (f.type !== 2 || !acceptWaterway(f.properties as Record<string, unknown>, request.lineClasses)) continue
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
      return Comlink.transfer(result, [mask.buffer, fields.sdf.buffer, fields.toOcean.buffer, fields.toFresh.buffer, fields.estuary.buffer, thin.thinDist.buffer, thin.thinHalf.buffer, lineDist.buffer, mesh.positions.buffer, mesh.types.buffer, mesh.indices.buffer])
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
    const generation = this.generation
    const check = () => {
      if (generation !== this.generation) throw new CancelledError()
    }
    const t0 = performance.now()
    this.ensureDecoders()
    const source = getSource('maptiler-ocean')
    const key = getSourceKey(source, request.keys)
    const grid = createProxyGrid(request.grid)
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
      const outcome = await this.scheduler.fetch(source.id, source.concurrency, k, source.url(z, x, y, key))
      check()
      if (outcome.status !== 'ok') return { status: outcome.status }
      const tile = await this.decode(outcome.bytes, source)
      check()
      this.cache.set(k, tile)
      return { tile, status: 'ok' }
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
      const data = resampleToGrid(mosaic, grid, B_SPLINE)
      for (let i = 0; i < data.length; i++) if (data[i] > 0) data[i] = 0
      check()
      const now = performance.now()
      const result: BathymetryResult = {
        grid,
        data,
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
      return Comlink.transfer(result, [data.buffer])
    } catch (error) {
      if (error instanceof AuthError) this.scheduler.cancel()
      throw error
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
