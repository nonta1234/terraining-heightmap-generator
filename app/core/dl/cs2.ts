/**
 * CS2 outputs (user decision 2026-12-06): the world map (the whole range, 4096 px) and the playable map (the central
 * quarter, 4096 px, 4 × finer). Both are cell-centered, so world pixel I covers playable pixels 4(I − c0) … + 3 with
 * c0 = (n − n / 4) / 2 (1536 for 4096).
 * The playable map keeps a ring beyond its edge (computed in its padding). The world map takes the 4 × 4 mean of the
 * playable map inside the playable area and crossfades to its own values over CS2_RING_M outside it, so the edge the
 * game shows has no step.
 */
import type { SampleGrid } from '~/types/grid'

/** Width of the crossfade outside the playable area (m) */
export const CS2_RING_M = 500

/** Playable grid: the central quarter of the world grid at 4 × the resolution, same center, rotation and scale */
export const playableGrid = (world: SampleGrid, paddingMeters: number): SampleGrid => {
  if (world.sampling !== 'cell-center') throw new Error('CS2 grids are cell-centered')
  if (world.nx !== world.ny) throw new Error('CS2 grids are square')
  const spacing = world.spacing / 4
  const padding = Math.ceil(paddingMeters / spacing)
  return { ...world, sizeKm: world.sizeKm / 4, heightKm: world.heightKm / 4, spacing, padding, width: world.nx + 2 * padding, height: world.ny + 2 * padding }
}

/** Ring width in world pixels: CS2_RING_M, within the playable map's padding (4 playable pixels per world pixel) */
export const ringWorldPixels = (world: SampleGrid, playable: SampleGrid) =>
  Math.max(Math.min(Math.round(CS2_RING_M / world.spacing), Math.floor(playable.padding / 4)), 0)

/**
 * 4 × 4 means of the playable map with its ring, in world pixels: side n / 4 + 2R, entry (jj, ii) is world pixel
 * (c0 − R + ii, c0 − R + jj). Rows of the playable image (side n + 2 × 4R, ring included) are added in any order
 */
export const playableMeans = (n: number, ringR: number) => {
  const side = n / 4 + 2 * ringR
  const ps = n + 8 * ringR
  const data = new Float64Array(side * side)
  return {
    side,
    data,
    /** Row y (0 … ps − 1) of the playable image, ring included */
    addRow(y: number, row: Float32Array) {
      const o = (y >> 2) * side
      for (let x = 0; x < ps; x++) data[o + (x >> 2)]! += row[x]! / 16
    },
  }
}

/**
 * Put the playable map into world row J (n samples, in place). Inside the playable area the weight is 1; at Chebyshev
 * distance o (world px) outside it 1 − smoothstep((o − 0.5) / R); rows outside the ring are left as they are
 */
export const composeWorldRow = (row: Float32Array, J: number, n: number, means: { side: number, data: Float64Array }, ringR: number) => {
  const nb = n / 4
  const c0 = (n - nb) / 2
  if (J < c0 - ringR || J >= c0 + nb + ringR) return
  const oy = Math.max(c0 - J, J - (c0 + nb - 1), 0)
  const mo = (J - c0 + ringR) * means.side
  for (let I = c0 - ringR; I < c0 + nb + ringR; I++) {
    const ox = Math.max(c0 - I, I - (c0 + nb - 1), 0)
    const o = Math.max(ox, oy)
    let w = 1
    if (o > 0) {
      const t = (o - 0.5) / ringR
      w = 1 - t * t * (3 - 2 * t)
    }
    row[I] = w * means.data[mo + I - c0 + ringR]! + (1 - w) * row[I]!
  }
}
