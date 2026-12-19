/**
 * Where the sea gets to on land: ground that the stages brought below the sea level and that is connected to the mapped
 * sea. Land that the DEM already holds below the sea level (polders, reclaimed land, coastal plains in a DEM that is a
 * little too low) stays dry: the map knows better there what is water
 */
import { WATER_FRESH, WATER_OCEAN, WATER_UNKNOWN } from '~/core/water/rasterize'
import type { RasterSize } from '~/types/grid'

/** The water types in the mask texture, without SEA_REACH */
export const WATER_TYPES = WATER_OCEAN | WATER_FRESH | WATER_UNKNOWN

/** Flag in the mask texture of the preview shaders, beside the water types of the mask */
export const SEA_REACH = 8

/**
 * The type mask with SEA_REACH on the samples the sea gets to, written into out. Spreads from the sea over the land
 * samples below seaLevel (m), side by side; not through fresh water, whose banks may lie below the sea level behind levees, nor
 * over land below seaLevel in source (the preview DEM, before the stages). The samples around them get the flag too, since
 * the shaders cut the coast between the samples; never that low land, which would show as water
 */
export const markSeaReach = ({ width, height }: RasterSize, mask: Uint8Array, heights: Float32Array, source: Float32Array, seaLevel: number, out: Uint8Array) => {
  out.set(mask)
  let stack = new Int32Array(1024)
  let count = 0
  // Low ground beside k is under the sea too (not corner to corner); other samples around k only get the flag
  const spread = (k: number, x: number, y: number) => {
    for (let dy = y > 0 ? -1 : 0; dy <= (y < height - 1 ? 1 : 0); dy++) {
      for (let dx = x > 0 ? -1 : 0; dx <= (x < width - 1 ? 1 : 0); dx++) {
        const n = k + dy * width + dx
        if ((out[n]! & SEA_REACH) !== 0 || (mask[n] === 0 && source[n]! < seaLevel)) continue
        if (mask[n] !== 0 || heights[n]! >= seaLevel) {
          out[n]! |= SEA_REACH
        } else if (dx === 0 || dy === 0) {
          out[n] = SEA_REACH
          if (count === stack.length) {
            const grown = new Int32Array(stack.length * 2)
            grown.set(stack)
            stack = grown
          }
          stack[count++] = n
        }
      }
    }
  }
  const isSea = (k: number) => (mask[k]! & WATER_OCEAN) !== 0
  for (let y = 0, k = 0; y < height; y++) {
    for (let x = 0; x < width; x++, k++) {
      if (!isSea(k)) continue
      out[k]! |= SEA_REACH
      // Open sea: nothing to find around it
      if (x > 0 && y > 0 && x < width - 1 && y < height - 1 && isSea(k - 1) && isSea(k + 1) && isSea(k - width) && isSea(k + width)) continue
      spread(k, x, y)
      while (count > 0) {
        const n = stack[--count]!
        spread(n, n % width, Math.floor(n / width))
      }
    }
  }
}
