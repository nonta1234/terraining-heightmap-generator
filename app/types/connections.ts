// Connections to the tile providers: the lanes of the fetch scheduler and the map images. Their requests at a time
// are in core/fetch/connections.ts (CONNECTIONS)
import type { RasterDemSourceId, WaterSourceId } from './sources'

export type ConnectionId =
  | RasterDemSourceId
  | WaterSourceId
  /** Mapterhorn's regional files (the max zoom of a region, one byte range each) */
  | 'mapterhorn-region'
  /** Map images from the static map APIs or MapTiler's raster tiles (map image worker) */
  | 'mapbox-map-image'
  | 'maptiler-map-image'

export interface ConnectionLimit {
  /** Requests at a time when a lane starts */
  initial: number
  /** The ceiling of the scheduler's AIMD increase; equal to initial, the lane stays there */
  max: number
  /** Requests at a time over every thread and tab of this origin (Web Locks). Absent: per thread only */
  shared?: number
}
