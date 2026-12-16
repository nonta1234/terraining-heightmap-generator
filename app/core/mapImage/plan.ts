// Map image size, zoom and tiles (Ver2 CustomizeMapImagePanel / getCustomMapImageWorker, ADR 0016).
// The zoom is the static APIs' zoom (512 px tiles). Images are fetched at @2x, so the image at full detail has
// (sides of the area at zoom 0 in 512 px tiles) · 2^(zoom + 1) pixels ("native" px). Three ways to fetch (method):
// - bearing: static images turned by the bearing (Mapbox; labels stay level). Requested at 1005 × 1005 @2x (2010 px,
//   under MapTiler's 2048 px and Mapbox's 1280 @2x) and laid every 2000 px: the 5 px overlap hides the seams.
//   Auto / Auto takes one image (one request)
// - local: the same static images north up (MapTiler's static API has no bearing), over the box around the rotated
//   area, turned when drawn; labels turn with the map (user decision 2026-12-07). Images that miss the area are skipped
// - xyz: MapTiler raster tiles (256 px @2x = 512 px, one request each, free plan), for a key without static maps
//   (user decision 2026-12-07). The tile zoom is the next whole one at or above full detail; turned when drawn

import { areaInWorldCoords } from '~/utils/areaShape'
import { pixel2lat, pixel2lng } from '~/utils/tiles'
import type { RasterSize } from '~/types/grid'
import type { MapImageArea, MapImageMethod, MapImagePlan, SizingMode, TileRequest } from '~/types/mapImage'

const TILE_STEP = 2000
/** Requested size of a static image (before @2x) */
export const TILE_REQUEST = 1005
const TILE_MARGIN = (TILE_REQUEST * 2 - TILE_STEP) / 2
/** Pixels of an XYZ tile (256 @2x) */
const XYZ_TILE_PX = 512
const XYZ_MAX_ZOOM = 22
export const MAX_IMAGE = 16384
export const ZOOM_RANGE = { min: 0, max: 20 } as const
/** Ver2's caution threshold */
export const MANY_REQUESTS = 1000
/** Hard limit on the images / tiles of one map image, against loading the APIs by mistake */
export const MAX_IMAGES = 2500
/** CS2 playable area inside the world map: a quarter of the side, 0.375 cut off on each side */
export const CS2_PLAYABLE_OFFSET = 0.375

interface MapImageSizing {
  zoomMode: SizingMode
  zoom: number
  sizeMode: SizingMode
  /** Longer side (px) */
  size: number
}

const round2 = (v: number) => Math.round(v * 100) / 100
const floor2 = (v: number) => Math.floor(v * 100 + 1e-9) / 100
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

const nativeAt = (side: number, zoom: number) => side * 2 ** (zoom + 1)
const zoomFor = (side: number, px: number) => Math.log2(px / side) - 1

/** The north-up box around the rotated area */
const boxAround = ({ width, height }: RasterSize, angle: number): RasterSize => {
  const r = angle * Math.PI / 180
  const c = Math.abs(Math.cos(r))
  const s = Math.abs(Math.sin(r))
  return { width: width * c + height * s, height: width * s + height * c }
}

/**
 * Output space (the image, center origin) from world space (north up, center origin, native px): a turn by −angle,
 * as the bearing turns the map. Canvas transform: (cos, sin, −sin, cos)
 */
const turnOf = (angle: number) => {
  const r = -angle * Math.PI / 180
  return { cos: Math.cos(r), sin: Math.sin(r) }
}

/** A world rectangle touches the rotated area of half sides hw, hh (separating axes: world axes, then the area's) */
const touches = (x0: number, y0: number, x1: number, y1: number, hw: number, hh: number, cos: number, sin: number) => {
  const reachX = hw * Math.abs(cos) + hh * Math.abs(sin)
  const reachY = hw * Math.abs(sin) + hh * Math.abs(cos)
  if (x1 <= -reachX || x0 >= reachX || y1 <= -reachY || y0 >= reachY) return false
  let u0 = Infinity
  let u1 = -Infinity
  let v0 = Infinity
  let v1 = -Infinity
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as const) {
    const u = x * cos - y * sin
    const v = x * sin + y * cos
    u0 = Math.min(u0, u)
    u1 = Math.max(u1, u)
    v0 = Math.min(v0, v)
    v1 = Math.max(v1, v)
  }
  return !(u1 <= -hw || u0 >= hw || v1 <= -hh || v0 >= hh)
}

interface Frame extends RasterSize {
  /** Center in the 1024 px world at zoom 0 */
  cx: number
  cy: number
}

const frameOf = (a: MapImageArea): Frame => {
  const w = areaInWorldCoords(a.lng, a.lat, a.sizeKm, a.heightKm, 1024)
  // Width and height at zoom 0 in 512 px tiles
  const k = (1 - 2 * a.offset) / 2
  return { cx: w.centerX, cy: w.centerY, width: w.width * k, height: w.height * k }
}

/** Whole tile zoom with at least the detail of the zoom */
const xyzZoomOf = (zoom: number) => Math.min(XYZ_MAX_ZOOM, Math.ceil(zoom + 1 - 1e-9))

/** One cell of a grid: where it is drawn and what it fetches */
interface Cell {
  /** Index in the grid, row by row (the progress squares) */
  index: number
  /** Top-left of the drawn square from the area's center (native px), in output space (bearing) or world space */
  x: number
  y: number
  /** World offset of the center from the area's center (native px) */
  wx: number
  wy: number
  /** XYZ tile */
  tile?: { z: number, x: number, y: number }
}

interface Grid {
  cols: number
  rows: number
  /** Drawn side of a cell (native px), overlap included */
  drawSide: number
  cells: Cell[]
}

/** Static images across a range (native px) */
const staticGrid = ({ width, height }: RasterSize) => {
  const count = (px: number) => Math.max(1, Math.ceil(px / TILE_STEP - 1e-9))
  return { cols: count(width), rows: count(height) }
}

const gridOf = (f: Frame, a: MapImageArea, method: MapImageMethod, zoom: number, native: RasterSize): Grid => {
  const hw = native.width / 2
  const hh = native.height / 2
  const box = boxAround(native, a.angle)
  const { cos, sin } = turnOf(a.angle)
  const out: Cell[] = []
  if (method === 'xyz') {
    const tz = xyzZoomOf(zoom)
    const n = 2 ** tz
    // Native px per tile, and half a tile pixel of overlap: rotated edges are antialiased and would show the seams
    const side = 1024 * 2 ** (zoom - tz)
    const bleed = side / XYZ_TILE_PX / 2
    const reachX = box.width / 2
    const reachY = box.height / 2
    const cx = f.cx * 2 ** zoom
    const cy = f.cy * 2 ** zoom
    const kx0 = Math.floor((cx - reachX) / side)
    const kx1 = Math.ceil((cx + reachX) / side) - 1
    const ky0 = Math.max(0, Math.floor((cy - reachY) / side))
    const ky1 = Math.min(n - 1, Math.ceil((cy + reachY) / side) - 1)
    const cols = kx1 - kx0 + 1
    const rows = ky1 - ky0 + 1
    for (let ky = ky0; ky <= ky1; ky++) {
      for (let kx = kx0; kx <= kx1; kx++) {
        const x = kx * side - cx
        const y = ky * side - cy
        if (!touches(x, y, x + side, y + side, hw, hh, cos, sin)) continue
        out.push({
          index: (ky - ky0) * cols + (kx - kx0),
          x: x - bleed,
          y: y - bleed,
          wx: x + side / 2,
          wy: y + side / 2,
          // Across the antimeridian
          tile: { z: tz, x: ((kx % n) + n) % n, y: ky },
        })
      }
    }
    return { cols, rows, drawSide: side + bleed * 2, cells: out }
  }
  const local = method === 'local'
  const { cols, rows } = staticGrid(local ? box : native)
  // Bearing: from the image's top-left corner; local: centered on the area
  const ox = local ? -cols * TILE_STEP / 2 : -hw
  const oy = local ? -rows * TILE_STEP / 2 : -hh
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = ox + col * TILE_STEP
      const y = oy + row * TILE_STEP
      if (local && !touches(x - TILE_MARGIN, y - TILE_MARGIN, x + TILE_STEP + TILE_MARGIN, y + TILE_STEP + TILE_MARGIN, hw, hh, cos, sin)) continue
      const mx = x + TILE_STEP / 2
      const my = y + TILE_STEP / 2
      out.push({
        index: row * cols + col,
        x: x - TILE_MARGIN,
        y: y - TILE_MARGIN,
        // Bearing: the output offset turned back into the world
        wx: local ? mx : mx * cos + my * sin,
        wy: local ? my : my * cos - mx * sin,
      })
    }
  }
  return { cols, rows, drawSide: TILE_REQUEST * 2, cells: out }
}

/** Tiles of a grid far over the limit are not listed (the plan is refused anyway) */
const gridCount = (f: Frame, a: MapImageArea, method: MapImageMethod, zoom: number, native: RasterSize) => {
  const range = method === 'bearing' ? native : boxAround(native, a.angle)
  const step = method === 'xyz' ? 1024 * 2 ** (zoom - xyzZoomOf(zoom)) : TILE_STEP
  const count = (Math.ceil(range.width / step) + 1) * (Math.ceil(range.height / step) + 1)
  return count > MAX_IMAGES * 4 ? count : gridOf(f, a, method, zoom, native).cells.length
}

/**
 * Resolves Auto into numbers (the panel shows them in the disabled fields). Rotation 0 needs no local turn: local
 * becomes bearing
 */
export const planMapImage = (a: MapImageArea, s: MapImageSizing, wanted: MapImageMethod = 'bearing'): MapImagePlan => {
  const method: MapImageMethod = wanted === 'local' && a.angle === 0 ? 'bearing' : wanted
  const f = frameOf(a)
  const side = Math.max(f.width, f.height)
  let zoom: number
  let size: number
  if (s.zoomMode === 'auto' && s.sizeMode === 'auto') {
    // Static images: down, so that the area (for local, the box around it) fits one request. Tiles: about the same
    // image size as a static one
    const { width, height } = method === 'local' ? boxAround(f, a.angle) : f
    zoom = clamp(floor2(zoomFor(Math.max(width, height), TILE_STEP)), ZOOM_RANGE.min, ZOOM_RANGE.max)
    size = Math.round(nativeAt(side, zoom))
  } else if (s.zoomMode === 'auto') {
    size = clamp(Math.round(s.size), 1, MAX_IMAGE)
    zoom = clamp(round2(zoomFor(side, size)), ZOOM_RANGE.min, ZOOM_RANGE.max)
  } else {
    zoom = clamp(round2(s.zoom), ZOOM_RANGE.min, ZOOM_RANGE.max)
    size = s.sizeMode === 'auto'
      ? Math.round(nativeAt(side, zoom))
      : Math.round(s.size)
  }
  size = clamp(size, 1, MAX_IMAGE)
  const native = { width: nativeAt(f.width, zoom), height: nativeAt(f.height, zoom) }
  const px = (v: number) => Math.max(1, Math.round(size * v / side))
  return { method, zoom, size, width: px(f.width), height: px(f.height), native, images: gridCount(f, a, method, zoom, native) }
}

interface TileLayout {
  cols: number
  rows: number
  /** Drawn side of each tile (native px) */
  drawSide: number
  /** Tiles to fetch; the indexes not listed are skipped (outside the rotated area) */
  tiles: TileRequest[]
  /** Canvas transform from the tile offsets to the image (px): (a, b, c, d) of setTransform, then the center */
  transform: [number, number, number, number]
}

export const tileLayout = (a: MapImageArea, plan: MapImagePlan): TileLayout => {
  const f = frameOf(a)
  const g = gridOf(f, a, plan.method, plan.zoom, plan.native)
  const zs = 2 ** plan.zoom
  const { cos, sin } = turnOf(a.angle)
  const k = plan.size / Math.max(plan.native.width, plan.native.height)
  return {
    cols: g.cols,
    rows: g.rows,
    drawSide: g.drawSide,
    tiles: g.cells.map(c => ({
      index: c.index,
      x: c.x,
      y: c.y,
      lng: pixel2lng(f.cx * zs + c.wx, plan.zoom, 1024),
      lat: pixel2lat(f.cy * zs + c.wy, plan.zoom, 1024),
      tile: c.tile,
    })),
    transform: plan.method === 'bearing' ? [k, 0, 0, k] : [k * cos, k * sin, -k * sin, k * cos],
  }
}

/** Static API bearing: 0–360 */
export const bearingOf = (angle: number) => angle >= 0 ? angle : angle + 360

/** OpenFreeMap's highest tile zoom (above it MapLibre scales the z14 tiles) */
const OFM_MAX_TILE_ZOOM = 14
/** Style, TileJSON, sprites, a few glyph ranges and the Natural Earth relief of a style */
const OFM_STYLE_REQUESTS = 10

/**
 * OpenFreeMap: requests of a map image (an estimate). MapLibre draws the sections of the `bearing` grid with 512 px
 * vector tiles at the whole zoom below the plan's (at most 14); together they cover the sections' rectangle, turned in
 * the world as the bearing turns it
 */
export const ofmRequestEstimate = (a: MapImageArea, plan: MapImagePlan) => {
  const f = frameOf(a)
  const tz = clamp(Math.floor(plan.zoom), 0, OFM_MAX_TILE_ZOOM)
  // Native px per tile, and the half sides of the rectangle the sections cover
  const side = 1024 * 2 ** (plan.zoom - tz)
  const { cols, rows } = staticGrid(plan.native)
  const hw = cols * TILE_STEP / 2 + TILE_MARGIN
  const hh = rows * TILE_STEP / 2 + TILE_MARGIN
  const { cos, sin } = turnOf(a.angle)
  const box = boxAround({ width: hw, height: hh }, a.angle)
  const cx = f.cx * 2 ** plan.zoom
  const cy = f.cy * 2 ** plan.zoom
  const n = 2 ** tz
  let tiles = 0
  for (let ky = Math.max(0, Math.floor((cy - box.height) / side)); ky <= Math.min(n - 1, Math.ceil((cy + box.height) / side) - 1); ky++) {
    for (let kx = Math.floor((cx - box.width) / side); kx <= Math.ceil((cx + box.width) / side) - 1; kx++) {
      const x = kx * side - cx
      const y = ky * side - cy
      if (touches(x, y, x + side, y + side, hw, hh, cos, sin)) tiles++
    }
  }
  return tiles + OFM_STYLE_REQUESTS
}
