/**
 * CS2 outputs: the world map (the whole range, 4096 px) and the playable map (the central quarter, 4096 px, 4 × finer).
 * Both are cell-centered, so world pixel I covers playable pixels 4(I − c0) … + 3 with c0 = (n − n / 4) / 2 (1536 for 4096).
 * The game draws the world map enlarged bilinearly around the playable map. The world map keeps its own values
 * everywhere, and the playable map takes on the enlarged world map over its outermost CS2_EDGE_CELLS cells, land and
 * water alike, so that the two meet without a step and narrow rivers go on (user decision 2027-01-02; ADR 0013)
 */
import type { SampleGrid } from '~/types/grid'

/** Cells (playable px) along each edge that lead over to the world map: two of its cells */
export const CS2_EDGE_CELLS = 8

/** Playable grid: the central quarter of the world grid at 4 × the resolution, same center, rotation and scale */
export const playableGrid = (world: SampleGrid, paddingMeters: number): SampleGrid => {
  if (world.sampling !== 'cell-center') throw new Error('CS2 grids are cell-centered')
  if (world.nx !== world.ny) throw new Error('CS2 grids are square')
  const spacing = world.spacing / 4
  const padding = Math.ceil(paddingMeters / spacing)
  return { ...world, sizeKm: world.sizeKm / 4, heightKm: world.heightKm / 4, spacing, padding, width: world.nx + 2 * padding, height: world.ny + 2 * padding }
}

/** Share of the world map at a distance (cells) from the edge: all of it in the outermost cell, none from CS2_EDGE_CELLS on */
const worldShare = (cells: number) => {
  const t = Math.min(cells / CS2_EDGE_CELLS, 1)
  return 1 - t * t * (3 - 2 * t)
}

/** Leads the edges of the playable map (n × n) over to the world map (n × n). First all world rows, then the playable rows */
export const playableEdge = (n: number) => {
  // The world map under the playable area and one pixel around it
  const side = n / 4 + 2
  const first = (n - n / 4) / 2 - 1
  const world = new Float32Array(side * side)
  /** Playable index -> position in `world`: world pixel and the share of the next one */
  const at = (p: number) => {
    const u = (p + 0.5) / 4 + 0.5
    const i = Math.floor(u)
    return { i, f: u - i }
  }
  return {
    /** World row y, as it goes to the file */
    addWorldRow(y: number, row: Float32Array) {
      const j = y - first
      if (j >= 0 && j < side) world.set(row.subarray(first, first + side), j * side)
    },
    /** Playable row y, in place */
    blendRow(y: number, row: Float32Array) {
      const fromY = Math.min(y, n - 1 - y)
      const { i: j, f: fy } = at(y)
      const o = j * side
      const blend = (x: number) => {
        const w = worldShare(Math.min(fromY, x, n - 1 - x))
        const { i, f } = at(x)
        const top = world[o + i]! * (1 - f) + world[o + i + 1]! * f
        const bottom = world[o + side + i]! * (1 - f) + world[o + side + i + 1]! * f
        row[x] = w * (top * (1 - fy) + bottom * fy) + (1 - w) * row[x]!
      }
      if (fromY < CS2_EDGE_CELLS) {
        for (let x = 0; x < n; x++) blend(x)
        return
      }
      for (let k = 0; k < CS2_EDGE_CELLS; k++) {
        blend(k)
        blend(n - 1 - k)
      }
    },
  }
}
