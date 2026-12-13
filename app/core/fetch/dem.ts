/**
 * The DEM of a sample grid (ADR 0012): the tiles of the source fetched through the shared scheduler and decoded, the
 * transient failures fetched again after a delay (an interim result meanwhile), the holes filled, then resampled (GBS
 * Oversampling first when the fetch zoom is below the required one, ADR 0011). For the preview and the DL chunks
 */
import * as Comlink from 'comlink'
import { getSource, getSourceKey, type AvailableSourceId } from '~/core/sources/definitions'
import type { SourceKeys } from '~/core/sources/types'
import { createSampleGrid, effectiveZoom, requiredZoom, type SampleGrid, type SampleGridInput } from '~/core/grid/sampleGrid'
import { blendParentEdges, fillMissing, writeFromAncestor, writeTile, type Mosaic, type ParentFilledTile } from '~/core/grid/resample'
import { resampleToGridWasm, subdivideMosaicWasm } from '~/core/grid/resampleWasm'
import { GBS_PLAN_MARGIN_PX, type GbsParams } from '~/core/grid/gbs'
import { planTiles } from './plan'
import type { ZoomCaps } from './region'
import { AuthError, sleep, type FetchOutcome, type SchedulerStats } from './scheduler'
import { emptyMosaic, statsSince, type FetchContext } from './context'

export interface PreviewDemRequest {
  grid: SampleGridInput
  sourceId: AvailableSourceId
  keys: SourceKeys
  /** GBS Oversampling (ADR 0011); steps 0 or absent = Off */
  oversampling?: GbsParams
  /** CS2: the playable map's zoom ceiling is found too (ZoomCaps) */
  cs2?: boolean
}

export interface PreviewDemProgress {
  phase: 'fetching' | 'refetching' | 'assembling' | 'done'
  done: number
  total: number
  /** Fetched zoom */
  zoom: number
  /** Zoom of the resampled mosaic: above `zoom` when GBS Oversampling subdivides it */
  targetZoom: number
  /** Zoom the grid calls for, fractional and uncapped (effectiveZoom) */
  effectiveZoom: number
  /** Preview with GBS Oversampling only: the zoom its DL subdivides up to (the output's required zoom) */
  downloadZoom?: number
}

interface PreviewDemStats {
  /** Fetched zoom */
  zoom: number
  /** Zoom of the resampled mosaic: above `zoom` when GBS Oversampling subdivided it */
  targetZoom: number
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
  /** Preview with GBS Oversampling only: the zoom its DL subdivides up to (the output's required zoom) */
  downloadZoom?: number
}

// Delayed refetch of transient failures (ADR 0012 §6, user decision 2026-12-03)
const REFETCH_DELAYS_MS = [5_000, 10_000]

/**
 * Fetch zoom of a preview with GBS Oversampling: the DL's zoom (the steps below the output's), subdivided up to the
 * preview's zoom only. GBS levels depend on the world position alone, so the preview shows the level the DL passes
 * through (ADR 0011). maxZoom: the area's world ceiling (ZoomCaps). undefined without Oversampling (the required zoom)
 */
export const previewFetchZoom = (request: PreviewDemRequest, grid: SampleGrid, maxZoom: number): number | undefined => {
  const gbs = request.oversampling
  if (!gbs || gbs.steps <= 0) return undefined
  const source = getSource(request.sourceId)
  const output = createSampleGrid({ ...request.grid, previewResolution: request.grid.outputResolution })
  const dlFetch = requiredZoom(output, maxZoom, source.minZoom) - gbs.steps
  return Math.max(Math.min(requiredZoom(grid, maxZoom, source.minZoom), dlFetch), source.minZoom)
}

/**
 * Zoom the DL of a preview with GBS Oversampling subdivides up to: the output's required zoom under the area's world
 * ceiling (ZoomCaps), as the DL takes it. undefined without Oversampling
 */
export const previewDownloadZoom = (request: PreviewDemRequest, maxZoom: number): number | undefined => {
  if (!request.oversampling || request.oversampling.steps <= 0) return undefined
  const output = createSampleGrid({ ...request.grid, previewResolution: request.grid.outputResolution })
  return requiredZoom(output, maxZoom, getSource(request.sourceId).minZoom)
}

/**
 * DEM on any sample grid (preview or DL chunk): fetch, decode, delayed refetch of transient failures, resample.
 * keepMosaic: return the filled mosaic instead of resampling (`data` is empty); a DL chunk worker resamples.
 * fetchZoom: fetch at this zoom (≤ the required one) for GBS Oversampling (ADR 0011), with the plan widened by the
 * pixels the subdivision consumes. Without keepMosaic the mosaic is subdivided with `gbs` up to the required zoom
 * before resampling; with keepMosaic the chunk worker does it. `stats.zoom` is the fetched zoom
 */
export const assembleDem = async (
  ctx: FetchContext,
  grid: SampleGrid,
  sourceId: AvailableSourceId,
  keys: SourceKeys,
  check: () => void,
  opts: {
    onProgress?: (p: PreviewDemProgress) => void
    onInterim?: (r: PreviewDemResult) => void
    keepMosaic?: boolean
    fetchZoom?: number
    gbs?: GbsParams
    /** Zoom ceiling of the area (ZoomCaps); absent: the source's maxZoom */
    maxZoom?: number
  } = {},
): Promise<PreviewDemResult & { mosaic?: Mosaic }> => {
  const { onProgress, onInterim, keepMosaic = false, gbs } = opts
  await ctx.initWasm()
  const t0 = performance.now()
  const statsAtStart = ctx.scheduler.getStats()
  let decodeMs = 0
  ctx.ensureDecoders()

  const source = getSource(sourceId)
  const key = getSourceKey(source, keys)
  const targetZoom = requiredZoom(grid, opts.maxZoom ?? source.maxZoom, source.minZoom)
  const zoom = Math.min(opts.fetchZoom ?? targetZoom, targetZoom)
  const plan = planTiles(grid, zoom, source.tileSize, zoom < targetZoom ? GBS_PLAN_MARGIN_PX : 0)
  const ts = source.tileSize
  const mosaic = emptyMosaic(plan, ts, zoom, source.levelShift?.(zoom) ?? 0)

  const total = plan.tiles.length
  let done = 0
  let fromCache = 0
  let fromParent = 0
  const exactZoom = effectiveZoom(grid)
  const report = (phase: PreviewDemProgress['phase']) =>
    onProgress?.({ phase, done, total, zoom, targetZoom, effectiveZoom: exactZoom })
  report('fetching')

  const cacheKey = (z: number, x: number, y: number) => `${source.id}/${z}/${x}/${y}`

  const getTile = async (z: number, x: number, y: number): Promise<{ tile?: Float32Array, outcome: FetchOutcome['status'] }> => {
    const k = cacheKey(z, x, y)
    const cached = ctx.cache.get(k)
    if (cached) return { tile: cached, outcome: 'ok' }
    const loaded = await ctx.loadRasterTile(source, k, source.url(z, x, y, key))
    check()
    decodeMs += loaded.decodeMs
    return { tile: loaded.tile, outcome: loaded.status }
  }

  type PlannedTile = (typeof plan.tiles)[number]
  const transient: PlannedTile[] = []
  /** Tiles with no data whose ancestor failed for now: the refetch asks for the ancestors only */
  const noData = new Set<PlannedTile>()
  /** Tiles written from an ancestor (their edges are blended once the neighbours are in) */
  const parentFilled: ParentFilledTile[] = []

  const loadOne = async (t: PlannedTile) => {
    const wasCached = ctx.cache.get(cacheKey(t.z, t.x, t.y)) !== undefined
    const { tile, outcome } = noData.has(t) ? { tile: undefined, outcome: 'nodata' as const } : await getTile(t.z, t.x, t.y)
    if (tile) {
      writeTile(mosaic, tile, ts, t.col, t.row)
      if (wasCached) fromCache++
    } else if (outcome === 'nodata') {
      // No data at this zoom: use the nearest ancestor tile of the same source that has data (ADR 0018 §2). A sparse
      // pyramid (Mapterhorn) has no tile where a coarser one already holds the data, e.g. z13+ over the sea
      for (let depth = 1; t.z - depth >= source.minZoom; depth++) {
        const ancestor = await getTile(t.z - depth, t.x >> depth, t.y >> depth)
        if (ancestor.tile) {
          writeFromAncestor(mosaic, ancestor.tile, ts, t.x, t.y, depth, t.col, t.row)
          parentFilled.push({ ...t, depth })
          fromParent++
          break
        }
        if (ancestor.outcome === 'transient') {
          // The ancestor failed for now: refetched with the other transient failures
          noData.add(t)
          transient.push(t)
          return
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

    const finish = (interim: boolean): PreviewDemResult & { mosaic?: Mosaic } => {
      const work = new Float32Array(mosaic.data) // keep the mosaic intact for later refetch
      blendParentEdges({ ...mosaic, data: work }, parentFilled, ts)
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
          effectiveZoom: exactZoom,
          tiles: total,
          fromCache,
          fromParent,
          missingTiles: transient.length,
          filledPixels,
          scheduler: statsSince(statsAtStart, ctx.scheduler.getStats()),
          ms: { total: now - t0, fetchDecode: tResample - tFetch, resample: now - tResample, decode: decodeMs },
        },
      }
    }

    // Refetch transient failures after a delay; show an interim DEM meanwhile
    for (const delay of REFETCH_DELAYS_MS) {
      if (transient.length === 0) break
      report('assembling')
      if (onInterim) {
        const interim = finish(true)
        onInterim(Comlink.transfer(interim, [interim.data.buffer]))
      }
      report('refetching')
      // Ends at once on a cancel (the scheduler's signal), not after the delay
      await sleep(delay, ctx.scheduler.signal)
      check()
      const retry = transient.splice(0)
      await Promise.all(retry.map(loadOne))
    }

    report('assembling')
    const result = finish(false)
    report('done')
    return result
  } catch (error) {
    // Not on a CancelledError: whatever cancelled this build cancelled the scheduler already, and a cancel now could
    // stop the requests of the build that replaced this one
    if (error instanceof AuthError) ctx.scheduler.cancel()
    throw error
  }
}
