import type { DemEncoding } from './types'

/** Terrain-RGB (Mapbox / MapTiler): h = -10000 + (R * 65536 + G * 256 + B) * 0.1 */
export const decodeTerrainRgb = (arr: Uint8ClampedArray): Float32Array => {
  const length = arr.length / 4
  const elevs = new Float32Array(length)
  let i4 = 0
  for (let i = 0; i < length; i++) {
    elevs[i] = -10000 + (arr[i4]! * 6553.6 + arr[i4 + 1]! * 25.6 + arr[i4 + 2]! * 0.1)
    i4 += 4
  }
  return elevs
}

/** Terrarium: h = R * 256 + G + B / 256 - 32768 */
export const decodeTerrarium = (arr: Uint8ClampedArray): Float32Array => {
  const length = arr.length / 4
  const elevs = new Float32Array(length)
  let i4 = 0
  for (let i = 0; i < length; i++) {
    elevs[i] = arr[i4]! * 256 + arr[i4 + 1]! + arr[i4 + 2]! / 256 - 32768
    i4 += 4
  }
  return elevs
}

/** Choose the RGB -> elevation conversion by the source encoding (ADR 0018 §5). */
export const decodeByEncoding = (rgba: Uint8ClampedArray, encoding: DemEncoding): Float32Array =>
  encoding === 'terrarium' ? decodeTerrarium(rgba) : decodeTerrainRgb(rgba)
