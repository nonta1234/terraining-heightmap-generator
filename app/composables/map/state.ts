// State of the map: the mapbox Map and the area frame shapes (frameGeometry) of the area in useArea

import type { Mapbox } from '~/types/types'

/**
 * The map and its frame shapes, one for the app. Not deep reactive (nothing watches them): the code calls the raw
 * mapbox Map and not a Vue proxy of it, which on every call of a drag would go through the proxy traps
 */
const mapbox = shallowRef<Mapbox>({ map: undefined, grid: undefined })

export const useMapbox = () => mapbox
