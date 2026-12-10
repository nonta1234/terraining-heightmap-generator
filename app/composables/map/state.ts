// State of the map: the mapbox Map and the area frame shapes (frameGeometry) of the area in useArea

import type { Mapbox } from '~/types/types'

/** The map and its frame shapes (Nuxt useState: one for the app) */
export const useMapbox = () => useState<Mapbox>('mapbox', () => ({ map: undefined, grid: undefined }))
