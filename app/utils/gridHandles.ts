// Map: marks on the area frame (user decision 2026-12-06: type C). Rotate: a knob on a stem above the middle of
// the top edge (it also shows which way is up in the heightmap); its symbol layer is the 'rotateArea' hit layer of
// MapBox.vue. Resize: white squares on the other edge midpoints and white circles on the corners (the hit area is the
// whole edge, sideLines). Move: a centered square (centerArea, see moveArea), no mark
import type { ExpressionSpecification, GeoJSONSource, Map as MapboxMap, SymbolLayerSpecification } from 'mapbox-gl'
import type { Area, Grid } from '~/types/types'
import { frameFeatures, moveArea, type FramePart, type HandleKind } from '~/composables/map/frame'

/** Frame color: a clear blue that reads on the light, dark and satellite styles */
export const GRID_BLUE = '#2f6fed'

const PIXEL_RATIO = 2
/** Rotate handle: knob radius and stem length from the top edge (px) */
const KNOB = 6
const STEM = 18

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

/** Move area for the current zoom: after every setGrid and zoom (replaces the Ver2 center cell of setGrid) */
export const updateMoveArea = (map: MapboxMap | undefined, s: Area) => {
  if (!map?.getSource('frame')) return
  (map.getSource('center') as GeoJSONSource | undefined)?.setData(moveArea(s, map.getZoom()))
}

/** Follow the frame after setGrid: one setData for everything seen (frameFeatures), then the move area */
export const updateFrameSource = (map: MapboxMap | undefined, grid: Grid, s: Area) => {
  const source = map?.getSource('frame') as GeoJSONSource | undefined
  if (!source) return
  source.setData(frameFeatures(grid, s.angle))
  updateMoveArea(map, s)
}

const partIs = (part: FramePart): ExpressionSpecification => ['==', ['get', 'part'], part]

/**
 * Frame layers on top of the hit layers that MapBox.vue adds (those stay, transparent). All of them draw the one
 * 'frame' source, each its part. The playable area layer is always there; only the presets that have one put its
 * shape in the source (CS1 / CS2)
 */
export const addGridLayers = (map: MapboxMap, grid: Grid, s: Area) => {
  addGridHandleImages(map)
  if (!map.getSource('frame')) map.addSource('frame', { type: 'geojson', data: frameFeatures(grid, s.angle) })
  updateMoveArea(map, s)
  // Light shade of the area (no cell lines, user decision 2026-12-06), then the frame
  map.addLayer({ id: 'gridArea', type: 'fill', source: 'frame', filter: partIs('area'), paint: { 'fill-color': GRID_BLUE, 'fill-opacity': 0.08 } })
  map.addLayer({ id: 'gridFrame', type: 'line', source: 'frame', filter: partIs('frame'), layout: { 'line-join': 'miter' }, paint: { 'line-color': GRID_BLUE, 'line-width': 3 } })
  // Playable area: a dashed line, no fill
  map.addLayer({ id: 'playArea', type: 'line', source: 'frame', filter: partIs('play'), paint: { 'line-color': GRID_BLUE, 'line-width': 2, 'line-dasharray': [3, 2] } })
  const icon: SymbolLayerSpecification['layout'] = {
    'icon-image': ['concat', 'grid-handle-', ['get', 'kind']],
    'icon-rotate': ['get', 'rotate'],
    'icon-rotation-alignment': 'map',
    'icon-pitch-alignment': 'map',
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  }
  map.addLayer({ id: 'gridHandles', type: 'symbol', source: 'frame', filter: ['all', partIs('handle'), ['!=', ['get', 'kind'], 'rotate']], layout: icon })
  // The rotate handle is the rotate hit layer (MapBox.vue binds its events to 'rotateArea')
  map.addLayer({ id: 'rotateArea', type: 'symbol', source: 'frame', filter: ['all', partIs('handle'), ['==', ['get', 'kind'], 'rotate']], layout: { ...icon, 'icon-anchor': 'bottom' } })
}
