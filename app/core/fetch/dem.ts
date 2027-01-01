/**
 * The DEM of a sample grid (ADR 0012): the tiles of the source fetched through the shared scheduler and decoded, the
 * transient failures fetched again after a delay (an interim result meanwhile), the holes filled, then resampled (after
 * Upsampling when the zoom to reach is above the fetched one, ADR 0029). For the preview and the DL chunks
 */
import * as Comlink from 'comlink'
import { getSource, getSourceKey } from '~/core/sources/definitions'
import type { RasterDemSource, RasterDemSourceId, SourceKeys } from '~/types/sources'
import { effectiveZoom } from '~/core/grid/sampleGrid'
import { blendParentEdges, fillMissing, writeFromAncestor, writeTile } from '~/core/grid/resample'
import { GBS_DEFAULTS } from '~/core/grid/gbs'
import { demPlanMargin } from '~/core/grid/heightStep'
import { planTiles } from './plan'
import { AuthError, sleep } from './scheduler'
import { emptyMosaic, statsSince, type FetchContext } from './context'
import type { ArchiveTiles } from './archiveTiles'
import type { DemProgress, FetchOutcome, PreviewDemResult, TileCoord } from '~/types/fetch'
import type { GbsParams, Interpolation, Mosaic, ParentFilledTile, SampleGrid, TerrainZoom } from '~/types/grid'

// Delayed refetch of transient failures (ADR 0012 §6, user decision 2026-12-03)
const REFETCH_DELAYS_MS = [5_000, 10_000]

/**
 * Fetch tiles of a keyless source into the cache ahead of assembleDem, which joins the requests still running. No more
 * than the cache holds. Never rejects: failures are left to assembleDem
 */
export const prefetchDem = async (ctx: FetchContext, source: RasterDemSource, tiles: TileCoord[]): Promise<void> => {
  if (!ctx.holdsTiles(tiles.length, source.tileSize)) return
  await Promise.allSettled(tiles.map(async (t) => {
    const k = `${source.id}/${t.z}/${t.x}/${t.y}`
    if (!ctx.cache.get(k)) await ctx.loadRasterTile(source, k, source.url(t.z, t.x, t.y, ''))
  }))
}

/**
 * DEM on any sample grid (preview or DL chunk): fetch, decode, delayed refetch of transient failures, resample.
 * keepMosaic: return the filled mosaic instead of resampling (`data` is empty); a DL chunk worker resamples.
 * zooms: the zoom to fetch and the one Upsampling reaches (core/grid/zoom.ts); the plan is widened by
 * the pixels that the subdivision and the smoothing of the height steps need (demPlanMargin). Without keepMosaic the mosaic is subdivided with `gbs` before resampling; with
 * keepMosaic the chunk worker does it. `stats.zoom` is the fetched zoom
 */
export const assembleDem = async (
  ctx: FetchContext,
  grid: SampleGrid,
  sourceId: RasterDemSourceId,
  keys: SourceKeys,
  zooms: Pick<TerrainZoom, 'fetched' | 'reached'>,
  check: () => void,
  opts: {
    onProgress?: (p: DemProgress) => void
    onInterim?: (r: PreviewDemResult) => void
    keepMosaic?: boolean
    gbs?: GbsParams
    interpolation: Interpolation
    /** DL: the tiles come from the source's archives */
    archive?: ArchiveTiles | null
  },
): Promise<PreviewDemResult & { mosaic?: Mosaic }> => {
  const { onProgress, onInterim, keepMosaic = false, gbs, interpolation, archive } = opts
  await ctx.initWasm()
  const t0 = performance.now()
  const statsAtStart = ctx.scheduler.getStats()
  let decodeMs = 0
  ctx.ensureDecoders()

  const source = getSource(sourceId)
  const key = getSourceKey(source, keys)
  const { fetched: zoom, reached: reachedZoom } = zooms
  const plan = planTiles(grid, zoom, source.tileSize, demPlanMargin(source, zooms), interpolation)
  // Opened before the tiles are in, so that the workers are ready by then
  const terrain = keepMosaic ? undefined : ctx.parts.openTerrain()
  const ts = source.tileSize
  const mosaic: Mosaic = { ...emptyMosaic(plan, ts, zoom, source.levelShift?.(zoom) ?? 0), heightStep: source.heightStep?.(zoom) }

  const total = plan.tiles.length
  let done = 0
  /** Steps done after the tiles: holes filled, resampled */
  let steps = 0
  let fromCache = 0
  let fromParent = 0
  const exactZoom = effectiveZoom(grid)
  const report = (phase: DemProgress['phase']) =>
    onProgress?.({ phase, done, total, steps, zoom, reachedZoom, effectiveZoom: exactZoom })
  report('fetching')

  const cacheKey = (z: number, x: number, y: number) => `${source.id}/${z}/${x}/${y}`

  const getTile = async (z: number, x: number, y: number): Promise<{ tile?: Float32Array, outcome: FetchOutcome['status'] }> => {
    const k = cacheKey(z, x, y)
    const cached = ctx.cache.get(k)
    if (cached) return { tile: cached, outcome: 'ok' }
    const loaded = await ctx.loadRasterTile(source, k, source.url(z, x, y, key), archive ? () => archive.fetch({ z, x, y }) : undefined)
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

    const finish = async (interim: boolean): Promise<PreviewDemResult & { mosaic?: Mosaic }> => {
      const work = interim ? new Float32Array(mosaic.data) : mosaic.data // keep the mosaic intact for the refetch
      blendParentEdges({ ...mosaic, data: work }, parentFilled, ts)
      const filledPixels = fillMissing(work, mosaic.width, mosaic.height)
      const step = () => {
        if (interim) return
        steps++
        report('assembling')
      }
      step()
      const tResample = performance.now()
      const filled = { ...mosaic, data: work }
      const data = await terrain?.upsample(filled, grid, { ...GBS_DEFAULTS, ...gbs, steps: reachedZoom - zoom }, interpolation) ?? new Float32Array(0)
      check()
      step()
      const now = performance.now()
      return {
        grid,
        data,
        ...(keepMosaic ? { mosaic: filled } : {}),
        interim,
        stats: {
          zoom,
          reachedZoom,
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
      report('refetching')
      if (onInterim) {
        const interim = await finish(true)
        onInterim(Comlink.transfer(interim, [interim.data.buffer]))
      }
      // Ends at once on a cancel (the scheduler's signal), not after the delay
      await sleep(delay, ctx.scheduler.signal)
      check()
      const retry = transient.splice(0)
      await Promise.all(retry.map(loadOne))
    }

    report('assembling')
    const result = await finish(false)
    report('done')
    return result
  } catch (error) {
    // Not on a CancelledError: whatever cancelled this build cancelled the scheduler already, and a cancel now could
    // stop the requests of the build that replaced this one
    if (error instanceof AuthError) ctx.scheduler.cancel()
    throw error
  } finally {
    terrain?.end()
  }
}
