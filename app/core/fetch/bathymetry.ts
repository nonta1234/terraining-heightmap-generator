/**
 * Seabed of a sample grid from MapTiler Ocean or Mapzen (ADR 0006, ADR 0023): the tiles fetched and decoded, the
 * holes filled (no delayed refetch), B-spline upsampled and limited to ≤ 0 m, or the mosaic itself for a DL chunk.
 * Also the seabed detail fields of a map range (ADR 0006 §2), built once and upsampled by the preview and the DL chunks
 */
import { getSource, getSourceKey } from '~/core/sources/definitions'
import type { BathymetrySourceId, SourceKeys } from '~/types/sources'
import { gridToWorld, requiredZoom } from '~/core/grid/sampleGrid'
import { blendParentEdges, fillMissing, writeFromParent, writeTile } from '~/core/grid/resample'
import { resampleToGridWasm, seabedOnGrid } from '~/core/grid/resampleWasm'
import { buildSeabedDetail, detailGrid, detailNodes, mosaicRelief } from '~/core/water/seabedDetail'
import { planTiles } from './plan'
import { AuthError } from './scheduler'
import { emptyMosaic, type FetchContext } from './context'
import type { BathymetryResult, FetchOutcome, SeabedDetailRequest, TileCount } from '~/types/fetch'
import type { Mosaic, ParentFilledTile, SampleGrid } from '~/types/grid'
import type { SeabedDetailNeed } from '~/types/water'

/** Seabed on any sample grid. With `keepMosaic` the filled mosaic is returned instead (`data` is empty) */
export const assembleBathymetry = async (
  ctx: FetchContext,
  grid: SampleGrid,
  sourceId: BathymetrySourceId,
  keys: SourceKeys,
  check: () => void,
  keepMosaic = false,
  onTiles?: (c: TileCount) => void,
): Promise<BathymetryResult & { mosaic?: Mosaic }> => {
  const source = getSource(sourceId)
  const key = getSourceKey(source, keys)
  const zoom = requiredZoom(grid, source.maxZoom, source.minZoom)
  const plan = planTiles(grid, zoom, source.tileSize)
  const count: TileCount = { done: 0, total: plan.tiles.length }
  onTiles?.({ ...count })
  await ctx.initWasm()
  const t0 = performance.now()
  ctx.ensureDecoders()
  const ts = source.tileSize
  const mosaic = emptyMosaic(plan, ts, zoom, source.levelShift?.(zoom) ?? 0)
  let fromCache = 0
  let fromParent = 0
  let missingTiles = 0
  /** Tiles written from their parent (their edges are blended once every tile is in) */
  const parentFilled: ParentFilledTile[] = []

  const getTile = async (z: number, x: number, y: number): Promise<{ tile?: Float32Array, status: FetchOutcome['status'] }> => {
    const k = `${source.id}/${z}/${x}/${y}`
    const cached = ctx.cache.get(k)
    if (cached) {
      fromCache++
      return { tile: cached, status: 'ok' }
    }
    const loaded = await ctx.loadRasterTile(source, k, source.url(z, x, y, key))
    check()
    return { tile: loaded.tile, status: loaded.status }
  }

  try {
    const loadOne = async (t: (typeof plan.tiles)[number]) => {
      const { tile, status } = await getTile(t.z, t.x, t.y)
      if (tile) {
        writeTile(mosaic, tile, ts, t.col, t.row)
        return
      }
      if (status === 'nodata' && t.z > source.minZoom) {
        const parent = await getTile(t.z - 1, t.x >> 1, t.y >> 1)
        if (parent.tile) {
          writeFromParent(mosaic, parent.tile, ts, t.x, t.y, t.col, t.row)
          parentFilled.push(t)
          fromParent++
          return
        }
      }
      missingTiles++
    }
    await Promise.all(plan.tiles.map(async (t) => {
      await loadOne(t)
      count.done++
      onTiles?.({ ...count })
    }))
    const tResample = performance.now()
    blendParentEdges(mosaic, parentFilled, ts)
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
    if (error instanceof AuthError) ctx.scheduler.cancel()
    throw error
  }
}

/** Seabed detail fields of a map range on their own grid (detailGrid), from the bathymetry mosaic of that range */
export const seabedDetailOf = async (
  ctx: FetchContext,
  area: SeabedDetailRequest['area'],
  sourceId: BathymetrySourceId,
  keys: SourceKeys,
  check: () => void,
  need: SeabedDetailNeed,
) => {
  const g = detailGrid(area)
  const b = await assembleBathymetry(ctx, g, sourceId, keys, check, true)
  const mosaic = b.mosaic!
  const base = resampleToGridWasm(mosaic, g, 'b-spline')
  // The relief feeds the gullies only
  const relief = need.gullies ? resampleToGridWasm(mosaicRelief(mosaic), g, 'b-spline') : null
  check()
  const fields = buildSeabedDetail(base, relief, g, need)
  check()
  return { fields, nodes: detailNodes(g, area) }
}
