/**
 * Where the surface of the thin water (core/water/thin.ts) ends in the preview: its channel is carved wider than the
 * polygons, at least about 1.5 samples, so the polygons alone would leave a gap to its sides. Kept apart from the
 * distances that carve, which the download shares: display only
 */
import { THIN_CORE_PX } from '~/core/water/thin'
import { smoothstep } from '~/utils/math'
import type { RasterSize } from '~/types/grid'

/**
 * How much farther (samples) up the sides the surface goes than on a water line, by the width of the water (samples):
 * where it is narrow, a smooth edge near the top of the sides; toward the widths that the mask resolves, all the way to
 * where the ground cuts it, as on the banks of other water, whose edge follows the samples
 */
const RISE_PX = { narrow: 0.5, wide: 1.25 }
const RISE_WIDTH_PX = { from: 0.75, to: 1.5 }
/** Rings of samples around the known ones that get a distance too, as the shader interpolates between the samples */
const RINGS = 2
const NONE = 1e6

/** Distance (m) of each sample beyond the flat bottom of the thin water channel, less the rise; NONE away from it */
export const thinWaterEdge = ({ width, height }: RasterSize, thinDist: Float32Array, thinHalf: Float32Array, spacing: number): Float32Array => {
  const out = new Float32Array(thinDist.length).fill(NONE)
  let ring: number[] = []
  for (let i = 0; i < out.length; i++) {
    if (thinDist[i]! >= NONE) continue
    const half = thinHalf[i]!
    const rise = RISE_PX.narrow + (RISE_PX.wide - RISE_PX.narrow) * smoothstep(RISE_WIDTH_PX.from, RISE_WIDTH_PX.to, 2 * half / spacing)
    out[i] = thinDist[i]! - Math.max(THIN_CORE_PX * spacing, half) - rise * spacing
    ring.push(i)
  }
  for (let r = 0; r < RINGS; r++) {
    const next = new Map<number, number>()
    for (const i of ring) {
      const x = i % width
      const y = (i - x) / width
      for (let j = Math.max(y - 1, 0); j <= Math.min(y + 1, height - 1); j++) {
        for (let k = Math.max(x - 1, 0); k <= Math.min(x + 1, width - 1); k++) {
          const n = j * width + k
          if (out[n]! < NONE) continue
          next.set(n, Math.min(next.get(n) ?? NONE, out[i]! + spacing * (k !== x && j !== y ? Math.SQRT2 : 1)))
        }
      }
    }
    for (const [n, v] of next) out[n] = v
    ring = [...next.keys()]
  }
  return out
}
