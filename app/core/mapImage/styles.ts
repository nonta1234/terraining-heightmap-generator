// Map image styles per source (ADR 0016: the list follows the source; no user style URL).
// MapTiler IDs: the v4 standard maps, as listed by @maptiler/client 3.4.0 (MapStyle). OpenFreeMap: the styles it
// serves (`https://tiles.openfreemap.org/styles/<id>`, 2026-12-13; no imagery), drawn here by MapLibre (ADR 0023)

export type MapImageSource = 'openfreemap' | 'mapbox' | 'maptiler'

interface MapImageStyle {
  /** Style path in the request URL (Mapbox `owner/id`, MapTiler map ID, OpenFreeMap style name) */
  id: string
  label: string
  /** Short name for the file name: `lng_lat_angle_<slug>.png` */
  slug: string
  /** Satellite imagery: the attribution names the imagery provider */
  imagery: boolean
}

export const MAP_IMAGE_STYLES: Record<MapImageSource, MapImageStyle[]> = {
  openfreemap: [
    { id: 'liberty', label: 'Liberty', slug: 'liberty', imagery: false },
    { id: 'bright', label: 'Bright', slug: 'bright', imagery: false },
    { id: 'positron', label: 'Positron', slug: 'positron', imagery: false },
    { id: 'dark', label: 'Dark', slug: 'dark', imagery: false },
    { id: 'fiord', label: 'Fiord', slug: 'fiord', imagery: false },
  ],
  mapbox: [
    { id: 'mapbox/streets-v12', label: 'Streets', slug: 'streets', imagery: false },
    { id: 'mapbox/outdoors-v12', label: 'Outdoors', slug: 'outdoors', imagery: false },
    { id: 'mapbox/light-v11', label: 'Light', slug: 'light', imagery: false },
    { id: 'mapbox/dark-v11', label: 'Dark', slug: 'dark', imagery: false },
    { id: 'mapbox/satellite-v9', label: 'Satellite', slug: 'satellite', imagery: true },
    { id: 'mapbox/satellite-streets-v12', label: 'Satellite Streets', slug: 'satellite-streets', imagery: true },
  ],
  maptiler: [
    { id: 'streets-v4', label: 'Streets', slug: 'streets', imagery: false },
    { id: 'base-v4', label: 'Base', slug: 'base', imagery: false },
    { id: 'outdoor-v4', label: 'Outdoor', slug: 'outdoor', imagery: false },
    { id: 'satellite-v4', label: 'Satellite', slug: 'satellite', imagery: true },
    { id: 'hybrid-v4', label: 'Satellite Hybrid', slug: 'hybrid', imagery: true },
  ],
}

export const SOURCE_LABEL: Record<MapImageSource, string> = { openfreemap: 'OpenFreeMap', mapbox: 'Mapbox', maptiler: 'MapTiler' }

/** Drawn on the image: the static images are fetched without their own (it would repeat on every tile) */
export const attributionOf = (source: MapImageSource, style: MapImageStyle) => source === 'openfreemap'
  ? '© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors'
  : source === 'mapbox'
    ? (style.imagery ? '© Maxar © Mapbox © OpenStreetMap' : '© Mapbox © OpenStreetMap')
    : '© MapTiler © OpenStreetMap contributors'

export const styleById = (source: MapImageSource, id: string) => MAP_IMAGE_STYLES[source].find(s => s.id === id)
