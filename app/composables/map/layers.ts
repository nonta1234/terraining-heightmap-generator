// Map layers of the app, the owner of their ids (ids.ts): what every style load builds again (sources, terrain,
// hillshade, the hit areas, the frame) and the updates that follow the frame. The frame marks (user decision
// 2026-12-06: type C): rotate is a knob on a stem above the middle of the top edge (it also shows which way is up in
// the heightmap), its symbol layer is the rotate hit layer; resize is white squares on the other edge midpoints and
// white circles on the corners (the hit area is the whole edge band); move is a centered square (moveArea), no mark
import type { ExpressionSpecification, GeoJSONSource, Map as MapboxMap, SymbolLayerSpecification } from 'mapbox-gl'
import type { Area } from '~/types/area'
import type { Grid, FramePart, HandleKind } from '~/types/map'
import type { DataSources } from '~/types/sources'
import { frameFeatures, moveArea } from './frame'
import { HANDLE_IMAGE_PREFIX, LAYER, SOURCE } from './ids'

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
    const name = `${HANDLE_IMAGE_PREFIX}${kind}`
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

const geojson = (map: MapboxMap | undefined, id: string) => map?.getSource(id) as GeoJSONSource | undefined

/** Move area for the current zoom: after every frame change and zoom */
export const updateMoveArea = (map: MapboxMap | undefined, s: Area) => {
  geojson(map, SOURCE.center)?.setData(moveArea(s, map!.getZoom()))
}

/**
 * Follow the frame after setGrid: the edges (hit band), everything seen in one setData (frameFeatures), then the
 * move area. Nothing before the first style load
 */
export const updateFrameSources = (map: MapboxMap | undefined, grid: Grid, s: Area) => {
  const frame = geojson(map, SOURCE.frame)
  if (!frame) return
  geojson(map, SOURCE.side)?.setData(grid.sideLines)
  frame.setData(frameFeatures(grid, s.angle))
  updateMoveArea(map, s)
}

/**
 * Hillshade on / off (the Hillshade control, app settings map.hillshade). Nothing while a style is loading (no layer
 * yet; setLayoutProperty would throw): the style load reads map.hillshade
 */
export const setHillshadeVisible = (map: MapboxMap | undefined, visible: boolean) => {
  if (!map?.getLayer(LAYER.hillshade)) return
  map.setLayoutProperty(LAYER.hillshade, 'visibility', visible ? 'visible' : 'none')
}

/**
 * Terrain exaggeration: the height scale as set, no height ratio with the area size (user decision 2026-12-07). Follows
 * the height scale as it changes; nothing while a style is loading (setTerrain would throw), the style load sets it
 */
export const setTerrainScale = (map: MapboxMap | undefined, heightScale: number) => {
  if (!map?.getSource(SOURCE.terrain)) return
  map.setTerrain({ source: SOURCE.terrain, exaggeration: heightScale })
}

type StyleLayerOptions = {
  /** Name of the loaded style (styleList key): the hillshade goes under its labels */
  styleName: string
  hillshade: boolean
  /** Terrain exaggeration (setTerrainScale) */
  heightScale: number
  isMobile: boolean
}

const partIs = (part: FramePart): ExpressionSpecification => ['==', ['get', 'part'], part]

/**
 * Everything the app adds to a style, on every style load (a style change drops it all). Order, bottom to top:
 * hillshade (under the labels), the transparent hit areas, the frame shade and line, the playable area, the handles.
 * The resize band keeps one width, at least as wide as the marks on it (16 px), with square caps so that it covers
 * the corner marks too; its hover highlight is its own thin line. The playable area layer is always there; only the
 * presets that have one put its shape in the frame source (CS1 / CS2)
 */
export const buildStyleLayers = (map: MapboxMap, grid: Grid, s: Area, o: StyleLayerOptions) => {
  map.addSource(SOURCE.center, { type: 'geojson', data: moveArea(s, map.getZoom()) })
  map.addSource(SOURCE.side, { type: 'geojson', data: grid.sideLines })
  map.addSource(SOURCE.frame, { type: 'geojson', data: frameFeatures(grid, s.angle) })
  for (const id of [SOURCE.terrain, SOURCE.hillshade]) {
    map.addSource(id, { type: 'raster-dem', url: 'mapbox://mapbox.mapbox-terrain-dem-v1', tileSize: 512, maxzoom: 14 })
  }
  setTerrainScale(map, o.heightScale)

  // Under the labels; on top for a style outside the list
  map.addLayer({ id: LAYER.hillshade, source: SOURCE.hillshade, type: 'hillshade' }, styleList[o.styleName]?.before)
  if (!o.hillshade) setHillshadeVisible(map, false)

  // Hit areas, transparent (the marks show them; the rotate hit layer is its handle)
  map.addLayer({ id: LAYER.centerArea, type: 'fill', source: SOURCE.center, paint: { 'fill-color': 'rgba(0, 0, 0, 0)' } })
  map.addLayer({ id: LAYER.sideHighlight, type: 'line', source: SOURCE.side, paint: { 'line-width': 5, 'line-color': GRID_BLUE, 'line-opacity': 0 } })
  map.addLayer({
    id: LAYER.sideLines,
    type: 'line',
    source: SOURCE.side,
    layout: { 'line-cap': 'square' },
    paint: { 'line-width': o.isMobile ? 24 : 16, 'line-color': GRID_BLUE, 'line-opacity': 0 },
  })

  addGridHandleImages(map)
  // Light shade of the area (no cell lines, user decision 2026-12-06), then the frame
  map.addLayer({ id: LAYER.gridArea, type: 'fill', source: SOURCE.frame, filter: partIs('area'), paint: { 'fill-color': GRID_BLUE, 'fill-opacity': 0.08 } })
  map.addLayer({ id: LAYER.gridFrame, type: 'line', source: SOURCE.frame, filter: partIs('frame'), layout: { 'line-join': 'miter' }, paint: { 'line-color': GRID_BLUE, 'line-width': 3 } })
  // Playable area: a dashed line, no fill
  map.addLayer({ id: LAYER.playArea, type: 'line', source: SOURCE.frame, filter: partIs('play'), paint: { 'line-color': GRID_BLUE, 'line-width': 2, 'line-dasharray': [3, 2] } })
  const icon: SymbolLayerSpecification['layout'] = {
    'icon-image': ['concat', HANDLE_IMAGE_PREFIX, ['get', 'kind']],
    'icon-rotate': ['get', 'rotate'],
    'icon-rotation-alignment': 'map',
    'icon-pitch-alignment': 'map',
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  }
  map.addLayer({ id: LAYER.gridHandles, type: 'symbol', source: SOURCE.frame, filter: ['all', partIs('handle'), ['!=', ['get', 'kind'], 'rotate']], layout: icon })
  // The rotate handle is the rotate hit layer
  map.addLayer({ id: LAYER.rotateArea, type: 'symbol', source: SOURCE.frame, filter: ['all', partIs('handle'), ['==', ['get', 'kind'], 'rotate']], layout: { ...icon, 'icon-anchor': 'bottom' } })
}

/**
 * Attributions of the data sources the map itself does not show, by the map's attribution (bottom right; user
 * decision 2026-12-12 for Mapterhorn, ADR 0023 for OpenFreeMap and Mapzen, 2026-12-19 for ESA WorldCover). The map
 * already credits OpenStreetMap
 */
const MAPTILER_ATTRIBUTION = '<a href="https://www.maptiler.com/copyright/" target="_blank" rel="noopener">© MapTiler</a>'
const DATA_ATTRIBUTION: Record<string, string> = {
  // The map is Mapbox's: MapTiler's terrain, water and seabed are credited here, once
  'terrain:maptiler': MAPTILER_ATTRIBUTION,
  'water:maptiler': MAPTILER_ATTRIBUTION,
  'bathymetry:maptiler': MAPTILER_ATTRIBUTION,
  'terrain:mapterhorn': '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">© Mapterhorn</a>',
  'water:openfreemap': '<a href="https://openfreemap.org" target="_blank" rel="noopener">© OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a>',
  'bathymetry:mapzen': '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">© Mapzen</a>',
  // The land cover of the realistic colors (fetch/landCover.ts), fetched with every Preview. CC BY 4.0: the link leads to
  // the project's page with the full credit, as the others do
  'landcover': '<a href="https://esa-worldcover.org/en" target="_blank" rel="noopener">© ESA WorldCover</a>',
}

/** Show the attributions of the chosen data sources in the map's attribution (on every style load and on a change) */
export const setDataAttribution = (map: MapboxMap | undefined, sources: DataSources) => {
  if (!map) return
  const attribution = [`terrain:${sources.demSource}`, `water:${sources.waterSource}`, `bathymetry:${sources.bathymetry}`, 'landcover']
    .map(k => DATA_ATTRIBUTION[k])
    .filter((v, i, all) => !!v && all.indexOf(v) === i)
    .join(' ') || undefined
  try {
    const current = map.getSource(SOURCE.demAttribution) as { attribution?: string } | undefined
    if (current && current.attribution === attribution) return
    if (current) {
      map.removeLayer(LAYER.demAttribution)
      map.removeSource(SOURCE.demAttribution)
    }
    if (!attribution) return
    map.addSource(SOURCE.demAttribution, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution })
    map.addLayer({ id: LAYER.demAttribution, type: 'circle', source: SOURCE.demAttribution })
  } catch {
    // The style is still loading: its style.load sets the attribution
  }
}
