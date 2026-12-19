/**
 * Shares of the area (status bar): water, and the land by its slope. From the final heights of the preview, so they
 * follow the pipeline stages. The slope is taken over a fixed distance, not between neighboring samples, so that the
 * shares hardly depend on the preview resolution
 */
import { markSeaReach, SEA_REACH } from './seaReach'
import { findSeaLevel } from '~/core/water/seaLevel'
import { THIN_CORE_PX, THIN_FALLOFF_PX } from '~/core/water/thin'
import { WATER_FRESH, WATER_OCEAN, WATER_UNKNOWN } from '~/core/water/rasterize'
import type { SampleGrid } from '~/types/grid'
import type { LandShares } from '~/types/preview'

/** Land below the first slope is flat, below the second hilly, the rest steep (m per m) */
export const FLAT_SLOPE = 0.05
export const STEEP_SLOPE = 0.15
/** The slope is measured this far (m) to each side of a sample; at least one sample */
const REACH_M = 50
/** At most about this many samples are counted, evenly spaced: plenty for whole percents */
const MAX_COUNTED = 1_000_000

const WATER = WATER_OCEAN | WATER_FRESH

/** The water lines while they are on: distance (m) of each sample to the nearest one, and their width (m) */
export interface ShownLines {
  dist: Float32Array
  width: number
}

/**
 * The ground as the shares count it: what is water and how steep the land is. heights: the final heights; types: the
 * water types with SEA_REACH (markSeaReach) on the same grid, undefined without water
 */
export const groundSampler = ({ width, height, spacing }: SampleGrid, heights: Float32Array, types: Uint8Array | undefined, seaLevel: number, lines?: ShownLines) => {
  const isWater = (i: number) => {
    if (!types) return false
    const t = types[i]!
    return (t & WATER) !== 0 || (t === SEA_REACH && heights[i]! < seaLevel)
  }
  // The channel dug for a line, with its sides
  const dug = lines ? Math.max(THIN_CORE_PX * spacing, lines.width / 2) + THIN_FALLOFF_PX * spacing : 0
  const isDug = (i: number) => !!lines && lines.dist[i]! < dug
  const noGround = (i: number) => isWater(i) || isDug(i)
  const reach = Math.max(REACH_M / spacing, 1)
  const near = Math.floor(reach)
  const f = reach - near
  /**
   * Height `reach` samples from i along an axis (stride: index step, room: samples left that way). NaN at the edge of
   * the grid and where water or the channel of a line lies there: its carved bottom is not a slope of the land
   */
  const heightFrom = (i: number, stride: number, room: number) => {
    const far = f > 0 ? near + 1 : near
    if (far > room) return Number.NaN
    const a = i + near * stride
    const b = i + far * stride
    return noGround(a) || noGround(b) ? Number.NaN : heights[a]! * (1 - f) + heights[b]! * f
  }
  const distance = reach * spacing
  /** Slope along an axis through a sample of height h (NaN in a channel); from one side only where the other has no height */
  const slope = (h: number, before: number, after: number) => {
    const hasBefore = !Number.isNaN(before)
    const hasAfter = !Number.isNaN(after)
    if (hasBefore && hasAfter) return (after - before) / (2 * distance)
    if (Number.isNaN(h)) return 0
    if (hasBefore) return (h - before) / distance
    return hasAfter ? (after - h) / distance : 0
  }

  return {
    isWater: (i: number) => isWater(i) || (!!lines && lines.dist[i]! <= lines.width / 2),
    /** Slope (m per m) of the land at sample (x, y) */
    slopeAt: (x: number, y: number) => {
      const i = y * width + x
      const h = isDug(i) ? Number.NaN : heights[i]!
      return Math.hypot(
        slope(h, heightFrom(i, -1, x), heightFrom(i, 1, width - 1 - x)),
        slope(h, heightFrom(i, -width, y), heightFrom(i, width, height - 1 - y)),
      )
    },
  }
}

/**
 * heights: the final heights; types: the water types with SEA_REACH (markSeaReach) on the same grid; part: share of the
 * side that counts, centered (the playable area). The lines count as water in their set width, also where the preview has
 * to draw them wider. undefined when nothing can be counted
 */
export const landShares = (grid: SampleGrid, heights: Float32Array, types: Uint8Array, seaLevel: number, part = 1, lines?: ShownLines): LandShares | undefined => {
  const { width, nx, ny, padding } = grid
  const { isWater, slopeAt } = groundSampler(grid, heights, types, seaLevel, lines)
  const x0 = padding + Math.round(nx * (1 - part) / 2)
  const y0 = padding + Math.round(ny * (1 - part) / 2)
  const x1 = 2 * padding + nx - x0
  const y1 = 2 * padding + ny - y0
  const step = Math.max(1, Math.ceil(Math.sqrt((x1 - x0) * (y1 - y0) / MAX_COUNTED)))
  let water = 0
  let flat = 0
  let hilly = 0
  let steep = 0
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const i = y * width + x
      if (isWater(i)) {
        water++
        continue
      }
      // No water data there (a failed tile)
      if ((types[i]! & WATER_UNKNOWN) !== 0 || Number.isNaN(heights[i]!)) continue
      const s = slopeAt(x, y)
      if (s < FLAT_SLOPE) flat++
      else if (s < STEEP_SLOPE) hilly++
      else steep++
    }
  }
  const total = water + flat + hilly + steep
  return total > 0 ? { water: water / total, flat: flat / total, hilly: hilly / total, steep: steep / total } : undefined
}

/** The shares of the fetched terrain, before the pipeline stages; mask: the water types on its grid */
export const fetchedLandShares = (grid: SampleGrid, heights: Float32Array, mask: Uint8Array, part?: number) => {
  const types = new Uint8Array(mask.length)
  const seaLevel = findSeaLevel(mask, heights)
  markSeaReach(grid, mask, heights, seaLevel, types)
  return landShares(grid, heights, types, seaLevel, part)
}

/** Shares as whole percents that add up to 100 (the largest remainders are rounded up); `<1` for anything above 0 and below 1 % */
export const wholePercents = (shares: readonly number[]) => {
  const out = shares.map(s => Math.floor(s * 100))
  const order = shares.map((s, i) => ({ i, rest: s * 100 - out[i]! })).sort((a, b) => b.rest - a.rest)
  const missing = 100 - out.reduce((a, b) => a + b, 0)
  for (const { i } of order.slice(0, missing)) out[i]!++
  return out.map((v, i) => shares[i]! > 0 && shares[i]! < 0.01 ? '<1' : `${v}`)
}
