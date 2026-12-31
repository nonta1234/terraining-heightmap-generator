/**
 * What the fetches of the coordinator share (ADR 0010 / 0012): one scheduler that keeps the API limits, the decoded
 * raster tiles and the vector tiles in memory, the decode workers, and the Wasm modules of the coordinator thread.
 * One per coordinator; the assemblers (dem.ts, water.ts, bathymetry.ts) and the DL take it as their first argument
 */
import * as Comlink from 'comlink'
import DecodeWorker from '~/core/workers/decodeWorker.ts?worker'
import type { DecodeWorkerApi } from '~/types/workers'
import initPipeline from '~~/wasm/pipeline_lib/pkg'
import initPng from '~~/wasm/png_lib/pkg'
import { FetchScheduler } from './scheduler'
import { TileCache } from './tileCache'
import { PreviewParts } from './previewParts'
import type { FetchOutcome, SchedulerStats, TilePlan } from '~/types/fetch'
import type { Mosaic } from '~/types/grid'
import type { RasterDemSource } from '~/types/sources'

const CACHE_BYTES = 256 * 1024 * 1024
const VECTOR_CACHE_BYTES = 64 * 1024 * 1024
/** No-data tiles remembered (keys of about 30 bytes) */
const NO_DATA_LIMIT = 50_000

type DecoderSlot = { remote: Comlink.Remote<DecodeWorkerApi>, worker: Worker }
type RasterLoad = { tile?: Float32Array, status: FetchOutcome['status'], decodeMs: number }

export class FetchContext {
  readonly scheduler = new FetchScheduler()
  readonly cache = new TileCache(CACHE_BYTES)
  readonly vectorCache = new TileCache<Uint8Array>(VECTOR_CACHE_BYTES)
  /** Workers for the parts of the Preview; cancel() stops them */
  readonly parts = new PreviewParts()
  private decoders: DecoderSlot[] = []
  private nextDecoder = 0
  /** Raster tiles being fetched and decoded, shared by concurrent requests of the same tile (DL chunks overlap) */
  private tileLoads = new Map<string, { cancels: number, load: Promise<RasterLoad> }>()
  /**
   * 404s of sparse sources (rememberNoData): not asked again in this session (a 404 that a CDN gave by mistake stays
   * until the page is reloaded). A sparse pyramid (Mapterhorn) sends many children of one ancestor up the same chain
   * of missing tiles
   */
  private noData = new Set<string>()
  /** Max zoom per region tile of sources with regional zooms (region.ts), for the session */
  readonly regionMaxZoom = new Map<string, number>()
  /** Wasm modules of this thread (resample, PNG encoding; the DL stages are in the chunk workers) */
  private wasmReady?: Promise<unknown>

  ensureDecoders() {
    if (this.decoders.length > 0) return
    const count = Math.min(Math.max((navigator.hardwareConcurrency || 4) - 2, 1), 3)
    for (let i = 0; i < count; i++) {
      const worker = new DecodeWorker()
      this.decoders.push({ remote: Comlink.wrap<DecodeWorkerApi>(worker), worker })
    }
  }

  /** Whether this many decoded tiles stay in the cache together, beside as much again */
  holdsTiles(count: number, tileSize: number) {
    return count * tileSize * tileSize * Float32Array.BYTES_PER_ELEMENT <= CACHE_BYTES / 2
  }

  private decode(bytes: ArrayBuffer, source: RasterDemSource) {
    this.ensureDecoders()
    const slot = this.decoders[this.nextDecoder % this.decoders.length]!
    this.nextDecoder = (this.nextDecoder + 1) % this.decoders.length
    return slot.remote.decode(Comlink.transfer(bytes, [bytes]), { format: source.format, encoding: source.encoding })
  }

  /**
   * Fetch and decode one raster tile once, however many callers ask for it at the same time. The scheduler shares the
   * response bytes of concurrent requests, and decode() transfers them, so the decode must be shared too.
   * `request`: where the bytes come from instead of the URL (a DL's archive)
   */
  loadRasterTile(source: RasterDemSource, k: string, url: string, request?: () => Promise<FetchOutcome>) {
    if (this.noData.has(k)) return Promise.resolve<RasterLoad>({ status: 'nodata', decodeMs: 0 })
    const cancels = this.scheduler.cancelCount
    const shared = this.tileLoads.get(k)
    // A load from before a cancel is not joined (it fails with the cancel)
    let load = shared && shared.cancels === cancels ? shared.load : undefined
    if (!load) {
      const entry = { cancels, load: undefined as unknown as Promise<RasterLoad> }
      load = entry.load = (async (): Promise<RasterLoad> => {
        const outcome = await (request ? request() : this.scheduler.fetch(source.id, k, url))
        this.rememberNoData(source, k, outcome)
        if (outcome.status !== 'ok') return { status: outcome.status, decodeMs: 0 }
        const t = performance.now()
        const tile = await this.decode(outcome.bytes, source)
        this.cache.set(k, tile)
        return { tile, status: 'ok' as const, decodeMs: performance.now() - t }
      })().finally(() => {
        if (this.tileLoads.get(k) === entry) this.tileLoads.delete(k)
      })
      this.tileLoads.set(k, entry)
    }
    return load
  }

  /**
   * Only a 404 of a sparse source (its pyramid leaves tiles out on purpose): other sources' 404s and other 4xx may be
   * passing, and the next Preview asks them again. Bounded: a long session forgets them all at once
   */
  private rememberNoData(source: RasterDemSource, k: string, outcome: FetchOutcome) {
    if (!source.sparse || outcome.status !== 'nodata' || outcome.httpStatus !== 404) return
    if (this.noData.size >= NO_DATA_LIMIT) this.noData.clear()
    this.noData.add(k)
  }

  /**
   * Whether a raster tile exists, without decoding it (settleZoom: the tiles of a whole DL output may not fit the
   * cache; the chunks fetch them again, mostly from the browser's HTTP cache). `request`: as in loadRasterTile
   */
  async probeRasterTile(source: RasterDemSource, k: string, url: string, request?: () => Promise<FetchOutcome>): Promise<FetchOutcome['status']> {
    if (this.cache.get(k)) return 'ok'
    if (this.noData.has(k)) return 'nodata'
    const outcome = await (request ? request() : this.scheduler.fetch(source.id, k, url))
    this.rememberNoData(source, k, outcome)
    return outcome.status
  }

  initWasm() {
    this.wasmReady ??= Promise.all([initPipeline(), initPng()])
    return this.wasmReady
  }

  dispose() {
    for (const d of this.decoders) {
      d.remote[Comlink.releaseProxy]()
      d.worker.terminate()
    }
    this.decoders = []
    this.cache.clear()
    this.vectorCache.clear()
    this.noData.clear()
    this.regionMaxZoom.clear()
  }
}

/** Scheduler counters of one build only (the scheduler keeps totals since the worker started) */
export const statsSince = (start: SchedulerStats, now: SchedulerStats): SchedulerStats => ({
  requests: now.requests - start.requests,
  retries: now.retries - start.retries,
  bytes: now.bytes - start.bytes,
  requestMs: now.requestMs - start.requestMs,
  concurrency: now.concurrency,
})

/** Mosaic of the planned tiles, NaN until the tiles are written */
export const emptyMosaic = (plan: TilePlan, ts: number, zoom: number, shift: number): Mosaic => {
  const cols = plan.tileX1 - plan.tileX0 + 1
  const rows = plan.tileY1 - plan.tileY0 + 1
  return {
    data: new Float32Array(cols * ts * rows * ts).fill(Number.NaN),
    width: cols * ts,
    height: rows * ts,
    originX: plan.tileX0 * ts,
    originY: plan.tileY0 * ts,
    zoom,
    shift,
  }
}
