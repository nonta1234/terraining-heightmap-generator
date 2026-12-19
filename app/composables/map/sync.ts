// The area (useArea) to the map: setGrid moves or resizes the area, recomputes the frame shapes and updates the
// sources (layers.ts)

import type { LngLat } from '~/types/map'
import { frameGeometry } from './frame'
import { updateFrameSources } from './layers'
import { useMapbox } from './state'
import { AREA_MAX_LAT } from '~/utils/const'

/** An angle within -180 (included) to 180, whatever the turns that led to it */
export const wrapAngle = (angle: number) => ((angle + 180) % 360 + 360) % 360 - 180

/** The area angle, wrapped */
export const getGridAngle = () => wrapAngle(useArea().angle)

/**
 * Put the area center at lnglat (lng wrapped, lat clamped to ±AREA_MAX_LAT) with the size and angle of useArea; panTo pans the
 * map there. The area and the frame shapes always follow; the map only once it is there and its style is loaded (a
 * style change in progress or no map yet: nothing on it, the next style load builds the frame from the shapes)
 */
export const setGrid = (lnglat: LngLat, panTo: boolean) => {
  const mapbox = useMapbox()
  const _lng = ((lnglat[0] + 540) % 360) - 180
  const _lat = Math.min(Math.max(lnglat[1], -AREA_MAX_LAT), AREA_MAX_LAT)

  const area = useArea()
  area.lng = _lng
  area.lat = _lat

  mapbox.value.grid = frameGeometry(area)
  const map = mapbox.value.map
  if (!map) return
  // No frame source while a style is loading (updateFrameSources does nothing): not isStyleLoaded, which is false
  // while tiles are loading too
  updateFrameSources(map, mapbox.value.grid, area)
  useMapView().zoom = map.getZoom()
  if (panTo) map.panTo([area.lng, area.lat])
}
