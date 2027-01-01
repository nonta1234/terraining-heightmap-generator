// Tile sources: their ids, the connections to the providers and the choices of a project (Area: terrain, water and
// seabed source; ADR 0023)

export type RasterDemSourceId = 'maptiler' | 'mapbox' | 'mapterhorn' | 'maptiler-ocean' | 'mapzen-ocean'
export type WaterSourceId = 'maptiler-vector' | 'openfreemap'
/**
 * A connection to a tile provider: a lane of the fetch scheduler (the source ids and Mapterhorn's regional files) or
 * the map images. Its requests at a time are in core/fetch/connections.ts (CONNECTIONS)
 */
export type ConnectionId =
  | RasterDemSourceId
  | WaterSourceId
  /** Mapterhorn's regional files (the max zoom of a region, one byte range each) */
  | 'mapterhorn-region'
  /** Mapterhorn's PMTiles archives: the tiles of a DL, many in one byte range */
  | 'mapterhorn-archive'
  /** ESA WorldCover land cover map tiles from Terrascope (preview only, fetch/landCover.ts) */
  | 'esa-worldcover'
  /** Map images from the static map APIs or MapTiler's raster tiles (map image worker) */
  | 'mapbox-map-image'
  | 'maptiler-map-image'
/** The seabed sources (core/sources/definitions.ts BATHYMETRY_SOURCES gives the one of each choice) */
export type BathymetrySourceId = Extract<RasterDemSourceId, 'mapzen-ocean' | 'maptiler-ocean'>

/** Terrain source of a project: Mapterhorn needs no key */
export const DEM_SOURCES = ['mapterhorn', 'maptiler', 'mapbox'] as const
export type DemSource = typeof DEM_SOURCES[number]
/** Water polygons and lines: OpenFreeMap (no key) or MapTiler, the same OpenMapTiles data */
export const WATER_SOURCES = ['openfreemap', 'maptiler'] as const
export type WaterSource = typeof WATER_SOURCES[number]
/** How fine the water tiles are (core/grid/waterZoom.ts) */
export const WATER_DETAILS = ['low', 'mid', 'high'] as const
export type WaterDetail = typeof WATER_DETAILS[number]
/** Seabed of the ocean: none (a fixed depth), Mapzen (no key) or MapTiler Ocean */
export const BATHYMETRY_CHOICES = ['none', 'mapzen', 'maptiler'] as const
export type Bathymetry = typeof BATHYMETRY_CHOICES[number]

/** The data sources a Preview would use, for setDataAttribution */
export interface DataSources {
  demSource: DemSource
  waterSource: WaterSource
  bathymetry: Bathymetry
}

export type KeyService = 'maptiler' | 'mapbox'

/** valid: the TileJSON came; refused: the key itself was refused; restricted (Mapbox): a valid token, but not for the
 * terrain from this site; unknown: no answer or another status (the key is not judged) */
export type KeyCheck = 'valid' | 'refused' | 'restricted' | 'unknown'

export type DemEncoding = 'terrain-rgb' | 'terrarium'

export type ImageFormat = 'webp' | 'png'

export type SourceAuth = 'maptiler' | 'mapbox' | 'none'

export type SourceRole = 'terrain' | 'bathymetry'

export interface RasterDemSource {
  /** Also the scheduler lane: its requests at a time are in fetch/connections.ts */
  id: RasterDemSourceId
  role: SourceRole
  label: string
  encoding: DemEncoding
  format: ImageFormat
  /**
   * Tile side in px. The pipeline works in the 512 px world: a 256 px source serves zoom z of that world with its own
   * zoom z + 1 (its url adds the 1), whose tiles cover the same pixels
   */
  tileSize: 512 | 256
  minZoom: number
  /** The highest zoom that is guaranteed everywhere */
  maxZoom: number
  auth: SourceAuth
  url: (z: number, x: number, y: number, key: string) => string
  attribution: string
  /**
   * The pyramid leaves out tiles that add nothing to their ancestor (404, e.g. over the sea): its 404s are remembered
   * for the session (FetchContext)
   */
  sparse?: boolean
  /** Zooms above maxZoom that exist only in some regions (ADR 0018 §4). Absent: none */
  regional?: RegionalZooms
  /** The same tiles in PMTiles archives, which a DL reads instead of the tile URLs (ADR 0018 §3b). Absent: none */
  archives?: TileArchives
  /**
   * Sub-pixel position of the zoom levels relative to maxZoom (pixels of that zoom, both axes; + = a pixel's value
   * belongs further right / down than its center). The provider's pyramid is not made by 2 × 2 averaging, so the
   * levels are offset from each other (measured with the dev panel's Zoom alignment). Absent: 0
   */
  levelShift?: (zoom: number) => number
  /** Step (m) the heights of a zoom are rounded to, when it leaves terraces on level ground (core/grid/heightStep.ts). Absent: none taken out */
  heightStep?: (zoom: number) => number
}

/**
 * Per region tile (zoom `zoom`), the source holds levels above maxZoom up to a max zoom of its own, read from a small
 * request per region tile (a byte range of a file header)
 */
export interface RegionalZooms {
  zoom: number
  url: (x: number, y: number) => string
  /** Single byte range (`bytes=a-b`) holding the max zoom */
  range: string
  /** Max zoom of the region; undefined when the region holds nothing above maxZoom */
  parse: (bytes: ArrayBuffer) => number | undefined
  /** List of all regions with their max zooms (JSON), `parse` gives them by `x/y`: read before a Preview (fetch/regionIndex.ts) */
  index: { url: string, parse: (json: unknown) => ReadonlyMap<string, number> }
  /** The scheduler lane of the regional files, and its requests at a time (fetch/connections.ts) */
  connection: ConnectionId
}

/** PMTiles archives that hold the tiles of a source (fetch/archiveTiles.ts). No key */
export interface TileArchives {
  /** URL of the archive that holds a tile; a missing file (404) means that its tiles do not exist */
  url: (z: number, x: number, y: number) => string
  /** The scheduler lane of the archives, and its requests at a time (fetch/connections.ts) */
  connection: ConnectionId
}

/** Vector tile source for water polygons (ADR 0005 §17, ADR 0023) */
export interface VectorWaterSource {
  /** Also the scheduler lane: its requests at a time are in fetch/connections.ts */
  id: WaterSourceId
  label: string
  minZoom: number
  maxZoom: number
  auth: SourceAuth
  /**
   * Tile URLs: fixed, or the versioned template of a TileJSON (`{z}/{x}/{y}` in its `tiles`), read once per Preview or
   * DL so that one operation stays on one version (fetch/water.ts resolveWaterTiles)
   */
  tiles: { url: (z: number, x: number, y: number, key: string) => string } | { tileJson: string }
  /**
   * Keyless sources run on the provider's own means (ADR 0023): the tiles all DLs of this browser may take from it in
   * an hour (dl/keylessQuota.ts). Absent: no limit
   */
  hourlyTileLimit?: number
  attribution: string
}

/** API keys owned by the user. Never log them. */
export interface SourceKeys {
  maptiler?: string
  mapbox?: string
}
