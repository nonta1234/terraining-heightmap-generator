<script setup lang="ts">
import * as turf from '@turf/turf'
import type { Feature, LineString, Position, GeoJsonProperties } from 'geojson'
import { NavigationControl } from 'mapbox-gl'
import { HomeButton } from '~/composables/map/controls/home'
import { ResetGridDirection } from '~/composables/map/controls/resetDirection'
import { StyleButton } from '~/composables/map/controls/style'
import { HillshadeButton } from '~/composables/map/controls/hillshade'

// The area frame (blue frame, handle marks, dashed playable area: gridHandles.ts) over transparent hit areas
const mapbox = useMapbox()
const area = useArea()
const hc = useHeightConversion()
const mapView = useMapView()
const { isMobile, isIos } = useDevice()

const mapCanvas = ref<HTMLElement>()

type GridState = 'none' | 'isMove' | 'isRotate' | 'isResize'
let gridState: GridState = 'none'
let prevAngle = 0
let animationFrameId: number | null = null

const sizeRange = computed(() => areaSizeOf(area.preset))

onMounted(() => {
  createMapInstance()

  mapbox.value.map?.on('load', () => {
    mapCanvas.value = mapbox.value.map!.getCanvasContainer()
    addController()
    setMouse()
  })

  mapbox.value.map?.on('style.load', (e) => {
    addSource()
    addTerrain()
    addHillshadeLayer(e.target.style?.stylesheet.name ?? '')
    addGridLayer()
  })

  mapbox.value.map?.on('click', (e) => {
    setGrid(mapbox, [e.lngLat.lng, e.lngLat.lat], true)
  })

  mapbox.value.map?.on('zoom', () => {
    mapView.zoom = mapbox.value.map!.getZoom()
    // The move area keeps a minimum size on screen
    updateMoveArea(mapbox.value.map, area)
  })

  function addSource() {
    mapbox.value.map?.addSource('center', {
      type: 'geojson',
      data: mapbox.value.grid!.centerArea,
    })
    mapbox.value.map?.addSource('side', {
      type: 'geojson',
      data: mapbox.value.grid!.sideLines,
    })
    mapbox.value.map?.addSource('terrain-dem', {
      type: 'raster-dem',
      url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
      tileSize: 512,
      maxzoom: 14,
    })
    mapbox.value.map?.addSource('hillshade-dem', {
      type: 'raster-dem',
      url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
      tileSize: 512,
      maxzoom: 14,
    })
  }

  function addTerrain() {
    // The height scale as set, no height ratio with the area size (user decision 2026-12-07)
    mapbox.value.map?.setTerrain({ source: 'terrain-dem', exaggeration: hc.heightScale })
  }

  function addGridLayer() {
    addHitLayers()
    addGridLayers(mapbox.value.map!, mapbox.value.grid!, area)
  }

  /**
   * The move / resize hit areas, transparent (the marks of gridHandles.ts show them; the rotate hit layer is its handle).
   * The resize band keeps one width, at least as wide as the marks on it (16 px), with square caps so that it covers
   * the corner marks too; the hover highlight is its own thin line on the same source
   */
  function addHitLayers() {
    const map = mapbox.value.map!
    map.addLayer({ id: 'centerArea', type: 'fill', source: 'center', paint: { 'fill-color': 'rgba(0, 0, 0, 0)' } })
    map.addLayer({ id: 'sideHighlight', type: 'line', source: 'side', paint: { 'line-width': 5, 'line-color': GRID_BLUE, 'line-opacity': 0 } })
    map.addLayer({
      id: 'sideLines',
      type: 'line',
      source: 'side',
      layout: { 'line-cap': 'square' },
      paint: { 'line-width': isMobile ? 24 : 16, 'line-color': GRID_BLUE, 'line-opacity': 0 },
    })
  }

  // Hillshade under the labels, switched by the Hillshade control (app settings map.hillshade)
  function addHillshadeLayer(styleName: string) {
    mapbox.value.map?.addLayer(
      {
        id: 'hillshading',
        source: 'hillshade-dem',
        type: 'hillshade',
      },
      // Under the labels; on top for a style outside the list
      styleList[styleName]?.before,
    )

    if (!mapView.hillshade) {
      mapbox.value.map?.setLayoutProperty('hillshading', 'visibility', 'none')
    }
  }

  // Always the bottom-right toolbar, whose rounded ends and dividers follow that place and order (mobile layout, 2026-12-08)
  const ctrlPosition = 'bottom-right'

  const addResetGridDirection = () => {
    mapbox.value.map?.addControl(
      new ResetGridDirection({ isIos }),
      ctrlPosition,
    )
  }

  const addNavigationControl = () => {
    mapbox.value.map?.addControl(
      new NavigationControl({
        visualizePitch: true,
      }),
      ctrlPosition,
    )
  }

  const addHomeButton = () => {
    mapbox.value.map?.addControl(
      new HomeButton(),
      ctrlPosition,
    )
  }

  const addStyleButton = () => {
    mapbox.value.map?.addControl(
      new StyleButton(),
      ctrlPosition,
    )
  }

  const addHillshadeButton = () => {
    mapbox.value.map?.addControl(
      new HillshadeButton(mapView.hillshade),
      ctrlPosition,
    )
  }

  function addController() {
    addHillshadeButton()
    addStyleButton()
    addResetGridDirection()
    addNavigationControl()
    addHomeButton()
  }

  function onMove(e: any) {
    if (animationFrameId) {
      cancelAnimationFrame(animationFrameId)
    }
    animationFrameId = requestAnimationFrame(() => {
      setGrid(mapbox, [e.lngLat.lng, e.lngLat.lat], false)
      animationFrameId = null
    })
  }

  function onUp(e: any) {
    setGrid(mapbox, [e.lngLat.lng, e.lngLat.lat], false)
    mapbox.value.map?.off('mousemove', onMove)
    mapbox.value.map?.off('touchmove', onMove)
    gridState = 'none'
  }

  function onRotateStart(e: any) {
    gridState = 'isRotate'
    mapbox.value.map?.scrollZoom.disable()
    const point1 = [area.lng, area.lat]
    const point2 = [e.lngLat.lng, e.lngLat.lat]
    prevAngle = turf.rhumbBearing(point1, point2)
  }

  function onRotate(e: any) {
    if (animationFrameId) {
      cancelAnimationFrame(animationFrameId)
    }
    const rotate = () => {
      const point1 = [area.lng, area.lat]
      const point2 = [e.lngLat.lng, e.lngLat.lat]
      const currentAngle = turf.rhumbBearing(point1, point2)
      const delta = currentAngle - prevAngle
      area.angle = area.angle + delta
      setGrid(mapbox, [area.lng, area.lat], false)
      area.angle = getGridAngle(mapbox)
      prevAngle = currentAngle
    }
    animationFrameId = requestAnimationFrame(() => {
      rotate()
      animationFrameId = null
    })
  }

  function onRotateEnd() {
    setGrid(mapbox, [area.lng, area.lat], false)
    area.angle = getGridAngle(mapbox)
    mapCanvas.value!.style.cursor = ''
    mapbox.value.map?.off('mousemove', onRotate)
    mapbox.value.map?.off('touchmove', onRotate)
    mapbox.value.map?.scrollZoom.enable()
    gridState = 'none'
  }

  let lineString: Feature<LineString, GeoJsonProperties>

  function getFarthestLineString(coordinates: Position[][], point: turf.Coord) {
    let farthestLineString: Feature<LineString, GeoJsonProperties> | undefined
    let maxDistance = 0

    for (const c of coordinates) {
      const line = turf.lineString(c)
      const distance = turf.pointToLineDistance(point, line)
      if (distance > maxDistance) {
        maxDistance = distance
        farthestLineString = line
      }
    }
    return farthestLineString as Feature<LineString, GeoJsonProperties>
  }

  function onResizeStart(e: any) {
    gridState = 'isResize'
    mapbox.value.map?.scrollZoom.disable()
    const features = mapbox.value.map?.queryRenderedFeatures(e.point, {
      layers: ['sideLines'],
    })
    if (features!.length > 0) {
      const lineStringGeometry = features![0]!.geometry
      if (lineStringGeometry.type === 'MultiLineString') {
        lineString = getFarthestLineString(lineStringGeometry.coordinates, [e.lngLat.lng, e.lngLat.lat])
      }
    }
  }

  function onResize(e: any) {
    if (animationFrameId) {
      cancelAnimationFrame(animationFrameId)
    }
    const resize = () => {
      let distance = turf.pointToLineDistance([e.lngLat.lng, e.lngLat.lat], lineString, { units: 'kilometers' })
      if (distance < sizeRange.value.min) { distance = sizeRange.value.min }
      if (distance > sizeRange.value.max) { distance = sizeRange.value.max }
      // No height ratio (user decision 2026-12-07): the height scale stays as set
      area.sizeKm = distance
      setGrid(mapbox, [area.lng, area.lat], false)
    }
    animationFrameId = requestAnimationFrame(() => {
      resize()
      animationFrameId = null
    })
  }

  function onResizeEnd() {
    setGrid(mapbox, [area.lng, area.lat], false)
    mapCanvas.value!.style.cursor = ''
    mapbox.value.map?.off('mousemove', onResize)
    mapbox.value.map?.off('touchmove', onResize)
    mapbox.value.map?.scrollZoom.enable()
    gridState = 'none'
  }

  /** The foot of the rotate handle's stem lies on the top edge; there the handle wins over resizing */
  function onRotateHandle(point: { x: number, y: number }) {
    return !!mapbox.value.map?.queryRenderedFeatures([point.x, point.y], { layers: ['rotateArea'] }).length
  }

  /** Resize cursors by the screen direction of the drag, mod 180 deg (y down): 0 ↔, 45 ⤡, 90 ↕, 135 ⤢ */
  const RESIZE_CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const
  /** Within this many screen px of a corner the corner wins: its mark is 16 px */
  const CORNER_PX = 10

  /**
   * Cursor for resizing at a point: a double arrow at right angles to the nearest edge, or along the diagonal at a
   * corner. On screen, so that it follows the area angle, the map bearing and the pitch
   */
  function resizeCursor(point: { x: number, y: number }) {
    const map = mapbox.value.map!
    // Corners bl, tl, tr, br (the starts of the side lines)
    const corners = mapbox.value.grid!.sideLines.geometry.coordinates.map(l => map.project(l[0] as [number, number]))
    const center = corners.reduce((c, p) => ({ x: c.x + p.x / 4, y: c.y + p.y / 4 }), { x: 0, y: 0 })
    let dir: { x: number, y: number } | undefined
    let best = Infinity
    corners.forEach((a, i) => {
      if (Math.hypot(point.x - a.x, point.y - a.y) < CORNER_PX) {
        dir = { x: a.x - center.x, y: a.y - center.y }
        best = -1
      }
      if (best < 0) return
      const b = corners[(i + 1) % 4]!
      const ex = b.x - a.x
      const ey = b.y - a.y
      const t = Math.min(1, Math.max(0, ((point.x - a.x) * ex + (point.y - a.y) * ey) / (ex * ex + ey * ey || 1)))
      const d = Math.hypot(point.x - a.x - t * ex, point.y - a.y - t * ey)
      if (d < best) {
        best = d
        dir = { x: -ey, y: ex }
      }
    })
    if (!dir) return 'move'
    const deg = ((Math.atan2(dir.y, dir.x) * 180 / Math.PI) % 180 + 180) % 180
    return RESIZE_CURSORS[Math.round(deg / 45) % 4]!
  }

  function setMouse() {
    // centerArea - move
    mapbox.value.map?.on('mouseenter', 'centerArea', () => {
      mapCanvas.value!.style.cursor = 'move'
    })

    mapbox.value.map?.on('mouseleave', 'centerArea', () => {
      mapCanvas.value!.style.cursor = ''
    })

    mapbox.value.map?.on('mousedown', 'centerArea', (e) => {
      if (gridState === 'none') {
        e.preventDefault()
        mapCanvas.value!.style.cursor = 'grab'
        mapbox.value.map!.on('mousemove', onMove)
        mapbox.value.map!.once('mouseup', onUp)
        gridState = 'isMove'
      }
    })

    mapbox.value.map?.on('touchstart', 'centerArea', (e) => {
      if (gridState === 'none') {
        if (e.points.length !== 1) { return }
        e.preventDefault()
        mapbox.value.map!.on('touchmove', onMove)
        mapbox.value.map!.once('touchend', onUp)
      }
    })

    // rotateArea - rotate
    mapbox.value.map?.on('mouseenter', 'rotateArea', () => {
      mapCanvas.value!.style.cursor = ROTATE_CURSOR
    })

    mapbox.value.map?.on('mouseleave', 'rotateArea', () => {
      // The pointer leaves the small handle while dragging; keep the rotate cursor until the drag ends
      if (gridState === 'isRotate') return
      mapCanvas.value!.style.cursor = ''
    })

    mapbox.value.map?.on('mousedown', 'rotateArea', (e) => {
      if (gridState === 'none') {
        e.preventDefault()
        onRotateStart(e)
        mapbox.value.map!.on('mousemove', onRotate)
        mapbox.value.map!.once('mouseup', onRotateEnd)
      }
    })

    mapbox.value.map?.on('touchstart', 'rotateArea', (e) => {
      if (gridState === 'none') {
        if (e.points.length !== 1) { return }
        e.preventDefault()
        onRotateStart(e)
        mapbox.value.map!.on('touchmove', onRotate)
        mapbox.value.map!.once('touchend', onRotateEnd)
      }
    })

    // sideLines - resize
    mapbox.value.map?.on('mouseenter', 'sideLines', () => {
      mapbox.value.map!.setPaintProperty('sideHighlight', 'line-opacity', 0.3)
    })

    // The cursor follows the edge under the pointer; it stays as it was while dragging, and the rotate handle keeps its own
    mapbox.value.map?.on('mousemove', 'sideLines', (e) => {
      if (gridState !== 'none' || onRotateHandle(e.point)) return
      mapCanvas.value!.style.cursor = resizeCursor(e.point)
    })

    mapbox.value.map?.on('mouseleave', 'sideLines', () => {
      mapbox.value.map!.setPaintProperty('sideHighlight', 'line-opacity', 0)
      // The pointer runs ahead of the edge while dragging; keep the resize cursor until the drag ends
      if (gridState === 'isResize') return
      mapCanvas.value!.style.cursor = ''
    })

    mapbox.value.map?.on('mousedown', 'sideLines', (e) => {
      if (gridState === 'none' && !onRotateHandle(e.point)) {
        e.preventDefault()
        onResizeStart(e)
        mapbox.value.map!.on('mousemove', onResize)
        mapbox.value.map!.once('mouseup', onResizeEnd)
      }
    })

    mapbox.value.map?.on('touchstart', 'sideLines', (e) => {
      if (gridState === 'none' && !onRotateHandle(e.point)) {
        if (e.points.length !== 1) { return }
        e.preventDefault()
        onResizeStart(e)
        mapbox.value.map!.on('touchmove', onResize)
        mapbox.value.map!.once('touchend', onResizeEnd)
      }
    })
  }
})
</script>

<template>
  <div id="map"></div>
  <slot />
</template>

<style lang="scss" scoped>
#map {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 100%;

  :deep(.mapboxgl-ctrl) {
    margin-top: 0;
    margin-bottom: 0;
  }

  // The map controls as an M3 vertical toolbar (user decision 2026-12-07): one surface-container pill of standard
  // icon buttons (40px, icons on-surface-variant), dividers between the kinds (home | zoom and compass | grid direction
  // | style and hillshade). The control icons carry a fill attribute and the zoom / compass icons are background images:
  // CSS fill beats the attribute, and the images become masks
  :deep(.mapboxgl-ctrl-bottom-right) {
    margin: 0 .75rem .75rem 0;
  }

  // The pill: every control group on the same surface, rounded at both ends (the attribution below stays outside)
  :deep(.mapboxgl-ctrl-group) {
    margin: 0;
    padding: 2px 4px;
    border-radius: 0;
    background: var(--md-sys-color-surface-container);
    box-shadow: none;
  }

  :deep(.mapboxgl-ctrl-bottom-right > .mapboxgl-ctrl-group:first-child) {
    // 4px more at both ends of the pill (user decision 2026-12-07)
    padding-top: 8px;
    border-radius: 9999px 9999px 0 0;
  }

  :deep(.mapboxgl-ctrl-group:has(+ .mapboxgl-ctrl-attrib)) {
    margin-bottom: .75rem;
    padding-bottom: 8px;
    border-radius: 0 0 9999px 9999px;
    box-shadow: 0 2px 6px 2px rgb(0 0 0 / 15%);
  }

  // Phones (COMPACT_QUERY of useViewport): no zoom buttons, the map zooms by pinching (user decision 2026-12-08); the
  // toolbar then fits the shorter stage
  @media (max-width: 599px), (max-height: 499px) {
    :deep(.mapboxgl-ctrl-zoom-in),
    :deep(.mapboxgl-ctrl-zoom-out) {
      display: none !important;
    }
  }

  // M3 divider (outline-variant) before each kind after the first
  :deep(.mapboxgl-ctrl-group:has(.mapboxgl-ctrl-zoom-in)),
  :deep(.mapboxgl-ctrl-group:has(button[aria-label="Reset grid direction"])),
  :deep(.mapboxgl-ctrl-group:has(.select-menu)) {
    &::before {
      content: "";
      display: block;
      height: 1px;
      margin: 2px 6px 4px;
      background: var(--md-sys-color-outline-variant);
    }
  }

  :deep(.mapboxgl-ctrl-group) {
    // .native-icon: the icon over the phone's native style select (SelectMenu)
    button, .select-menu-box.has-icon, .native-icon {
      -webkit-appearance: none;
      -moz-appearance: none;
      appearance: none;
      outline: none;
      overflow: hidden;
      text-align: center;
      display: grid;
      place-items: center;
      width: 40px;
      height: 40px;
      margin: 0;
      padding: 0 !important;
      border: none;
      border-radius: 9999px;
      color: var(--md-sys-color-on-surface-variant);
      background: transparent;
      background-color: transparent !important;
      box-shadow: none;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;

      // M3 state layer: on-surface 8% on hover
      &:hover {
        border: none;
        background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent) !important;
        box-shadow: none;
      }

      &:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: -2px;
      }

      svg {
        margin: 0;
        width: 20px;
        height: 20px;
        fill: currentColor;
      }

      // Hillshade switched off (HillshadeButton dims its icon with this fill): M3 disabled-like 38%
      svg[fill="#86888A"] {
        opacity: .38;
      }
    }

    .select-menu {
      width: 40px;
      height: 40px;
      margin: 0;
    }

    .select-menu-icon, .select-menu-icon:hover, .select-menu-icon:active, .select-menu-icon:focus {
      display: grid;
      place-items: center;
      color: inherit !important;

      svg {
        margin: 0;
      }
    }

    .mapboxgl-ctrl-icon {
      width: 20px;
      height: 20px;
      background: currentColor;
      mask: center / 29px 29px no-repeat;
    }

    .mapboxgl-ctrl-zoom-in .mapboxgl-ctrl-icon {
      mask-image: url("../assets/svg/zoomin.svg");
    }

    .mapboxgl-ctrl-zoom-out .mapboxgl-ctrl-icon {
      mask-image: url("../assets/svg/zoomout.svg");
    }

    .mapboxgl-ctrl-compass .mapboxgl-ctrl-icon {
      mask-image: url("../assets/svg/compass.svg");
    }
  }

  // Short landscape phones: the stage is lower than the vertical toolbar, so it becomes a horizontal one along the bottom
  // (M3 horizontal toolbar), the attribution after it; the rounded ends and dividers turn with it
  @media (max-height: 499px) and (orientation: landscape) {
    :deep(.mapboxgl-ctrl-bottom-right) {
      display: flex;
      align-items: center;
      gap: .5rem;
    }

    :deep(.mapboxgl-ctrl-group) {
      display: flex;
      align-items: center;
      padding: 4px 2px;
    }

    :deep(.mapboxgl-ctrl-bottom-right > .mapboxgl-ctrl-group:first-child) {
      padding: 4px 2px 4px 8px;
      border-radius: 9999px 0 0 9999px;
    }

    :deep(.mapboxgl-ctrl-group:has(+ .mapboxgl-ctrl-attrib)) {
      margin-bottom: 0;
      padding: 4px 8px 4px 2px;
      border-radius: 0 9999px 9999px 0;
    }

    :deep(.mapboxgl-ctrl-bottom-right > .mapboxgl-ctrl-group + .mapboxgl-ctrl-group) {
      margin-left: -.5rem;
    }

    :deep(.mapboxgl-ctrl-group:has(.mapboxgl-ctrl-zoom-in)),
    :deep(.mapboxgl-ctrl-group:has(button[aria-label="Reset grid direction"])),
    :deep(.mapboxgl-ctrl-group:has(.select-menu)) {
      &::before {
        width: 1px;
        height: 24px;
        margin: 0 4px 0 2px;
      }
    }
  }
}
</style>
