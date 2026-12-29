/**
 * Water of a sample grid (ADR 0005 §17): the water vector tiles rasterized (type mask, shoreline segments, fresh shores,
 * waterway lines), and for the preview the distance fields, thin water, water lines and the water surface mesh. A DL
 * chunk takes the raster only: its chunk worker builds the fields
 */
import { VectorTile } from '@flyxc/vector-tile'
import { getSourceKey, getWaterSource } from '~/core/sources/definitions'
import type { WaterSource, SourceKeys } from '~/types/sources'
import { requiredZoom, WORLD_TILE_SIZE } from '~/core/grid/sampleGrid'
import { acceptWaterway, classifyWater, WaterRasterizer } from '~/core/water/rasterize'
import { WaterMeshBuilder } from '~/core/water/polygons'
import { buildChannelEstuaryWasm, buildWaterFieldsWasm } from '~/core/water/distanceWasm'
import { buildLineDistance, buildThinWater, tightenThinShore } from '~/core/water/thin'
import { waterSurfaceBuffers } from '~/core/preview/waterSurface'
import { planTiles } from './plan'
import { AuthError } from './scheduler'
import type { FetchContext } from './context'
import type { TileCount, WaterResult, WaterTiles } from '~/types/fetch'
import type { SampleGrid } from '~/types/grid'
import type { WaterFeature, WaterwayClass } from '~/types/water'

/** A vector tile holds 4096 positions a side where a raster tile has 512 pixels: as fine as 3 zooms further in */
const VECTOR_TILE_ZOOMS = Math.log2(4096 / WORLD_TILE_SIZE)
/**
 * Zooms above what the positions need (Ver2's `waterside` High; user decision 2026-12-15): lower tiles leave out small
 * water and merge narrow channels, so that land between them turns into water
 */
const WATER_ZOOM_OFFSET = 2

/** Zoom of the water tiles for a grid (as Ver2: from the 4096 positions of a tile, not from 512 px) */
export const waterZoom = (grid: SampleGrid, source: { minZoom: number, maxZoom: number }) =>
  Math.min(Math.max(requiredZoom(grid, Number.POSITIVE_INFINITY) - VECTOR_TILE_ZOOMS + WATER_ZOOM_OFFSET, source.minZoom), source.maxZoom)

/**
 * The tile URLs of a water source. A TileJSON source (OpenFreeMap) is read once here, through the scheduler like its
 * tiles; the caller keeps the result for the whole operation (a DL resolves it once for all its chunks), so one
 * operation never mixes two versions of the planet
 */
export const resolveWaterTiles = async (ctx: FetchContext, choice: WaterSource, keys: SourceKeys, check: () => void): Promise<WaterTiles> => {
  const source = getWaterSource(choice)
  const key = getSourceKey(source, keys)
  if ('url' in source.tiles) {
    const url = source.tiles.url
    return { source, url: (z, x, y) => url(z, x, y, key), cacheId: source.id }
  }
  const tileJsonUrl = source.tiles.tileJson
  const outcome = await ctx.scheduler.fetch(source.id, `${source.id}/tilejson`, tileJsonUrl)
  check()
  if (outcome.status !== 'ok') throw new Error(`${source.label}: the tile index could not be loaded (${outcome.status})`)
  const template = (JSON.parse(new TextDecoder().decode(outcome.bytes)) as { tiles?: unknown }).tiles
  const first = Array.isArray(template) && typeof template[0] === 'string' ? template[0] : ''
  if (!first.includes('{z}') || !first.includes('{x}') || !first.includes('{y}')) throw new Error(`${source.label}: the tile index has no tile URL`)
  return {
    source,
    url: (z, x, y) => first.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)),
    cacheId: `${source.id}@${first}`,
  }
}

/** The water tiles of a sample grid */
const planWater = (grid: SampleGrid, { source }: Pick<WaterTiles, 'source'>) => {
  const zoom = waterZoom(grid, source)
  return { zoom, plan: planTiles(grid, zoom, WORLD_TILE_SIZE) }
}

const waterTileKey = (tiles: WaterTiles, t: { z: number, x: number, y: number }) => `${tiles.cacheId}/${t.z}/${t.x}/${t.y}`

/**
 * Ask for the water tiles of grids ahead of their use, in the order of the grids: OpenFreeMap allows few requests at a
 * time, so they start before everything else (user decision 2026-12-15). rasterizeWater joins the requests still
 * running and takes the others from the cache. Never rejects: failures are left to rasterizeWater
 */
export const prefetchWater = async (ctx: FetchContext, grids: SampleGrid[], ready: Promise<WaterTiles>): Promise<void> => {
  try {
    const tiles = await ready
    await Promise.all(grids.flatMap(grid => planWater(grid, tiles).plan.tiles).map(async (t) => {
      const k = waterTileKey(tiles, t)
      if (ctx.vectorCache.get(k)) return
      const outcome = await ctx.scheduler.fetch(tiles.source.id, k, tiles.url(t.z, t.x, t.y))
      if (outcome.status !== 'transient') ctx.vectorCache.set(k, outcome.status === 'ok' ? new Uint8Array(outcome.bytes) : new Uint8Array(0))
    }))
  } catch {
    // Cancelled, refused or no tile index: the caller of rasterizeWater gets the error
  }
}

/**
 * Water vector tiles of a sample grid rasterized (mask, shoreline segments, fresh shores, waterway lines), and the
 * water surface mesh when `mesh` (preview only). The distance fields are built from this by the caller: on this
 * thread for the preview (assembleWater), in the chunk workers for a DL (they are the heavy part).
 * `onTiles`: the count at the start, then at every tile that is in or given up
 */
export const rasterizeWater = async (ctx: FetchContext, grid: SampleGrid, tiles: WaterTiles, lineClasses: WaterwayClass[], check: () => void, mesh: boolean, onTiles?: (c: TileCount) => void) => {
  const { source } = tiles
  const { zoom, plan } = planWater(grid, tiles)
  const count: TileCount = { done: 0, total: plan.tiles.length }
  onTiles?.({ ...count })
  const rasterizer = new WaterRasterizer(grid, zoom)
  const meshBuilder = mesh ? new WaterMeshBuilder(rasterizer.toGrid) : null
  let fromCache = 0
  let missingTiles = 0
  let rasterizeMs = 0

  try {
    const loadOne = async (t: (typeof plan.tiles)[number]) => {
      const k = waterTileKey(tiles, t)
      let bytes = ctx.vectorCache.get(k)
      if (bytes) {
        fromCache++
      } else {
        const outcome = await ctx.scheduler.fetch(source.id, k, tiles.url(t.z, t.x, t.y))
        check()
        if (outcome.status === 'transient') {
          missingTiles++
          rasterizer.markUnknown(plan.tileX0 + t.col, t.y)
          return
        }
        bytes = outcome.status === 'ok' ? new Uint8Array(outcome.bytes) : new Uint8Array(0)
        ctx.vectorCache.set(k, bytes)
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
    }
    await Promise.all(plan.tiles.map(async (t) => {
      await loadOne(t)
      count.done++
      onTiles?.({ ...count })
    }))
    const raster = rasterizer.finish()
    return {
      raster,
      meshBuilder,
      stats: { lineSegments: raster.lines.length / 4, zoom, tiles: plan.tiles.length, fromCache, missingTiles, rasterizeMs },
    }
  } catch (error) {
    if (error instanceof AuthError) ctx.scheduler.cancel()
    throw error
  }
}

/** Water mask and distance fields on any sample grid */
export const assembleWater = async (
  ctx: FetchContext,
  grid: SampleGrid,
  choice: WaterSource,
  keys: SourceKeys,
  lineClasses: WaterwayClass[],
  check: () => void,
  onTiles?: (c: TileCount) => void,
): Promise<WaterResult> => {
  // The number of tiles is known before the tile index is read
  onTiles?.({ done: 0, total: planWater(grid, { source: getWaterSource(choice) }).plan.tiles.length })
  await ctx.initWasm()
  const t0 = performance.now()
  const tiles = await resolveWaterTiles(ctx, choice, keys, check)
  const r = await rasterizeWater(ctx, grid, tiles, lineClasses, check, true, onTiles)
  const stepDone = (steps: number) => onTiles?.({ done: r.stats.tiles, total: r.stats.tiles, steps })
  const tFields = performance.now()
  const { mask, segments, freshShore, lines } = r.raster
  const { rasterizeMs, ...counts } = r.stats
  const fields = buildWaterFieldsWasm(mask, grid, grid.spacing, segments, stepDone)
  check()
  stepDone(1)
  const tDistance = performance.now()
  const thin = buildThinWater(freshShore, grid, grid.spacing)
  stepDone(1.7)
  tightenThinShore(fields.sdf, mask, thin.banks, grid, grid.spacing)
  const lineDist = buildLineDistance(lines, grid, grid.spacing)
  stepDone(1.9)
  const channelEstuary = buildChannelEstuaryWasm(mask, grid, grid.spacing, { ...thin, lineDist })
  check()
  const tMesh = performance.now()
  const mesh = r.meshBuilder!.finish()
  stepDone(2)
  const now = performance.now()
  return {
    grid,
    mask,
    mesh,
    ...fields,
    thinDist: thin.thinDist,
    thinHalf: thin.thinHalf,
    lineDist,
    channelEstuary,
    stats: {
      ...counts,
      thinPoints: thin.points,
      ms: { total: now - t0, fetch: tFields - t0 - rasterizeMs, rasterize: rasterizeMs, distance: tDistance - tFields, thin: tMesh - tDistance, mesh: now - tMesh },
    },
  }
}

/** The buffers of a water result, to transfer it (each once: the surface may share the polygons' mesh) */
export const waterBuffers = (w: WaterResult): ArrayBuffer[] => [...new Set([
  w.mask.buffer,
  w.sdf.buffer,
  w.toOcean.buffer,
  w.toFresh.buffer,
  w.estuary.buffer,
  w.thinDist.buffer,
  w.thinHalf.buffer,
  w.lineDist.buffer,
  w.channelEstuary.buffer,
  w.mesh.positions.buffer,
  w.mesh.types.buffer,
  w.mesh.indices.buffer,
  ...(w.surface ? waterSurfaceBuffers(w.surface) : []),
] as ArrayBuffer[])]
