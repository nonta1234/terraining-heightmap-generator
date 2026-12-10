// The map: the facade the components use; the pieces are in map/: state.ts (the Map and the frame shapes), sync.ts
// (the area to the map), frame.ts (shapes), layers.ts (what the map draws), controls/ (the buttons)

import mapboxgl, { Map } from 'mapbox-gl'
import { frameGeometry } from './map/frame'
import { useMapbox } from './map/state'

export { useMapbox } from './map/state'
export { getGridAngle, setGrid } from './map/sync'

export const createMapInstance = () => {
  const mapbox = useMapbox()
  const config = useRuntimeConfig()

  const area = useArea()
  mapboxgl.workerCount = 4

  mapbox.value.map = markRaw(new Map({
    accessToken: config.public.mapboxToken,
    antialias: true,
    container: 'map',
    style: INITIAL_MAP_STYLE,
    center: [area.lng, area.lat],
    zoom: useMapView().zoom,
  }))

  const gridSpec = mapSpec[area.preset].grid

  mapbox.value.grid = frameGeometry(
    gridSpec,
    area.lng,
    area.lat,
    area.sizeKm,
    area.angle,
  )
}
