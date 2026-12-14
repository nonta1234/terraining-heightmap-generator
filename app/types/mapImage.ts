// Map images (ADR 0016, ADR 0023): sources, plan, the worker's job, progress and result

export type MapTilerAccess = 'static' | 'tiles'

export interface OfmRenderer {
  /** One section centered on (lng, lat): an ImageBitmap of side × side device px */
  render(lng: number, lat: number, zoom: number, bearing: number): Promise<ImageBitmap>
  /** Network requests so far (attempts included) */
  requests(): number
  retries(): number
  dispose(): void
}

export type MapImageMethod = 'bearing' | 'local' | 'xyz'

export interface MapImageArea {
  lng: number
  lat: number
  sizeKm: number
  angle: number
  /** Part of the side cut off on each side (0: the whole area) */
  offset: number
}

export type SizingMode = 'auto' | 'custom'

export interface MapImagePlan {
  method: MapImageMethod
  zoom: number
  /** Side of the image written (px) */
  size: number
  /** Side at full detail of the zoom (px); scaled to size when they differ */
  native: number
  /** Images / tiles fetched */
  images: number
}

export interface TileRequest {
  /** Index in the grid, row by row (the progress squares) */
  index: number
  /** Top-left of the drawn square from the area's center (native px) */
  x: number
  y: number
  /** Center (degrees): static images */
  lng: number
  lat: number
  /** XYZ tile */
  tile?: { z: number, x: number, y: number }
}

export type MapImageSource = 'openfreemap' | 'mapbox' | 'maptiler'

export interface MapImageJob {
  source: MapImageSource
  /** Style path / map ID */
  style: string
  key: string
  area: MapImageArea
  plan: MapImagePlan
  attribution: string
  /** XYZ tiles: JPEG for imagery (smaller), PNG for the drawn maps */
  imagery: boolean
  /** Logo drawn at the bottom left: Mapbox always; MapTiler on the free plan (its terms) */
  logo?: 'mapbox' | 'maptiler'
}

/** skipped: a corner of the north-up grid outside the rotated area, not fetched */
export type TileState = 'waiting' | 'fetching' | 'retrying' | 'done' | 'retried' | 'skipped'

export interface MapImageProgress {
  phase: 'fetching' | 'encoding'
  tiles: TileState[]
  cols: number
}

export interface MapImageResult {
  blob: Blob
  size: number
  ms: number
  retries: number
}
