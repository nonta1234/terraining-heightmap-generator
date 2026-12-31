/**
 * Land cover of a sample grid from ESA WorldCover 2021 (10 m, CC BY 4.0), for the realistic colors of the preview only:
 * where the ground is bare or sparsely grown it turns into desert, where it is shrubland into dry scrub, and the trees
 * thin out there; lasting snow and glaciers turn white whatever their height; wetlands turn into marsh with few trees,
 * and mangroves into a dense forest down to the shore. Its tree cover places the forests, where the map is known. Built-up areas are left out on purpose: the terrain may get
 * towns of its own (user decision 2026-12-19). Antarctica is not covered. The map tiles of Terrascope's public WMTS (no key) are colored by class, so each pixel is matched to
 * the class colors. A failed tile leaves its part as grass (the colors of before)
 */
import { decode_png } from '~~/wasm/png_lib/pkg'
import { BARE, MANGROVE, NONE, SCRUB, SNOW, TREES, UNKNOWN, WETLAND } from './landCoverBlend'
import { planTiles } from './plan'
import type { FetchContext } from './context'
import type { PreviewPart } from './previewParts'
import type { LandCoverResult } from '~/types/fetch'
import type { SampleGrid } from '~/types/grid'

const URL = (z: number, x: number, y: number) =>
  `https://mapproxy.terrascope.be/mapproxy/wmts/esa-worldcover-map-10m-2021-v2_map/webmercator/${z}/${x}/${y}.png`
const TILE = 256
/**
 * Ground size (m) of a map pixel at least: the classes are blurred anyway (landCoverBlend.ts), and coarser tiles keep the
 * requests few (a 20 km area takes about 4 to 9 tiles at z11)
 */
const MIN_PIXEL_M = 60
const MIN_ZOOM = 1
const MAX_ZOOM = 12

/** WorldCover's class colors (its legend), and what each class becomes */
const PALETTE: [number, number, number, number][] = [
  [0, 100, 0, TREES], // 10 tree cover
  [255, 187, 34, SCRUB], // 20 shrubland
  [255, 255, 76, NONE], // 30 grassland
  [240, 150, 255, NONE], // 40 cropland
  [250, 0, 0, NONE], // 50 built-up
  [180, 180, 180, BARE], // 60 bare / sparse vegetation
  [240, 240, 240, SNOW], // 70 snow and ice
  [0, 100, 200, NONE], // 80 permanent water
  [0, 150, 160, WETLAND], // 90 herbaceous wetland
  [0, 207, 117, MANGROVE], // 95 mangroves
  [250, 230, 160, SCRUB], // 100 moss and lichen
]

const classOf = (r: number, g: number, b: number) => {
  let best = NONE
  let bestD = 40 * 40 * 3 // farther from every class color: not a class pixel (an edge blend, a label)
  for (const [pr, pg, pb, c] of PALETTE) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
    if (d < bestD) {
      bestD = d
      best = c
    }
  }
  return best
}

/** One decoded tile as classes (one byte per pixel) */
const classify = (png: ArrayBuffer) => {
  const rgba = decode_png(new Uint8Array(png))
  const out = new Uint8Array(TILE * TILE).fill(UNKNOWN)
  if (rgba.length < out.length * 4) return out
  const memo = new Map<number, number>()
  for (let i = 0; i < out.length; i++) {
    if (rgba[i * 4 + 3]! < 128) continue // no data
    const r = rgba[i * 4]!
    const g = rgba[i * 4 + 1]!
    const b = rgba[i * 4 + 2]!
    const key = (r << 16) | (g << 8) | b
    let c = memo.get(key)
    if (c === undefined) memo.set(key, c = classOf(r, g, b))
    out[i] = c
  }
  return out
}

/** The tile zoom (256 px tiles) whose pixels are about MIN_PIXEL_M or the grid spacing, whichever is larger */
const zoomOf = (grid: SampleGrid) => {
  // A 256 px tile at zoom z has the pixels of the 512 px world at z - 1
  const metersPerPx0 = 1 / grid.worldPxPerMeter
  const z = Math.floor(Math.log2(metersPerPx0 / Math.max(grid.spacing, MIN_PIXEL_M))) + 1
  return Math.min(Math.max(z, MIN_ZOOM), MAX_ZOOM)
}

/** `part`: the worker for the blending; `heights`: the preview DEM of the same grid, if it comes; without it all bare ground counts toward the dryness */
export const assembleLandCover = async (
  ctx: FetchContext,
  grid: SampleGrid,
  part: PreviewPart,
  check: () => void,
  heights?: Promise<Float32Array | undefined>,
): Promise<LandCoverResult> => {
  await ctx.initWasm()
  const t0 = performance.now()
  const zoom = zoomOf(grid)
  // Planned on the 512 px world one zoom lower, where its pixels are those of the 256 px tiles
  const plan = planTiles(grid, zoom - 1, TILE)
  const cols = plan.tileX1 - plan.tileX0 + 1
  const rows = plan.tileY1 - plan.tileY0 + 1
  const mosaic = new Uint8Array(cols * TILE * rows * TILE).fill(UNKNOWN)
  const mosaicWidth = cols * TILE
  let fromCache = 0
  let missingTiles = 0

  await Promise.all(plan.tiles.map(async (t) => {
    const k = `esa-worldcover/${zoom}/${t.x}/${t.y}`
    let tile = ctx.vectorCache.get(k)
    if (tile) {
      fromCache++
    } else {
      const outcome = await ctx.scheduler.fetch('esa-worldcover', k, URL(zoom, t.x, t.y))
      check()
      if (outcome.status === 'transient') {
        missingTiles++
        return
      }
      try {
        tile = outcome.status === 'ok' ? classify(outcome.bytes) : new Uint8Array(TILE * TILE).fill(UNKNOWN)
      } catch {
        missingTiles++ // not a PNG (an error page): grass there
        return
      }
      ctx.vectorCache.set(k, tile)
    }
    for (let y = 0; y < TILE; y++) mosaic.set(tile.subarray(y * TILE, (y + 1) * TILE), ((t.row * TILE + y) * mosaicWidth) + t.col * TILE)
  }))
  check()

  const dem = await heights
  check()
  const blended = await part.run(w => w.landCover({ data: mosaic, width: mosaicWidth, height: rows * TILE, originX: plan.tileX0 * TILE, originY: plan.tileY0 * TILE, zoom: zoom - 1 }, grid, dem))
  check()
  return { grid, ...blended, stats: { zoom, tiles: plan.tiles.length, fromCache, missingTiles, ms: performance.now() - t0 } }
}
