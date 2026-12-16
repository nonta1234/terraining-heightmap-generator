// Shape of an area: a rectangle of square pixels (Custom preset) or a square. The pixel counts define the shape; the
// height in km follows from the width, so the two can never disagree

import { getExtentInWorldCoords } from '~/utils/getExtent'
import type { RasterSize, SamplingMode } from '~/types/grid'

/** Pixel intervals across a side of n pixels: vertex sampling puts the first and last pixels on the edges */
export const intervalsOf = (n: number, sampling: SamplingMode) => (sampling === 'vertex' ? n - 1 : n)

/** Height (km) of an area `widthKm` wide with nx × ny pixels */
export const heightKmOf = (widthKm: number, nx: number, ny: number, sampling: SamplingMode) =>
  nx === ny ? widthKm : widthKm * intervalsOf(ny, sampling) / intervalsOf(nx, sampling)

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
/** Largest number an aspect ratio is shown with; beyond it a decimal reads better (1.78:1, not 1919:1079) */
const ASPECT_TERM_MAX = 100

/** Aspect ratio of an nx × ny area as text, from the intervals as the sizes in km: "2:1", or "1.78:1" / "1:1.78" */
export const aspectText = (nx: number, ny: number, sampling: SamplingMode) => {
  const w = intervalsOf(nx, sampling)
  const h = intervalsOf(ny, sampling)
  const d = gcd(w, h)
  if (Math.max(w, h) / d <= ASPECT_TERM_MAX) return `${w / d}:${h / d}`
  return w >= h ? `${(w / h).toFixed(2)}:1` : `1:${(h / w).toFixed(2)}`
}

/** Pixel counts as text: "1025", or "2049 × 1025" when not square */
export const resolutionText = (nx: number, ny: number) => (nx === ny ? `${nx}` : `${nx} × ${ny}`)

/** Same width and height (layers belong together only on grids of one size) */
export const sameSize = (a: RasterSize, b: RasterSize) => a.width === b.width && a.height === b.height

/**
 * The unrotated area in world pixels at zoom 0: the centered part of the square over its longer side
 * (getExtentInWorldCoords), so a rectangle is a pixel-exact crop of that square
 */
export const areaInWorldCoords = (lng: number, lat: number, widthKm: number, heightKm: number, pixelsPerTile = 256) => {
  const long = Math.max(widthKm, heightKm)
  const { topleft, topright, centerX, centerY } = getExtentInWorldCoords(lng, lat, long, 0, pixelsPerTile)
  const side = topright.x - topleft.x
  return {
    centerX,
    centerY,
    width: widthKm === long ? side : side * widthKm / long,
    height: heightKm === long ? side : side * heightKm / long,
  }
}
