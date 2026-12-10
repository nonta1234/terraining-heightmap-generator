// The area (useArea) to the map: setGrid moves or resizes the area, recomputes the frame shapes and updates the
// sources (layers.ts); getGridAngle reads the area angle back from the frame

import * as turf from '@turf/turf'
import type { LngLat } from '~/types/types'
import { frameGeometry } from './frame'
import { updateFrameSources } from './layers'
import { useMapbox } from './state'

export const getGridAngle = () => {
  const area = useArea()
  const point1 = [area.lng, area.lat]
  const point2 = useMapbox().value.grid?.gridArea.features[0]!.geometry.coordinates[0]![0] // default: -135
  return (turf.rhumbBearing(point1, point2!) + 315) % 360 - 180
}

/**
 * Put the area center at lnglat (lng wrapped, lat clamped to ±85) with the size and angle of useArea; panTo pans the
 * map there. The area and the frame shapes always follow; the map only once it is there and its style is loaded (a
 * style change in progress or no map yet: nothing on it, the next style load builds the frame from the shapes)
 */
export const setGrid = (lnglat: LngLat, panTo: boolean) => {
  const mapbox = useMapbox()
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
  const map = mapbox.value.map
  if (!map) return
  // No frame source while a style is loading (updateFrameSources does nothing): not isStyleLoaded, which is false
  // while tiles are loading too
  updateFrameSources(map, mapbox.value.grid, area)
  useMapView().zoom = map.getZoom()
  if (panTo) map.panTo([area.lng, area.lat])
}
