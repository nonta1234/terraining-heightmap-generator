/**
 * Height of the sea of an area, read from the terrain: the DEMs hold a flat surface where the sea is mapped. It is 0 m
 * on every coast of the world ocean, but the tiles also map the Caspian Sea as ocean, whose surface lies about 28 m
 * lower: with the sea at 0 m its coastal plains would be under water and its bottom would rise above its shores
 */
import { WATER_OCEAN } from './rasterize'

/** Surfaces closer to 0 m than this are the world ocean (tides, datums and errors of the DEM) */
const MIN_DROP_M = 5
/** Share of the sea samples that must lie on the surface; fewer: the DEM holds the seabed or land there, not a surface */
const MIN_SHARE = 0.5

/** Sea level (m, ≤ 0) of a grid from its water type mask and its DEM before any stage; 0 without a lower sea */
export const findSeaLevel = (mask: Uint8Array, heights: Float32Array): number => {
  const counts = new Map<number, number>()
  let total = 0
  for (let i = 0; i < mask.length; i++) {
    if ((mask[i]! & WATER_OCEAN) === 0) continue
    const v = Math.round(heights[i]!)
    counts.set(v, (counts.get(v) ?? 0) + 1)
    total++
  }
  let mode = 0
  let most = 0
  for (const [v, n] of counts) {
    if (n > most) {
      most = n
      mode = v
    }
  }
  if (total === 0 || mode > -MIN_DROP_M) return 0
  // The mean of the samples on the surface, which may lie between two whole meters
  let sum = 0
  let on = 0
  for (let i = 0; i < mask.length; i++) {
    if ((mask[i]! & WATER_OCEAN) === 0 || Math.abs(heights[i]! - mode) > 1) continue
    sum += heights[i]!
    on++
  }
  return on >= MIN_SHARE * total ? Math.round(sum / on * 10) / 10 : 0
}
