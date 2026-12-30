/**
 * Zoom ceilings of a source with regional zooms (ADR 0018 §4; Mapterhorn): what the regions under an area offer
 * (zoomCap, from the regional files' headers) and what the fetch can really use (settleZoom: one zoom lower while land
 * tiles are missing at it). The whole range takes one zoom, so no level steps show inside it
 */
import { createSampleGrid, requiredZoom } from '~/core/grid/sampleGrid'
import { planTiles } from './plan'
import { AuthError } from './scheduler'
import type { ArchiveTiles } from './archiveTiles'
import type { FetchContext } from './context'
import type { ZoomCaps } from '~/types/fetch'
import type { SampleGrid, SampleGridInput } from '~/types/grid'
import type { RasterDemSource } from '~/types/sources'

/** A region tile without a regional file over the open sea: it holds no land, so it limits nothing */
const OPEN_SEA = Number.POSITIVE_INFINITY

/**
 * Max zoom of one region tile: from its regional file's header; without a file, the source's maxZoom over land and
 * nothing over the open sea (the source has no tile at the region zoom there: a sparse pyramid). Failures give the
 * source's maxZoom and are not remembered
 */
const regionMaxZoom = async (ctx: FetchContext, source: RasterDemSource, x: number, y: number, check: () => void): Promise<number> => {
  const regional = source.regional!
  const k = `${regional.connection}/${regional.zoom}/${x}/${y}`
  const known = ctx.regionMaxZoom.get(k)
  if (known !== undefined) return known
  let max: number
  try {
    const outcome = await ctx.scheduler.fetch(regional.connection, k, regional.url(x, y), { range: regional.range })
    check()
    if (outcome.status === 'transient') return source.maxZoom
    if (outcome.status === 'ok') {
      max = Math.max(regional.parse(outcome.bytes) ?? source.maxZoom, source.maxZoom)
    } else {
      // No regional file: land without detail, or the open sea
      const tk = `${source.id}/${regional.zoom}/${x}/${y}`
      const status = await ctx.probeRasterTile(source, tk, source.url(regional.zoom, x, y, ''))
      check()
      if (status === 'transient') return source.maxZoom
      max = status === 'nodata' ? OPEN_SEA : source.maxZoom
    }
  } catch (e) {
    // A refused header request leaves the zoom at the guaranteed one; the tiles themselves may still come
    if (e instanceof AuthError) return source.maxZoom
    throw e
  }
  ctx.regionMaxZoom.set(k, max)
  return max
}

/** Lowest max zoom of the region tiles under a grid (a range across regions takes the lower one) */
const capOf = async (ctx: FetchContext, source: RasterDemSource, grid: SampleGrid, check: () => void) => {
  const regional = source.regional!
  const tiles = planTiles(grid, regional.zoom, source.tileSize).tiles
  const maxes = await Promise.all(tiles.map(t => regionMaxZoom(ctx, source, t.x, t.y, check)))
  const cap = Math.min(...maxes)
  return Number.isFinite(cap) ? cap : source.maxZoom
}

/**
 * Zoom ceilings of an area for a Preview (and its DL): the source's maxZoom unless it has regional zooms and the
 * output needs more. CS2: the playable map (central quarter, same resolution) is asked on its own
 */
export const zoomCaps = async (
  ctx: FetchContext,
  source: RasterDemSource,
  input: SampleGridInput,
  cs2: boolean,
  check: () => void,
): Promise<ZoomCaps> => {
  const capFor = async (sizeKm: number) => {
    if (!source.regional) return source.maxZoom
    const output = createSampleGrid({ ...input, sizeKm, previewResolution: Number.POSITIVE_INFINITY })
    if (requiredZoom(output, Number.POSITIVE_INFINITY, source.minZoom) <= source.maxZoom) return source.maxZoom
    return capOf(ctx, source, output, check)
  }
  const [world, playable] = await Promise.all([capFor(input.sizeKm), cs2 ? capFor(input.sizeKm / 4) : undefined])
  return playable === undefined ? { world } : { world, playable }
}

/**
 * Tiles checked at a time by settleZoom when they are only checked: what may be asked for nothing when a land tile is
 * missing. Tiles that are kept go all at once: each group waits for its slowest tile, seconds when the CDN has none
 */
const SETTLE_BATCH = 64

/** Share of land (non-zero) pixels the source needs before a missing tile counts as land */
const LAND_SHARE = 0.1

/** Share of non-zero pixels in the part of an ancestor tile that covers a child `depth` levels down */
const landShare = (ancestor: Float32Array, tileSize: number, x: number, y: number, depth: number) => {
  const scale = 2 ** depth
  const part = Math.max(1, tileSize / scale)
  const x0 = (x % scale) * part
  const y0 = (y % scale) * part
  let land = 0
  for (let j = y0; j < y0 + part; j++) {
    for (let i = x0; i < x0 + part; i++) {
      if (ancestor[j * tileSize + i] !== 0) land++
    }
  }
  return land / (part * part)
}

/**
 * Highest zoom ≤ `zoom` at which no land tile of the grid is missing (user decision 2026-12-12): a regional file's max
 * zoom does not cover its whole region (Switzerland: z18 in the header, z17 at Zermatt), and a land tile filled from a
 * coarser ancestor would mix levels. Over the sea, missing tiles are expected (0 m in the ancestor) and do not count.
 * Only above the source's maxZoom. Tiles that all fit the cache are decoded right away, so the fetch that follows finds
 * them there; more are only checked. The ancestors of missing ones are decoded and cached. With a DL's `archive` its
 * directories answer, without tile requests
 */
export const settleZoom = async (
  ctx: FetchContext,
  source: RasterDemSource,
  grid: SampleGrid,
  zoom: number,
  check: () => void,
  archive?: ArchiveTiles | null,
  /** Share of the check done, 0–1: a lower zoom after a missing tile takes what is left */
  onProgress?: (share: number) => void,
): Promise<number> => {
  const ts = source.tileSize
  let share = 0
  for (let z = zoom; z > source.maxZoom; z--) {
    // Nearest to the center first (planTiles)
    const tiles = planTiles(grid, z, ts).tiles
    // Not for a DL's archive: its directories answer without a tile
    const keep = !archive && ctx.holdsTiles(tiles.length, ts)
    const batch = keep ? tiles.length : SETTLE_BATCH
    let landMissing = false
    const start = share
    let checked = 0
    const ancestorOf = async (tz: number, x: number, y: number) => {
      const k = `${source.id}/${tz}/${x}/${y}`
      const cached = ctx.cache.get(k)
      if (cached) return { tile: cached, status: 'ok' as const }
      const loaded = await ctx.loadRasterTile(source, k, source.url(tz, x, y, ''), archive ? () => archive.fetch({ z: tz, x, y }) : undefined)
      check()
      return loaded
    }
    const settleOne = async (t: (typeof tiles)[number]) => {
      const k = `${source.id}/${t.z}/${t.x}/${t.y}`
      const url = source.url(t.z, t.x, t.y, '')
      const own = keep && !ctx.cache.get(k)
        ? (await ctx.loadRasterTile(source, k, url)).status
        : await ctx.probeRasterTile(source, k, url, archive ? () => archive.probe(t) : undefined)
      check()
      // A transient failure tells nothing: the fetch refetches it later
      if (own !== 'nodata') return
      for (let depth = 1; t.z - depth >= source.minZoom && !landMissing; depth++) {
        const ancestor = await ancestorOf(t.z - depth, t.x >> depth, t.y >> depth)
        if (ancestor.status === 'transient') return
        if (!ancestor.tile) continue
        if (landShare(ancestor.tile, ts, t.x, t.y, depth) > LAND_SHARE) landMissing = true
        return
      }
    }
    for (let i = 0; i < tiles.length && !landMissing; i += batch) {
      await Promise.all(tiles.slice(i, i + batch).map(async (t) => {
        await settleOne(t)
        share = start + (1 - start) * ++checked / tiles.length
        onProgress?.(share)
      }))
    }
    if (!landMissing) return z
  }
  return Math.min(zoom, source.maxZoom)
}
