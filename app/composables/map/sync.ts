// The area (useArea) to the map: setGrid moves or resizes the area, recomputes the frame shapes and updates the
// sources (layers.ts); getGridAngle reads the area angle back from the frame

import * as turf from '@turf/turf'
import type { Mapbox, LngLat } from '~/types/types'
import { frameGeometry } from './frame'
import { updateFrameSources } from './layers'
import { useMapbox } from './state'

export const getGridAngle = (mapbox?: Ref<Mapbox>) => {
  const _mapbox = mapbox || useMapbox()
  const area = useArea()
  const point1 = [area.lng, area.lat]
  const point2 = _mapbox.value.grid?.gridArea.features[0]!.geometry.coordinates[0]![0] // default: -135
  return (turf.rhumbBearing(point1, point2!) + 315) % 360 - 180
}

/** Put the area center at lnglat (lng wrapped, lat clamped to ±85) with the size and angle of useArea; panTo pans the map there */
export const setGrid = (mapbox: Ref<Mapbox>, lnglat: LngLat, panTo: boolean) => {
  const _lng = ((lnglat[0] + 540) % 360) - 180
  let _lat = lnglat[1]
  if (lnglat[1] > 85) {
    _lat = 85
  } else if (lnglat[1] < -85) {
    _lat = -85
  }

  const area = useArea()
  area.lng = _lng
  area.lat = _lat
  const gridSpec = mapSpec[area.preset].grid

  mapbox.value.grid = frameGeometry(gridSpec, _lng, _lat, area.sizeKm, area.angle)
  updateFrameSources(mapbox.value.map, mapbox.value.grid, area)

  useMapView().zoom = mapbox.value.map!.getZoom()

  if (panTo) {
    mapbox.value.map?.panTo([area.lng, area.lat])
  }
}
