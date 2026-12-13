// Raster DEM source definitions (ADR 0018)

export type DemEncoding = 'terrain-rgb' | 'terrarium'
export type ImageFormat = 'webp' | 'png'
export type SourceAuth = 'maptiler' | 'mapbox' | 'none'
type SourceRole = 'terrain' | 'bathymetry'
export type RasterDemSourceId = 'maptiler' | 'mapbox' | 'mapterhorn' | 'maptiler-ocean' | 'mapzen-ocean'

export interface RasterDemSource {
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
  /** Initial number of concurrent requests (ADR 0012 §2) */
  concurrency: number
  /** Ceiling of the concurrent requests, below the scheduler's own (16). Absent: the scheduler's */
  maxConcurrency?: number
  /**
   * Keyless sources run on the provider's own means (ADR 0023): the tiles all DLs of this browser may take from it in
   * an hour (dl/keylessQuota.ts). Absent: no limit
   */
  hourlyTileLimit?: number
  attribution: string
  /**
   * The pyramid leaves out tiles that add nothing to their ancestor (404, e.g. over the sea): its 404s are remembered
   * for the session (FetchContext)
   */
  sparse?: boolean
  /** Zooms above maxZoom that exist only in some regions (ADR 0018 §4). Absent: none */
  regional?: RegionalZooms
  /**
   * Sub-pixel position of the zoom levels relative to maxZoom (pixels of that zoom, both axes; + = a pixel's value
   * belongs further right / down than its center). The provider's pyramid is not made by 2 × 2 averaging, so the
   * levels are offset from each other (measured with the dev panel's Zoom alignment). Absent: 0
   */
  levelShift?: (zoom: number) => number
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
  /** Concurrent requests (lane `<source id>-region`; fixed, no AIMD increase) */
  concurrency: number
}

/** Vector tile source for water polygons (ADR 0005 §17, ADR 0023) */
export interface VectorWaterSource {
  id: 'maptiler-vector' | 'openfreemap'
  label: string
  minZoom: number
  maxZoom: number
  auth: SourceAuth
  /**
   * Tile URLs: fixed, or the versioned template of a TileJSON (`{z}/{x}/{y}` in its `tiles`), read once per Preview or
   * DL so that one operation stays on one version (fetch/water.ts resolveWaterTiles)
   */
  tiles: { url: (z: number, x: number, y: number, key: string) => string } | { tileJson: string }
  concurrency: number
  /** Ceiling of the concurrent requests, below the scheduler's own (16). Absent: the scheduler's */
  maxConcurrency?: number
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
