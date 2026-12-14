import * as turf from '@turf/turf'
import type { Extent } from '~/types/geometry'
import { lng2pixel, lat2pixel } from '~/utils/tiles'

/**
 * Returns the world pixel coordinates of each side in any km square.
 * @param lng Center longitude
 * @param lat Center latitude
 * @param size km
 * @param offset Inward offset (0 - 0.5)
 * @param pixelsPerTile default 256, Mapbox Terrain-DEM v1 \@2x is 512
 * @returns World pixel coordinates
 */
export const getExtentInWorldCoords = (lng: number, lat: number, size: number, offset = 0, pixelsPerTile = 256): Extent => {
  const centerX = lng2pixel(lng, 0, pixelsPerTile)
  const centerY = lat2pixel(lat, 0, pixelsPerTile)
  const _offset = Math.min(Math.max(offset, 0), 0.5)

  const buffer = turf.buffer(
    turf.point([lng, lat]),
    size / 2,
    { units: 'kilometers' },
  )

  const _north = buffer!.geometry.coordinates[0]![8]![1] as number
  const _south = buffer!.geometry.coordinates[0]![24]![1] as number
  const _east = buffer!.geometry.coordinates[0]![0]![0] as number
  const _west = buffer!.geometry.coordinates[0]![16]![0] as number

  const width = lng2pixel(_east, 0, pixelsPerTile) + (_east > _west ? 0 : pixelsPerTile) - lng2pixel(_west, 0, pixelsPerTile)
  const height = lat2pixel(_south, 0, pixelsPerTile) - lat2pixel(_north, 0, pixelsPerTile)

  // Calculate the length of the side of the square with the least error.
  const side = Math.sqrt(width * width + height * height) / Math.SQRT2
  const halfSide = side / 2
  const offsetPixels = side * _offset

  const x0 = centerX - halfSide + offsetPixels
  const x1 = centerX + halfSide - offsetPixels
  const y0 = centerY - halfSide + offsetPixels
  const y1 = centerY + halfSide - offsetPixels

  return {
    topleft: { x: x0, y: y0 },
    topright: { x: x1, y: y0 },
    bottomleft: { x: x0, y: y1 },
    bottomright: { x: x1, y: y1 },
    centerX,
    centerY,
  }
}
