// Raster DEM source definitions (ADR 0018)

export type DemEncoding = 'terrain-rgb' | 'terrarium'
export type ImageFormat = 'webp' | 'png'
export type SourceAuth = 'maptiler' | 'mapbox' | 'none'
export type SourceRole = 'terrain' | 'bathymetry'
export type RasterDemSourceId = 'maptiler' | 'mapbox' | 'mapterhorn' | 'maptiler-ocean'

export interface RasterDemSource {
  id: RasterDemSourceId
  role: SourceRole
  label: string
  encoding: DemEncoding
  format: ImageFormat
  tileSize: 512
  minZoom: number
  /** The highest zoom that is guaranteed everywhere */
  maxZoom: number
  auth: SourceAuth
  url: (z: number, x: number, y: number, key: string) => string
  /** Initial number of concurrent requests (ADR 0012 §2) */
  concurrency: number
  attribution: string
}

/** API keys owned by the user. Never log them. */
export interface SourceKeys {
  maptiler?: string
  mapbox?: string
}
