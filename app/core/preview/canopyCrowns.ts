/**
 * Crowns of a closed canopy seen from afar, baked once into a seamless layer of the ground texture (textures.ts): lit
 * domes of random size, overlapping, with dark gaps between them (cells of a Worley noise). Read where the cards end
 * (drawTrees in shaders.ts), where crowns worked out per pixel would flicker: the mipmaps even them out with the distance
 */
import { GROUND_SIZE } from './groundImage'

/** Crowns along the side of the layer; it covers CANOPY_CROWNS * CANOPY_CROWN_CELL_M (shaders.ts) */
export const CANOPY_CROWNS = 48
/** Direction to the sun on the grid (x right, y down, z up): REAL_SUN_DIR of the shaders */
const SUN: [number, number, number] = [-0.5792, -0.5792, 0.5736]
/** Share of the cells without a crown */
const EMPTY = 0.3
/** Spread of the red channel around 128 (one standard deviation) */
const SPREAD = 40
/** Light of the crowns (-1..1, as canopyCrowns of the shaders reads it) over which their tips are lit */
const TIPS = [0.35, 0.9] as const

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** Integer hash of a cell to 0..1, a different one for each k */
const hash = (x: number, y: number, k: number) => {
  let h = Math.imul(x, 0x27D4EB2D) ^ Math.imul(y, 0x165667B1) ^ Math.imul(k + 1, 0x9E3779B1)
  h = Math.imul(h ^ (h >>> 15), 0x85EBCA6B)
  h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/**
 * Pixels (RGBA) of the layer: red the light of the crowns around 128 (mean 128, so that it fades out into the mipmaps),
 * green a random number of the crown on top (128 in the gaps), blue its lit tips (smoothstep of the red channel, baked so
 * that the mipmaps keep their mean); alpha unused
 */
export const canopyCrownPixels = () => {
  const n = CANOPY_CROWNS
  const size = GROUND_SIZE
  const light = new Float32Array(size * size)
  const ids = new Float32Array(size * size)
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const qx = (i + 0.5) / size * n
      const qy = (j + 0.5) / size * n
      const cx = Math.floor(qx)
      const cy = Math.floor(qy)
      let top = -1
      let value = 0
      let id = 0.5
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          // Wrapped for the hash, so that the layer repeats without a seam
          const hx = (cx + dx + n) % n
          const hy = (cy + dy + n) % n
          const ox = qx - (cx + dx + 0.15 + 0.7 * hash(hx, hy, 0))
          const oy = qy - (cy + dy + 0.15 + 0.7 * hash(hx, hy, 1))
          // Some cells without a crown, so that the gaps do not line up
          if (hash(hx, hy, 4) < EMPTY) continue
          const r = 0.4 + 0.3 * hash(hx, hy, 2)
          const dd = (ox * ox + oy * oy) / (r * r)
          if (dd >= 1) continue
          // The highest dome here is the one seen from above
          const height = r * Math.sqrt(1 - dd)
          if (height <= top) continue
          top = height
          const nz = Math.sqrt(1 - dd)
          const lit = Math.max((ox / r) * SUN[0] + (oy / r) * SUN[1] + nz * SUN[2], 0)
          // Darker toward the rim, where the crowns shade each other: mostly shade, with lit tips
          value = (lit * (0.45 + 0.55 * nz)) ** 2
          id = hash(hx, hy, 3)
        }
      }
      light[j * size + i] = value
      ids[j * size + i] = id
    }
  }
  let mean = 0
  for (const v of light) mean += v
  mean /= light.length
  let variance = 0
  for (const v of light) variance += (v - mean) ** 2
  const sd = Math.sqrt(variance / light.length) || 1
  const pixels = new Uint8Array(size * size * 4)
  for (let k = 0; k < light.length; k++) {
    const red = Math.round(Math.min(Math.max(128 + (light[k]! - mean) / sd * SPREAD, 0), 255))
    pixels[k * 4] = red
    pixels[k * 4 + 1] = Math.round(ids[k]! * 255)
    pixels[k * 4 + 2] = Math.round(smoothstep(TIPS[0], TIPS[1], 2 * red / 255 - 1) * 255)
    pixels[k * 4 + 3] = 128
  }
  return pixels
}
