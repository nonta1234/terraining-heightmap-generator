// The map itself: makes the mapbox Map in #map and binds what it needs once (the buttons, the frame drags, the
// style load that builds the layers again, click and zoom)

import mapboxgl, { Map, NavigationControl } from 'mapbox-gl'
import { HillshadeButton } from './controls/hillshade'
import { HomeButton } from './controls/home'
import { ResetGridDirection } from './controls/resetDirection'
import { StyleButton } from './controls/style'
import { frameGeometry } from './frame'
import { bindFrameInteraction } from './interaction'
import { buildStyleLayers, setDataAttribution, setTerrainScale, updateMoveArea } from './layers'
import { useMapbox } from './state'
import { usableBathymetry, usableDemSource, usableWaterSource } from '~/core/sources/definitions'
import { setGrid } from './sync'
import type { DataSources } from '~/types/sources'

export type MapDevice = { isMobile: boolean, isIos: boolean }

/**
 * The bottom-right toolbar. addControl puts each one before the earlier ones, so the toolbar reads bottom to top in
 * this order; its rounded ends and dividers (MapBox.vue CSS) follow that place and order (mobile layout, 2026-12-08)
 */
const addControls = (map: Map, { isIos }: MapDevice) => {
  const mapView = useMapView()
  for (const control of [
    new HillshadeButton(mapView.hillshade),
    new StyleButton(),
    new ResetGridDirection({ isIos }),
    new NavigationControl({ visualizePitch: true }),
    new HomeButton(),
  ]) {
    map.addControl(control, 'bottom-right')
  }
}

/**
 * Make the map in the #map element on the area of useArea. Call from MapBox.vue onMounted: the height scale watch
 * belongs to that component and stops with it
 */
export const mountMap = (device: MapDevice) => {
  const mapbox = useMapbox()
  const area = useArea()
  const apiKeys = useApiKeys()
  const dataSources = (): DataSources => ({
    demSource: usableDemSource(area.demSource, apiKeys),
    waterSource: usableWaterSource(area.waterSource, apiKeys),
    bathymetry: usableBathymetry(area.bathymetry, apiKeys),
  })
  const hc = useHeightConversion()
  const mapView = useMapView()
  mapboxgl.workerCount = 4

  const map = markRaw(new Map({
    accessToken: useRuntimeConfig().public.mapboxToken,
    antialias: true,
    container: 'map',
    style: INITIAL_MAP_STYLE,
    center: [area.lng, area.lat],
    zoom: mapView.zoom,
  }))
  mapbox.value.map = map
  mapbox.value.grid = frameGeometry(mapSpec[area.preset].grid, area.lng, area.lat, area.sizeKm, area.angle)

  map.on('load', () => {
    addControls(map, device)
    bindFrameInteraction(map)
  })

  // Every style load (the first and each style change): a style change drops all that the app added
  map.on('style.load', () => {
    buildStyleLayers(map, mapbox.value.grid!, area, {
      styleName: map.style?.stylesheet.name ?? '',
      hillshade: mapView.hillshade,
      heightScale: hc.heightScale,
      isMobile: device.isMobile,
    })
    setDataAttribution(map, dataSources())
  })

  // The attributions of the sources the Preview uses (Map tab, a loaded project, a key entered or removed)
  watch(() => JSON.stringify(dataSources()), () => setDataAttribution(map, dataSources()))

  // The relief follows the height scale as it is edited (Map tab, a loaded project)
  watch(() => hc.heightScale, s => setTerrainScale(map, s))

  map.on('click', (e) => {
    setGrid([e.lngLat.lng, e.lngLat.lat], true)
  })

  map.on('zoom', () => {
    mapView.zoom = map.getZoom()
    // The move area keeps a minimum size on screen
    updateMoveArea(map, area)
  })
}
