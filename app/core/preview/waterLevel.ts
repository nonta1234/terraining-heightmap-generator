/**
 * How far the fresh water surface lies below the preview DEM. The surface follows the DEM so that it runs down with the
 * rivers (surfaceAt in shaders.ts), but the mapped polygons do not end exactly at the foot of the banks: where they reach
 * onto a slope the DEM climbs it, and the surface with it. Here each fresh water sample looks into the water, away from
 * the shore across the water, and takes the lowest DEM on the way as its level: the lake or the river bed beside the bank
 * that the polygon covers. Never along the river, which would take its level from farther down. The land samples around
 * the water take the level of the water beside them, as the polygon triangles reach between the samples
 */
import { WATER_FRESH } from '~/core/water/rasterize'
import type { RasterSize } from '~/types/grid'

/**
 * A step goes on to the neighbor deepest in the water only while it gets this much (share of the step length) farther
 * from the shore: across the water to its middle, not along a river's middle
 */
const MIN_DESCENT = 0.5
/** How high (m) the surface still follows the DEM above the level: the slope of a river's banks, but not a lakeside cliff */
const CLIMB_M = 8
/** Rings of land samples around the water that take its level */
const LAND_RINGS = 2

/** The drop (m, ≥ 0) of the surface below the DEM per sample; undefined without fresh water */
export const waterLevelDrop = (size: RasterSize, mask: Uint8Array, sdf: Float32Array, heights: Float32Array, spacing: number): Float32Array | undefined => {
  const { width, height } = size
  const fresh = (i: number) => (mask[i]! & 3) === WATER_FRESH
  if (!mask.some(m => (m & 3) === WATER_FRESH)) return undefined
  const level = new Float32Array(width * height).fill(Number.NaN)
  const diagonal = spacing * Math.SQRT2
  /** The next sample into the water, or -1 */
  const next = (i: number) => {
    const x = i % width
    const y = (i - x) / width
    let best = -1
    let bestDescent = MIN_DESCENT
    for (let j = Math.max(y - 1, 0); j <= Math.min(y + 1, height - 1); j++) {
      for (let k = Math.max(x - 1, 0); k <= Math.min(x + 1, width - 1); k++) {
        const n = j * width + k
        if (n === i || !fresh(n)) continue
        // sdf is negative in the water
        const descent = (sdf[i]! - sdf[n]!) / (k !== x && j !== y ? diagonal : spacing)
        if (descent > bestDescent) {
          bestDescent = descent
          best = n
        }
      }
    }
    return best
  }
  const path: number[] = []
  for (let i = 0; i < level.length; i++) {
    if (!fresh(i) || !Number.isNaN(level[i]!)) continue
    // Follow the steps to a sample whose level is known or to the middle of the water, then take the lowest DEM back along them
    let n = i
    while (n >= 0 && Number.isNaN(level[n]!)) {
      path.push(n)
      level[n] = Infinity // on the path
      n = next(n)
    }
    let low = n >= 0 ? level[n]! : Infinity
    while (path.length) {
      const p = path.pop()!
      low = Math.min(low, heights[p]!)
      level[p] = low
    }
  }
  // The land around: the lowest level of the samples beside it, ring by ring
  let ring: number[] = []
  for (let i = 0; i < level.length; i++) if (!Number.isNaN(level[i]!)) ring.push(i)
  for (let r = 0; r < LAND_RINGS; r++) {
    const next = new Map<number, number>()
    for (const i of ring) {
      const x = i % width
      const y = (i - x) / width
      for (let j = Math.max(y - 1, 0); j <= Math.min(y + 1, height - 1); j++) {
        for (let k = Math.max(x - 1, 0); k <= Math.min(x + 1, width - 1); k++) {
          const n = j * width + k
          if (!Number.isNaN(level[n]!) || fresh(n)) continue
          next.set(n, Math.min(next.get(n) ?? Infinity, level[i]!))
        }
      }
    }
    for (const [n, v] of next) level[n] = v
    ring = [...next.keys()]
  }
  const drop = level
  for (let i = 0; i < drop.length; i++) drop[i] = Number.isNaN(level[i]!) ? 0 : Math.max(heights[i]! - level[i]! - CLIMB_M, 0)
  return drop
}
