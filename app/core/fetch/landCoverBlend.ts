/**
 * The classes of the land cover (landCover.ts) on the sample grid, blurred into the shares the preview draws with. The heavy
 * part, for a worker of its own (previewParts.ts); one class at a time, so that only one field of floats is held
 */
import { gridToWorld } from '~/core/grid/sampleGrid'
import { treeLineAt } from '~/core/preview/treeLine'
import type { LandCoverMosaic, LandCoverResult } from '~/types/fetch'
import type { SampleGrid } from '~/types/grid'

/** Radius (m) of the blur over the class edges (two box passes), so that desert and grass fade into each other */
const BLUR_M = 150
/** The same for the tree cover: the edges of a forest are sharper, and small woods keep most of their density. Wide enough to hide the map pixels (60 m and more) */
const TREE_BLUR_M = 90
/**
 * Radius (m) over which the share of desert and scrub tells how dry the land is: WorldCover's grassland is green
 * meadow in a wet climate and dry steppe in an arid one, and only the surroundings tell them apart
 */
const ARID_M = 3000
/**
 * Bare ground counts toward the dryness only this far (m) below the tree line: above it, bare rock is the mountains,
 * not a dry climate, and the valleys under them stay green
 */
const ARID_BELOW_TREE_LINE_M = 300

/** Classes kept: everything else (grass, fields, towns, water) stays as the colors of before */
export const NONE = 0
export const BARE = 1
export const SCRUB = 2
export const SNOW = 3
export const WETLAND = 4
export const MANGROVE = 5
export const TREES = 6
/** No map there (a failed tile, outside the coverage): the trees are placed as without land cover */
export const UNKNOWN = 7

/** Two box passes of radius r over the grid, in place. The columns are done side by side: the memory is read in its order */
const blur = (data: Float32Array, width: number, height: number, r: number) => {
  const across = new Float32Array(width)
  const sums = new Float64Array(width)
  /** The rows above as they were before this pass, as far as they are still taken away again */
  const old = new Float32Array((r + 1) * width)
  const count = 2 * r + 1
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < height; y++) {
      const at = y * width
      let sum = 0
      for (let k = -r; k <= r; k++) sum += data[at + Math.min(Math.max(k, 0), width - 1)]!
      for (let k = 0; k < width; k++) {
        across[k] = sum / count
        sum += data[at + Math.min(k + r + 1, width - 1)]! - data[at + Math.max(k - r, 0)]!
      }
      data.set(across, at)
    }
    sums.fill(0)
    for (let k = -r; k <= r; k++) {
      const at = Math.min(Math.max(k, 0), height - 1) * width
      for (let x = 0; x < width; x++) sums[x]! += data[at + x]!
    }
    for (let y = 0; y < height; y++) {
      const at = y * width
      old.set(data.subarray(at, at + width), (y % (r + 1)) * width)
      const last = (Math.max(y - r, 0) % (r + 1)) * width
      // The last row again below the grid: this pass has changed it only when it is this row
      const next = Math.min(y + r + 1, height - 1)
      const from = next === y ? old : data
      const nextAt = next === y ? (y % (r + 1)) * width : next * width
      for (let x = 0; x < width; x++) {
        const sum = sums[x]!
        sums[x] = sum + (from[nextAt + x]! - old[last + x]!)
        data[at + x] = sum / count
      }
    }
  }
}

/** `heights`: the preview DEM of the same grid; without it all bare ground counts toward the dryness */
export const blendLandCover = (mosaic: LandCoverMosaic, grid: SampleGrid, heights?: Float32Array): Pick<LandCoverResult, 'data' | 'wet' | 'aridity'> => {
  const { map } = gridToWorld(grid, mosaic.zoom)
  const { width, height } = grid
  const size = width * height
  const classes = new Uint8Array(size).fill(UNKNOWN)
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const w = map(i, j)
      const x = Math.floor(w.x) - mosaic.originX
      const y = Math.floor(w.y) - mosaic.originY
      if (x < 0 || y < 0 || x >= mosaic.width || y >= mosaic.height) continue
      classes[j * width + i] = mosaic.data[y * mosaic.width + x]!
    }
  }
  const field = new Float32Array(size)
  const put = (out: Uint8Array, channel: number, meters: number) => {
    blur(field, width, height, Math.max(1, Math.round(meters / grid.spacing / 2)))
    for (let i = 0; i < size; i++) out[i * 4 + channel] = Math.round(field[i]! * 255)
  }
  const data = new Uint8Array(size * 4)
  const wet = new Uint8Array(size * 4)
  /** Nothing to do for a class that is not there */
  const putClass = (out: Uint8Array, channel: number, c: number, meters: number) => {
    let any = false
    for (let i = 0; i < size; i++) {
      const is = classes[i] === c
      field[i] = is ? 1 : 0
      any ||= is
    }
    if (any) put(out, channel, meters)
  }
  putClass(data, 0, BARE, BLUR_M)
  putClass(data, 1, SCRUB, BLUR_M)
  putClass(data, 3, SNOW, BLUR_M)
  putClass(wet, 0, WETLAND, BLUR_M)
  putClass(wet, 1, MANGROVE, BLUR_M)
  putClass(wet, 2, TREES, TREE_BLUR_M)
  for (let i = 0; i < size; i++) field[i] = classes[i] === UNKNOWN ? 0 : 1
  put(wet, 3, TREE_BLUR_M)

  const lowest = treeLineAt(grid.lat) - ARID_BELOW_TREE_LINE_M
  const dem = heights?.length === size ? heights : undefined
  for (let i = 0; i < size; i++) field[i] = classes[i] === SCRUB || (classes[i] === BARE && !(dem && dem[i]! > lowest)) ? 1 : 0
  // How dry the whole area is: the share of desert and scrub over its inner samples
  let aridSum = 0
  for (let j = grid.padding; j < grid.padding + grid.ny; j++) {
    for (let i = grid.padding; i < grid.padding + grid.nx; i++) aridSum += field[j * width + i]!
  }
  put(data, 2, ARID_M)
  return { data, wet, aridity: aridSum / (grid.nx * grid.ny) }
}
