import mapboxgl, { Map, type GeoJSONSource } from 'mapbox-gl'
import * as turf from '@turf/turf'
import type { Mapbox, LngLat } from '~/types/types'
import { frameGeometry } from './map/frame'

export const getGridAngle = (mapbox?: Ref<Mapbox>) => {
  const _mapbox = mapbox || useMapbox()
  const area = useArea()
  const point1 = [area.lng, area.lat]
  const point2 = _mapbox.value.grid?.gridArea.features[0]!.geometry.coordinates[0]![0] // default: -135
  return (turf.rhumbBearing(point1, point2!) + 315) % 360 - 180
}

export const setGrid = (mapbox: Ref<Mapbox>, lnglat: LngLat, panTo: boolean) => {
  const _lng = ((lnglat[0] + 540) % 360) - 180
  let _lat = lnglat[1]
  if (lnglat[1] > 85) {
    _lat = 85
  } else if (lnglat[1] < -85) {
    _lat = -85
  }

  const area = useArea()
  mapbox.value.isUpdating = true
  area.lng = _lng
  area.lat = _lat
  const gridSpec = mapSpec[area.preset].grid

  mapbox.value.grid = frameGeometry(gridSpec, _lng, _lat, area.sizeKm, area.angle)

  if (mapbox.value.grid.playArea) {
    (mapbox.value.map?.getSource('play') as GeoJSONSource).setData(mapbox.value.grid.playArea)
  }
  (mapbox.value.map?.getSource('center') as GeoJSONSource).setData(mapbox.value.grid.centerArea);
  (mapbox.value.map?.getSource('side') as GeoJSONSource).setData(mapbox.value.grid.sideLines)
  updateGridHandles(mapbox.value.map, mapbox.value.grid, area)

  useMapView().zoom = mapbox.value.map!.getZoom()

  mapbox.value.isUpdating = false
  if (panTo) {
    mapbox.value.map?.panTo([area.lng, area.lat])
  }
}

export const createMapInstance = () => {
  const mapbox = useMapbox()
  const config = useRuntimeConfig()

  const area = useArea()
  mapboxgl.workerCount = 4

  mapbox.value.map = new Map({
    accessToken: config.public.mapboxToken,
    antialias: true,
    container: 'map',
    style: INITIAL_MAP_STYLE,
    center: [area.lng, area.lat],
    zoom: useMapView().zoom,
  })

  const gridSpec = mapSpec[area.preset].grid

  mapbox.value.grid = frameGeometry(
    gridSpec,
    area.lng,
    area.lat,
    area.sizeKm,
    area.angle,
  )
}

export const useMapbox = () => {
  const mapbox = useState<Mapbox>('mapbox', () => {
    return {
      map: undefined,
      grid: undefined,
      isUpdating: false,
    }
  })
  return mapbox
}
