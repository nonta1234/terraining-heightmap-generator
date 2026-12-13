/**
 * Water of a sample grid (ADR 0005 §17): the water vector tiles rasterized (type mask, shoreline segments, fresh shores,
 * waterway lines), and for the preview the distance fields, thin water, water lines and the water surface mesh. A DL
 * chunk takes the raster only: its chunk worker builds the fields
 */
import { VectorTile } from 'mapbox-vector-tile'
import { getSourceKey, getWaterSource, type WaterSourceChoice } from '~/core/sources/definitions'
import type { SourceKeys, VectorWaterSource } from '~/core/sources/types'
import { requiredZoom, WORLD_TILE_SIZE, type SampleGrid, type SampleGridInput } from '~/core/grid/sampleGrid'
import { acceptWaterway, classifyWater, WaterRasterizer, type WaterFeature, type WaterwayClass } from '~/core/water/rasterize'
import { WaterMeshBuilder, type WaterMesh } from '~/core/water/polygons'
import type { WaterFields } from '~/core/water/distance'
import { buildWaterFieldsWasm } from '~/core/water/distanceWasm'
import { buildLineDistance, buildThinWater } from '~/core/water/thin'
import { planTiles } from './plan'
import { AuthError } from './scheduler'
import type { FetchContext } from './context'

export interface WaterRequest {
  grid: SampleGridInput
  source: WaterSourceChoice
  keys: SourceKeys
  /** Waterway classes collected as water lines (ADR 0005 §26) */
  lineClasses: WaterwayClass[]
}

export interface WaterResult extends WaterFields {
  grid: SampleGrid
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
    ms: { total: number, fetch: number, rasterize: number, distance: number, thin: number, mesh: number }
  }
}

/** Vector tiles: DEM zoom + 1 for less generalized shorelines (same as Ver2 `waterside` default) */
export const WATER_ZOOM_OFFSET = 1

/** Where the tiles of a water source come from for one Preview or DL: the source, its tile URL and the cache id */
export interface WaterTiles {
  source: VectorWaterSource
  url: (z: number, x: number, y: number) => string
  /** Id of the tiles in the vector cache: the source, and the version of a TileJSON source (no key) */
  cacheId: string
}

/**
 * The tile URLs of a water source. A TileJSON source (OpenFreeMap) is read once here, through the scheduler like its
 * tiles; the caller keeps the result for the whole operation (a DL resolves it once for all its chunks), so one
 * operation never mixes two versions of the planet
 */
export const resolveWaterTiles = async (ctx: FetchContext, choice: WaterSourceChoice, keys: SourceKeys, check: () => void): Promise<WaterTiles> => {
  const source = getWaterSource(choice)
  const key = getSourceKey(source, keys)
  if ('url' in source.tiles) {
    const url = source.tiles.url
    return { source, url: (z, x, y) => url(z, x, y, key), cacheId: source.id }
  }
  const tileJsonUrl = source.tiles.tileJson
  const outcome = await ctx.scheduler.fetch(source.id, source.concurrency, `${source.id}/tilejson`, tileJsonUrl, {
    maxConcurrency: source.maxConcurrency,
  })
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

/**
 * Water vector tiles of a sample grid rasterized (mask, shoreline segments, fresh shores, waterway lines), and the
 * water surface mesh when `mesh` (preview only). The distance fields are built from this by the caller: on this
 * thread for the preview (assembleWater), in the chunk workers for a DL (they are the heavy part)
 */
export const rasterizeWater = async (ctx: FetchContext, grid: SampleGrid, tiles: WaterTiles, lineClasses: WaterwayClass[], check: () => void, mesh: boolean) => {
  const { source } = tiles
  const zoom = Math.min(requiredZoom(grid, source.maxZoom, source.minZoom) + WATER_ZOOM_OFFSET, source.maxZoom)
  const plan = planTiles(grid, zoom, WORLD_TILE_SIZE)
  const rasterizer = new WaterRasterizer(grid, zoom)
  const meshBuilder = mesh ? new WaterMeshBuilder(rasterizer.toGrid) : null
  let fromCache = 0
  let missingTiles = 0
  let rasterizeMs = 0

  try {
    await Promise.all(plan.tiles.map(async (t) => {
      const k = `${tiles.cacheId}/${t.z}/${t.x}/${t.y}`
      let bytes = ctx.vectorCache.get(k)
      if (bytes) {
        fromCache++
      } else {
        const outcome = await ctx.scheduler.fetch(source.id, source.concurrency, k, tiles.url(t.z, t.x, t.y), {
          maxConcurrency: source.maxConcurrency,
        })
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
  choice: WaterSourceChoice,
  keys: SourceKeys,
  lineClasses: WaterwayClass[],
  check: () => void,
): Promise<WaterResult> => {
  await ctx.initWasm()
  const t0 = performance.now()
  const tiles = await resolveWaterTiles(ctx, choice, keys, check)
  const r = await rasterizeWater(ctx, grid, tiles, lineClasses, check, true)
  const tFields = performance.now()
  const { mask, segments, freshShore, lines } = r.raster
  const { rasterizeMs, ...counts } = r.stats
  const fields = buildWaterFieldsWasm(mask, grid.side, grid.spacing, segments)
  check()
  const tDistance = performance.now()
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
      ms: { total: now - t0, fetch: tFields - t0 - rasterizeMs, rasterize: rasterizeMs, distance: tDistance - tFields, thin: tMesh - tDistance, mesh: now - tMesh },
    },
  }
}

/** The buffers of a water result, to transfer it */
export const waterBuffers = (w: WaterResult): ArrayBuffer[] => [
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
