// Ver3 map: marks on the area frame (user decision 2026-12-06: type C). Rotate: a knob on a stem above the middle of
// the top edge (it also shows which way is up in the heightmap); its symbol layer is the 'rotateArea' hit layer of
// MapBox.vue. Resize: white squares on the other edge midpoints and white circles on the corners (the hit area is the
// whole edge, sideLines). Move: a centered square (centerArea, see moveArea), no mark
import * as turf from '@turf/turf'
import type { Feature, FeatureCollection, Point, Position } from 'geojson'
import type { GeoJSONSource, Map as MapboxMap, SymbolLayerSpecification } from 'mapbox-gl'
import type { Grid, Settings } from '~/types/types'

/** Frame color: a clear blue that reads on the light, dark and satellite styles */
export const GRID_BLUE = '#2f6fed'

const PIXEL_RATIO = 2
/** Rotate handle: knob radius and stem length from the top edge (px) */
const KNOB = 6
const STEM = 18

type HandleKind = 'rotate' | 'resize' | 'corner'

/** Handle points: kind, and the icon rotation (deg, clockwise, map aligned) */
export const gridHandles = (grid: Grid, angle: number): FeatureCollection<Point> => {
  const features: Feature<Point>[] = []
  const add = (p: Position, kind: HandleKind) => features.push(turf.point(p, { kind, rotate: angle }))
  // Side lines: 0 left (bl → tl), 1 top, 2 right, 3 bottom
  const sides = grid.sideLines.geometry.coordinates
  const mid = (i: number) => turf.midpoint(sides[i]![0]!, sides[i]![1]!).geometry.coordinates
  add(mid(1), 'rotate')
  for (const i of [0, 2, 3]) add(mid(i), 'resize')
  // Corners bl, tl, tr, br: resize too (they are the ends of the edges)
  for (const l of sides) add(l[0]!, 'corner')
  return turf.featureCollection(features)
}

/** The area as one polygon: the shade is one feature instead of one per grid cell (CS2: 576) */
const frameArea = (grid: Grid) => {
  const corners = grid.sideLines.geometry.coordinates.map(l => l[0]!)
  return turf.polygon([[...corners, corners[0]!]])
}

/** Rotate cursor on the rotate handle (no standard CSS rotate cursor): a circular arrow with a white outline */
const rotateIcon = (stroke: string, width: number) => `<path d='M18 9a7 7 0 1 0 1.2 6' fill='none' stroke='${stroke}' stroke-width='${width}' stroke-linecap='round'/><path d='M19.5 4v5.5H14' fill='none' stroke='${stroke}' stroke-width='${width}' stroke-linecap='round' stroke-linejoin='round'/>`
export const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>${rotateIcon('white', 4.5)}${rotateIcon('black', 2)}</svg>`)}") 12 12, grab`

const icons: Record<HandleKind, { w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void }> = {
  // Knob on a stem down to the bottom of the image (anchored at the bottom, on the top edge)
  rotate: { w: 2 * KNOB + 4, h: 2 * KNOB + 2 + STEM, paint: (ctx) => {
    const cx = KNOB + 2
    const cy = KNOB + 1
    ctx.strokeStyle = GRID_BLUE
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(cx, cy + KNOB)
    ctx.lineTo(cx, cy + KNOB + STEM + 1)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx, cy, KNOB, 0, Math.PI * 2)
    ctx.fillStyle = '#fff'
    ctx.fill()
    ctx.stroke()
  } },
  corner: { w: 16, h: 16, paint: (ctx) => {
    ctx.beginPath()
    ctx.arc(8, 8, 6, 0, Math.PI * 2)
    ctx.fillStyle = '#fff'
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = GRID_BLUE
    ctx.stroke()
  } },
  resize: { w: 14, h: 14, paint: (ctx) => {
    ctx.fillStyle = '#fff'
    ctx.fillRect(2, 2, 10, 10)
    ctx.lineWidth = 2
    ctx.strokeStyle = GRID_BLUE
    ctx.strokeRect(2, 2, 10, 10)
  } },
}

/** Handle images (style changes drop images: call on every style load) */
const addGridHandleImages = (map: MapboxMap) => {
  for (const [kind, icon] of Object.entries(icons)) {
    const name = `grid-handle-${kind}`
    if (map.hasImage(name)) map.removeImage(name)
    const c = document.createElement('canvas')
    c.width = icon.w * PIXEL_RATIO
    c.height = icon.h * PIXEL_RATIO
    const ctx = c.getContext('2d')!
    ctx.scale(PIXEL_RATIO, PIXEL_RATIO)
    icon.paint(ctx)
    map.addImage(name, ctx.getImageData(0, 0, c.width, c.height), { pixelRatio: PIXEL_RATIO })
  }
}

/** Move area of the Ver3 map (user decision 2026-12-07): 1/5 of the area side for every preset, and at least this
 * many screen px a side so that it stays easy to grab when zoomed out; at most 0.6 of the side, leaving the edges
 * for resizing */
const MOVE_FRACTION = 1 / 5
const MOVE_MIN_PX = 48
const MOVE_MAX_FRACTION = 0.6

const moveArea = (s: Settings, zoom: number) => {
  const { side, point } = areaFrame(s.lng, s.lat, s.size, s.angle)
  // Mapbox GL draws the world 512 px wide at zoom 0: z0 world px (256 a tile) × 2^(zoom + 1)
  const screenSide = side * 2 ** (zoom + 1)
  return centeredSquare(point, Math.min(Math.max(MOVE_FRACTION, MOVE_MIN_PX / screenSide), MOVE_MAX_FRACTION))
}

/** Ver3 move area for the current zoom: after every setGrid and zoom (replaces the Ver2 center cell of setGrid) */
export const updateMoveArea = (map: MapboxMap | undefined, s: Settings) => {
  if (!map?.getSource('handles')) return
  (map.getSource('center') as GeoJSONSource | undefined)?.setData(moveArea(s, map.getZoom()))
}

/** Follow the frame after setGrid; only the Ver3 map has the handles source */
export const updateGridHandles = (map: MapboxMap | undefined, grid: Grid, s: Settings) => {
  const source = map?.getSource('handles') as GeoJSONSource | undefined
  if (!source) return
  source.setData(gridHandles(grid, s.angle));
  (map!.getSource('frame') as GeoJSONSource | undefined)?.setData(frameArea(grid))
  updateMoveArea(map, s)
}

/** Playable area (CS1 / CS2) of the Ver3 map: a dashed line, no fill */
export const addPlayLineLayer = (map: MapboxMap) => {
  map.addLayer({
    id: 'playArea',
    type: 'line',
    source: 'play',
    paint: { 'line-color': GRID_BLUE, 'line-width': 2, 'line-dasharray': [3, 2] },
  }, map.getLayer('gridHandles') ? 'gridHandles' : undefined)
}

/** Ver3 frame layers on top of the hit layers that MapBox.vue adds (those stay, transparent) */
export const addGridLayersV3 = (map: MapboxMap, grid: Grid, s: Settings, hasPlay: boolean) => {
  const angle = s.angle
  addGridHandleImages(map)
  if (!map.getSource('handles')) map.addSource('handles', { type: 'geojson', data: gridHandles(grid, angle) })
  updateMoveArea(map, s)
  if (!map.getSource('frame')) map.addSource('frame', { type: 'geojson', data: frameArea(grid) })
  // Light shade of the area (no cell lines, user decision 2026-12-06), then the frame
  map.addLayer({ id: 'gridArea', type: 'fill', source: 'frame', paint: { 'fill-color': GRID_BLUE, 'fill-opacity': 0.08 } })
  map.addLayer({ id: 'gridFrame', type: 'line', source: 'side', layout: { 'line-join': 'miter' }, paint: { 'line-color': GRID_BLUE, 'line-width': 3 } })
  if (hasPlay) addPlayLineLayer(map)
  const icon: SymbolLayerSpecification['layout'] = {
    'icon-image': ['concat', 'grid-handle-', ['get', 'kind']],
    'icon-rotate': ['get', 'rotate'],
    'icon-rotation-alignment': 'map',
    'icon-pitch-alignment': 'map',
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  }
  map.addLayer({ id: 'gridHandles', type: 'symbol', source: 'handles', filter: ['!=', ['get', 'kind'], 'rotate'], layout: icon })
  // The rotate handle is the rotate hit layer (MapBox.vue binds its events to 'rotateArea')
  map.addLayer({ id: 'rotateArea', type: 'symbol', source: 'handles', filter: ['==', ['get', 'kind'], 'rotate'], layout: { ...icon, 'icon-anchor': 'bottom' } })
}
