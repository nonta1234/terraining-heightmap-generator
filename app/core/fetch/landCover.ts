/**
 * Land cover of a sample grid from ESA WorldCover 2021 (10 m, CC BY 4.0), for the realistic colors of the preview only:
 * where the ground is bare or sparsely grown it turns into desert, where it is shrubland into dry scrub, and the trees
 * thin out there; lasting snow and glaciers turn white whatever their height; wetlands turn into marsh with few trees,
 * and mangroves into a dense forest down to the shore. Its tree cover places the forests, where the map is known. Built-up areas are left out on purpose: the terrain may get
 * towns of its own (user decision 2026-12-19). Antarctica is not covered. The map tiles of Terrascope's public WMTS (no key) are colored by class, so each pixel is matched to
 * the class colors. A failed tile leaves its part as grass (the colors of before)
 */
import { decode_png } from '~~/wasm/png_lib/pkg'
import { gridToWorld } from '~/core/grid/sampleGrid'
import { treeLineAt } from '~/core/preview/treeLine'
import { planTiles } from './plan'
import type { FetchContext } from './context'
import type { LandCoverResult } from '~/types/fetch'
import type { SampleGrid } from '~/types/grid'

const URL = (z: number, x: number, y: number) =>
  `https://mapproxy.terrascope.be/mapproxy/wmts/esa-worldcover-map-10m-2021-v2_map/webmercator/${z}/${x}/${y}.png`
const TILE = 256
/**
 * Ground size (m) of a map pixel at least: the classes are blurred over BLUR_M anyway, and coarser tiles keep the
 * requests few (a 20 km area takes about 4 to 9 tiles at z11)
 */
const MIN_PIXEL_M = 60
const MIN_ZOOM = 1
const MAX_ZOOM = 12
/** Radius (m) of the blur over the class edges (two box passes), so that desert and grass fade into each other */
const BLUR_M = 150
/** The same for the tree cover: the edges of a forest are sharper, and small woods keep most of their density. Wide enough to hide the map pixels (60 m and more) */
const TREE_BLUR_M = 90
/**
 * Radius (m) over which the share of desert and scrub tells how dry the land is: WorldCover's grassland is green
 * meadow in a wet climate and dry steppe in an arid one, and only the surroundings tell them apart
 */
const ARID_M = 3000
/**
 * Bare ground counts toward the dryness only this far (m) below the tree line: above it, bare rock is the mountains,
 * not a dry climate, and the valleys under them stay green
 */
const ARID_BELOW_TREE_LINE_M = 300

/** Classes kept: everything else (grass, fields, towns, water) stays as the colors of before */
const NONE = 0
const BARE = 1
const SCRUB = 2
const SNOW = 3
const WETLAND = 4
const MANGROVE = 5
const TREES = 6
/** No map there (a failed tile, outside the coverage): the trees are placed as without land cover */
const UNKNOWN = 7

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

/** Two box passes of radius r over the grid, in place */
const blur = (data: Float32Array, width: number, height: number, r: number) => {
  const tmp = new Float32Array(Math.max(width, height))
  const pass = (n: number, count: number, at: (line: number, k: number) => number) => {
    for (let line = 0; line < count; line++) {
      let sum = 0
      for (let k = -r; k <= r; k++) sum += data[at(line, Math.min(Math.max(k, 0), n - 1))]!
      for (let k = 0; k < n; k++) {
        tmp[k] = sum / (2 * r + 1)
        sum += data[at(line, Math.min(k + r + 1, n - 1))]! - data[at(line, Math.max(k - r, 0))]!
      }
      for (let k = 0; k < n; k++) data[at(line, k)] = tmp[k]!
    }
  }
  for (let i = 0; i < 2; i++) {
    pass(width, height, (y, x) => y * width + x)
    pass(height, width, (x, y) => y * width + x)
  }
}

/** `heights`: the preview DEM of the same grid, if it comes; without it all bare ground counts toward the dryness */
export const assembleLandCover = async (
  ctx: FetchContext,
  grid: SampleGrid,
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

  const { map } = gridToWorld(grid, zoom - 1)
  const { width, height } = grid
  const bare = new Float32Array(width * height)
  const scrub = new Float32Array(width * height)
  const snow = new Float32Array(width * height)
  const wetland = new Float32Array(width * height)
  const mangrove = new Float32Array(width * height)
  const trees = new Float32Array(width * height)
  const known = new Float32Array(width * height)
  const ox = plan.tileX0 * TILE
  const oy = plan.tileY0 * TILE
  const mosaicHeight = rows * TILE
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const w = map(i, j)
      const x = Math.floor(w.x) - ox
      const y = Math.floor(w.y) - oy
      if (x < 0 || y < 0 || x >= mosaicWidth || y >= mosaicHeight) continue
      const c = mosaic[y * mosaicWidth + x]
      if (c === BARE) bare[j * width + i] = 1
      else if (c === SCRUB) scrub[j * width + i] = 1
      else if (c === SNOW) snow[j * width + i] = 1
      else if (c === WETLAND) wetland[j * width + i] = 1
      else if (c === MANGROVE) mangrove[j * width + i] = 1
      else if (c === TREES) trees[j * width + i] = 1
      if (c !== UNKNOWN) known[j * width + i] = 1
    }
  }
  const dem = await heights
  check()
  const lowest = treeLineAt(grid.lat) - ARID_BELOW_TREE_LINE_M
  const withHeights = dem?.length === width * height
  const arid = new Float32Array(width * height)
  for (let i = 0; i < arid.length; i++) arid[i] = (withHeights && dem[i]! > lowest ? 0 : bare[i]!) + scrub[i]!
  // How dry the whole area is: the share of desert and scrub over its inner samples
  let aridSum = 0
  for (let j = grid.padding; j < grid.padding + grid.ny; j++) {
    for (let i = grid.padding; i < grid.padding + grid.nx; i++) aridSum += arid[j * width + i]!
  }
  const aridity = aridSum / (grid.nx * grid.ny)
  const r = Math.max(1, Math.round(BLUR_M / grid.spacing / 2))
  blur(bare, width, height, r)
  blur(scrub, width, height, r)
  blur(snow, width, height, r)
  blur(wetland, width, height, r)
  blur(mangrove, width, height, r)
  const rt = Math.max(1, Math.round(TREE_BLUR_M / grid.spacing / 2))
  blur(trees, width, height, rt)
  blur(known, width, height, rt)
  blur(arid, width, height, Math.max(1, Math.round(ARID_M / grid.spacing / 2)))
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = Math.round(bare[i]! * 255)
    data[i * 4 + 1] = Math.round(scrub[i]! * 255)
    data[i * 4 + 2] = Math.round(arid[i]! * 255)
    data[i * 4 + 3] = Math.round(snow[i]! * 255)
  }
  const wet = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    wet[i * 4] = Math.round(wetland[i]! * 255)
    wet[i * 4 + 1] = Math.round(mangrove[i]! * 255)
    wet[i * 4 + 2] = Math.round(trees[i]! * 255)
    wet[i * 4 + 3] = Math.round(known[i]! * 255)
  }
  return { grid, data, wet, aridity, stats: { zoom, tiles: plan.tiles.length, fromCache, missingTiles, ms: performance.now() - t0 } }
}
