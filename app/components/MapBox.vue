<script setup lang="ts">
import * as turf from '@turf/turf'
import type { Feature, LineString, Position, GeoJsonProperties } from 'geojson'
import { NavigationControl } from 'mapbox-gl'
import { effectRasterColorMix } from '~/utils/const'

// v3: the Ver3 look of the area frame (blue frame, handle marks, dashed playable area); the hit areas stay the same
const props = defineProps<{ v3?: boolean }>()

const mapbox = useMapbox()
const mapClass = computed(() => props.v3 ? ['v3'] : [])
const { debugMode } = useDebug()
const { isMobile } = useDevice()

const mapCanvas = ref<HTMLElement>()

type GridState = 'none' | 'isMove' | 'isRotate' | 'isResize'
let gridState: GridState = 'none'
let prevAngle = 0
let animationFrameId: number | null = null

const maxSize = computed(() => (mapSpec[mapbox.value.settings.gridInfo].defaultSize || 50.000) * 4)
const minSize = computed(() => (mapSpec[mapbox.value.settings.gridInfo].defaultSize || 1.000) / 2)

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
    addEffectLayer(e.target.style.stylesheet.name!)
    addGridLayer(e.target.style.stylesheet.name!)
    if (debugMode.value) {
      mapbox.value.map!.showTileBoundaries = true
    }
  })

  mapbox.value.map?.on('idle', () => {
    saveSettings(mapbox.value.settings)
  })

  mapbox.value.map?.on('click', (e) => {
    setGrid(mapbox, [e.lngLat.lng, e.lngLat.lat], true)
  })

  mapbox.value.map?.on('zoom', () => {
    mapbox.value.settings.zoom = mapbox.value.map!.getZoom()
    // Ver3: the move area keeps a minimum size on screen
    if (props.v3) updateMoveArea(mapbox.value.map, mapbox.value.settings)
  })

  function addSource() {
    mapbox.value.map?.addSource('grid', {
      type: 'geojson',
      data: mapbox.value.grid?.gridArea,
    })
    if (mapbox.value.grid?.playArea) {
      mapbox.value.map?.addSource('play', {
        type: 'geojson',
        data: mapbox.value.grid?.playArea,
      })
    }
    mapbox.value.map?.addSource('center', {
      type: 'geojson',
      data: mapbox.value.grid!.centerArea,
    })
    mapbox.value.map?.addSource('rotate', {
      type: 'geojson',
      data: mapbox.value.grid!.rotateArea,
    })
    mapbox.value.map?.addSource('side', {
      type: 'geojson',
      data: mapbox.value.grid!.sideLines,
    })
    mapbox.value.map?.addSource('direction', {
      type: 'geojson',
      data: mapbox.value.grid!.direction,
    })
    mapbox.value.map?.addSource('terrain-dem', {
      type: 'raster-dem',
      url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
      tileSize: 512,
      maxzoom: 14,
    })
    mapbox.value.map?.addSource('raster-dem', {
      type: 'raster',
      tiles: ['https://api.mapbox.com/v4/mapbox.terrain-rgb/{z}/{x}/{y}.pngraw'],
      tileSize: 256,
      maxzoom: 15,
    })
    mapbox.value.map?.addSource('hillshade-dem', {
      type: 'raster-dem',
      url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
      tileSize: 512,
      maxzoom: 14,
    })
  }

  function addTerrain() {
    const hScale = (mapSpec[mapbox.value.settings.gridInfo].defaultSize || mapbox.value.settings.size) / mapbox.value.settings.size
    mapbox.value.map?.setTerrain({ source: 'terrain-dem', exaggeration: mapbox.value.settings.vertScale / hScale })
  }

  function addGridLayer(styleName: string) {
    if (props.v3) {
      addHitLayers()
      addGridLayersV3(mapbox.value.map!, mapbox.value.grid!, mapbox.value.settings, !!mapbox.value.grid?.playArea)
      return
    }
    const gridColor = styleList[styleName!].grid
    const alpha = styleList[styleName!].alpha

    mapbox.value.map?.addLayer({
      id: 'gridArea',
      type: 'fill',
      source: 'grid',
      paint: {
        'fill-color': `rgba(0, 0, 0, ${alpha})`,
        'fill-outline-color': gridColor,
        'fill-opacity': 0.5,
      },
    })
    if (mapbox.value.grid?.playArea) {
      mapbox.value.map?.addLayer({
        id: 'playArea',
        type: 'fill',
        source: 'play',
        paint: {
          'fill-color': 'green',
          'fill-opacity': 0.23,
        },
      })
    }
    mapbox.value.map?.addLayer({
      id: 'centerArea',
      type: 'fill',
      source: 'center',
      paint: {
        'fill-color': 'blue',
        'fill-opacity': 0.2,
      },
    })
    mapbox.value.map?.addLayer({
      id: 'sideLines',
      type: 'line',
      source: 'side',
      layout: {
        'line-join': 'miter',
      },
      paint: {
        'line-width': isMobile ? 20 : 10,
        'line-color': '#1E90FF',
        'line-blur': 1,
        'line-opacity': 0,
      },
    })
    mapbox.value.map?.addLayer({
      id: 'rotateArea',
      type: 'fill',
      source: 'rotate',
      paint: {
        'fill-color': 'rgba(0, 0, 0, 0)',
        'fill-outline-color': 'blue',
      },
    })
    mapbox.value.map?.addLayer({
      id: 'directionMarker',
      type: 'line',
      source: 'direction',
      paint: {
        'line-width': 0.5,
        'line-color': gridColor,
        'line-opacity': 0.7,
      },
    })
  }

  /** Ver3: the move / resize hit areas, transparent (the marks of gridHandles.ts show them; the rotate hit layer is its handle) */
  function addHitLayers() {
    const map = mapbox.value.map!
    map.addLayer({ id: 'centerArea', type: 'fill', source: 'center', paint: { 'fill-color': 'rgba(0, 0, 0, 0)' } })
    map.addLayer({
      id: 'sideLines',
      type: 'line',
      source: 'side',
      paint: { 'line-width': isMobile ? 20 : 10, 'line-color': GRID_BLUE, 'line-opacity': 0 },
    })
  }

  function addEffectLayer(styleName: string) {
    const layerPosition = styleList[styleName!].before

    mapbox.value.map?.addLayer(
      {
        id: 'smoothLayer',
        type: 'raster',
        source: 'raster-dem',
        paint: {
          'raster-color-range': effectRasterColorRange,
          'raster-color-mix': effectRasterColorMix,
          'raster-color': getSmoothLayerColor(),
          'raster-opacity': getRasterOpacity(mapbox.value.settings.smoothing),
          'raster-resampling': 'nearest',
        },
      },
      layerPosition,
    )

    mapbox.value.map?.addLayer(
      {
        id: 'sharpenLayer',
        type: 'raster',
        source: 'raster-dem',
        paint: {
          'raster-color-range': effectRasterColorRange,
          'raster-color-mix': effectRasterColorMix,
          'raster-color': getSharpenLayerColor(),
          'raster-opacity': getRasterOpacity(mapbox.value.settings.sharpen),
          'raster-resampling': 'nearest',
        },
      },
      layerPosition,
    )

    mapbox.value.map?.addLayer(
      {
        id: 'hillshading',
        source: 'hillshade-dem',
        type: 'hillshade',
      },
      layerPosition,
    )

    if (!mapbox.value.settings.displayEffectArea) {
      mapbox.value.map?.setLayoutProperty('hillshading', 'visibility', 'none')
      mapbox.value.map?.setLayoutProperty('smoothLayer', 'visibility', 'none')
      mapbox.value.map?.setLayoutProperty('sharpenLayer', 'visibility', 'none')
    }
  }

  // Ver2 phones: top right, in reverse order. Ver3: always the bottom-right toolbar, whose rounded ends and dividers
  // follow that place and order (mobile layout, 2026-12-08)
  const mobileCtrl = isMobile && !props.v3
  const ctrlPosition = mobileCtrl ? 'top-right' : 'bottom-right'

  const addResetGridDirection = () => {
    mapbox.value.map?.addControl(
      new ResetGridDirection(),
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

  const addEffectArea = () => {
    mapbox.value.map?.addControl(
      new EffectedArea(mapbox.value.settings.displayEffectArea),
      ctrlPosition,
    )
  }

  function addController() {
    if (mobileCtrl) {
      addHomeButton()
      addNavigationControl()
      addResetGridDirection()
      addStyleButton()
      addEffectArea()
    } else {
      addEffectArea()
      addStyleButton()
      addResetGridDirection()
      addNavigationControl()
      addHomeButton()
    }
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
    const point1 = [mapbox.value.settings.lng, mapbox.value.settings.lat]
    const point2 = [e.lngLat.lng, e.lngLat.lat]
    prevAngle = turf.rhumbBearing(point1, point2)
  }

  function onRotate(e: any) {
    if (animationFrameId) {
      cancelAnimationFrame(animationFrameId)
    }
    const rotate = () => {
      const point1 = [mapbox.value.settings.lng, mapbox.value.settings.lat]
      const point2 = [e.lngLat.lng, e.lngLat.lat]
      const currentAngle = turf.rhumbBearing(point1, point2)
      const delta = currentAngle - prevAngle
      mapbox.value.settings.angle = mapbox.value.settings.angle + delta
      setGrid(mapbox, [mapbox.value.settings.lng, mapbox.value.settings.lat], false)
      mapbox.value.settings.angle = getGridAngle(mapbox)
      prevAngle = currentAngle
    }
    animationFrameId = requestAnimationFrame(() => {
      rotate()
      animationFrameId = null
    })
  }

  function onRotateEnd() {
    setGrid(mapbox, [mapbox.value.settings.lng, mapbox.value.settings.lat], false)
    mapbox.value.settings.angle = getGridAngle(mapbox)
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

    for (let i = 0; i < coordinates.length; i++) {
      const line = turf.lineString(coordinates[i])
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
      const lineStringGeometry = features![0].geometry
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
      if (distance < minSize.value) { distance = minSize.value }
      if (distance > maxSize.value) { distance = maxSize.value }
      const tmpRatio = mapbox.value.settings.vertScale / (mapSpec[mapbox.value.settings.gridInfo].defaultSize || mapbox.value.settings.size) * mapbox.value.settings.size
      mapbox.value.settings.size = distance
      // Ver3 has no height ratio (user decision 2026-12-07): the height scale stays as set
      if (mapbox.value.settings.fixedRatio && !props.v3) {
        mapbox.value.settings.vertScale = tmpRatio * (mapSpec[mapbox.value.settings.gridInfo].defaultSize || mapbox.value.settings.size) / mapbox.value.settings.size
      }
      setGrid(mapbox, [mapbox.value.settings.lng, mapbox.value.settings.lat], false)
      useEvent('map:changeMapSize', mapbox.value.settings.size)
    }
    animationFrameId = requestAnimationFrame(() => {
      resize()
      animationFrameId = null
    })
  }

  function onResizeEnd() {
    setGrid(mapbox, [mapbox.value.settings.lng, mapbox.value.settings.lat], false)
    mapCanvas.value!.style.cursor = ''
    mapbox.value.map?.off('mousemove', onResize)
    mapbox.value.map?.off('touchmove', onResize)
    useEvent('map:changeMapSize', mapbox.value.settings.size)
    mapbox.value.map?.scrollZoom.enable()
    gridState = 'none'
  }

  /** Ver3: the foot of the rotate handle's stem lies on the top edge; there the handle wins over resizing */
  function onRotateHandle(point: { x: number, y: number }) {
    return !!props.v3 && !!mapbox.value.map?.queryRenderedFeatures([point.x, point.y], { layers: ['rotateArea'] }).length
  }

  function setMouse() {
    // centerArea - move
    mapbox.value.map?.on('mouseenter', 'centerArea', () => {
      if (!props.v3) mapbox.value.map!.setPaintProperty('centerArea', 'fill-opacity', 0.3)
      mapCanvas.value!.style.cursor = 'move'
    })

    mapbox.value.map?.on('mouseleave', 'centerArea', () => {
      if (!props.v3) mapbox.value.map!.setPaintProperty('centerArea', 'fill-opacity', 0.2)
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
      if (!props.v3) mapbox.value.map!.setPaintProperty('rotateArea', 'fill-color', 'rgba(0, 0, 0, 0)')
      mapCanvas.value!.style.cursor = props.v3 ? ROTATE_CURSOR : 'move'
    })

    mapbox.value.map?.on('mouseleave', 'rotateArea', () => {
      if (!props.v3) mapbox.value.map!.setPaintProperty('rotateArea', 'fill-color', 'rgba(0, 0, 0, 0)')
      // Ver3: the pointer leaves the small handle while dragging; keep the rotate cursor until the drag ends
      if (props.v3 && gridState === 'isRotate') return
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
      mapbox.value.map!.setPaintProperty('sideLines', 'line-width', 5)
      mapbox.value.map!.setPaintProperty('sideLines', 'line-opacity', 0.3)
      mapCanvas.value!.style.cursor = 'move'
    })

    mapbox.value.map?.on('mouseleave', 'sideLines', () => {
      mapbox.value.map!.setPaintProperty('sideLines', 'line-opacity', 0)
      mapbox.value.map!.setPaintProperty('sideLines', 'line-width', 10)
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
  <div id="map" :class="mapClass"></div>
  <slot />
</template>

<style lang="scss" scoped>
#map {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 100%;
}

:deep(.mapboxgl-ctrl-group) {
  background: transparent;
  box-shadow: none;
  border-radius: 0;

  .select-menu {
    width: 41px;
    height: 41px;
    margin-bottom: 10px;
  }

  button, .native-icon {
    -webkit-appearance: none;
    -moz-appearance: none;
    appearance: none;
    outline: none;
    overflow: hidden;
    display: block;
    width: 41px;
    height: 41px;
    color: $textColor;
    background: transparent;
    text-align: center;
    border-radius: 100%;
    margin-bottom: 10px;
    border: solid 1px $textColor;
    @include grass-button;

    &:hover {
      border: solid 1px aquamarine;
      @include shadow-4
    }

    svg {
      margin: auto;
    }
  }

  .select-menu-box:focus-within {
    .native-icon {
      border: solid 1px aquamarine;
      @include shadow-4
    }
  }

  .select-menu-icon {
    color: $textColor !important;

    &:hover, &:active, &:focus {
      color: $textColor !important;
    }

    svg {
      margin: 10px auto auto;
    }
  }
}

:deep(.mapboxgl-ctrl-top-right) {
  margin-top: 10px;
}

:deep(.mapboxgl-ctrl) {
  margin-top: 0;
  margin-bottom: 0;
}

:deep(.mapboxgl-ctrl button.mapboxgl-ctrl-zoom-in .mapboxgl-ctrl-icon) {
  background-image: url("../assets/svg/zoomin.svg");
}

:deep(.mapboxgl-ctrl button.mapboxgl-ctrl-zoom-out .mapboxgl-ctrl-icon) {
  background-image: url("../assets/svg/zoomout.svg");
}

:deep(.mapboxgl-ctrl button.mapboxgl-ctrl-compass .mapboxgl-ctrl-icon) {
  background-image: url("../assets/svg/compass.svg");
}

// Ver3: the map controls as an M3 vertical toolbar (user decision 2026-12-07): one surface-container pill of standard
// icon buttons (40px, icons on-surface-variant), dividers between the kinds (home | zoom and compass | grid direction
// | style and effect area). The Ver2 icons carry a fill attribute and the zoom / compass icons are background images:
// CSS fill beats the attribute, and the images become masks
#map.v3 {
  :deep(.mapboxgl-ctrl-bottom-right) {
    margin: 0 .75rem .75rem 0;
  }

  // The pill: every control group on the same surface, rounded at both ends (the attribution below stays outside)
  :deep(.mapboxgl-ctrl-group) {
    margin: 0;
    padding: 2px 4px;
    border-radius: 0;
    background: var(--md-sys-color-surface-container);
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

  // Phones (COMPACT_QUERY of useV3Layout): no zoom buttons, the map zooms by pinching (user decision 2026-12-08); the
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
    // .native-icon: the icon over the phone's native style select (SelectMenu), circled by the Ver2 rule above
    button, .select-menu-box.has-icon, .native-icon {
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

      // Effect area switched off (the Ver2 control dims its icon with this fill): M3 disabled-like 38%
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
