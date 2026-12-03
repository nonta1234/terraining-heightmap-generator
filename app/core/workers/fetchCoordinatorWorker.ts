import * as Comlink from 'comlink'
import DecodeWorker from '~/core/workers/decodeWorker.ts?worker'
import type { DecodeWorkerType } from '~/core/workers/decodeWorker'
import { getSource, getSourceKey, type AvailableSourceId } from '~/core/sources/definitions'
import type { RasterDemSource, SourceKeys } from '~/core/sources/types'
import { createProxyGrid, requiredZoom, type ProxyGrid, type ProxyGridInput } from '~/core/proxy/grid'
import { fillMissing, resampleToGrid, writeFromParent, writeTile, type Mosaic } from '~/core/proxy/resample'
import { planTiles } from '~/core/fetch/plan'
import { AuthError, CancelledError, FetchScheduler, sleep, type FetchOutcome, type SchedulerStats } from '~/core/fetch/scheduler'
import { TileCache } from '~/core/fetch/tileCache'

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

// Delayed refetch of transient failures (ADR 0012 §6, user decision 2026-12-03)
const REFETCH_DELAYS_MS = [5_000, 10_000]
const CACHE_BYTES = 256 * 1024 * 1024

type DecoderSlot = { remote: Comlink.Remote<DecodeWorkerType>, worker: Worker }

class FetchCoordinatorWorker {
  private decoders: DecoderSlot[] = []
  private nextDecoder = 0
  private scheduler = new FetchScheduler()
  private cache = new TileCache(CACHE_BYTES)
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

  public dispose() {
    this.cancel()
    for (const d of this.decoders) {
      d.remote[Comlink.releaseProxy]()
      d.worker.terminate()
    }
    this.decoders = []
    this.cache.clear()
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
