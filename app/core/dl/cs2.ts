/**
 * CS2 outputs (user decision 2026-12-06): the world map (the whole range, 4096 px) and the playable map (the central
 * quarter, 4096 px, 4 × finer). Both are cell-centered, so world pixel I covers playable pixels 4(I − c0) … + 3 with
 * c0 = (n − n / 4) / 2 (1536 for 4096).
 * The playable map keeps a ring beyond its edge (computed in its padding). The world map takes the 4 × 4 mean of the
 * playable map inside the playable area and crossfades to its own values over CS2_RING_M outside it, so the edge the
 * game shows has no step.
 */
import type { ProxyGrid } from '~/core/proxy/grid'

/** Width of the crossfade outside the playable area (m) */
export const CS2_RING_M = 500

/** Playable grid: the central quarter of the world grid at 4 × the resolution, same center, rotation and scale */
export const playableGrid = (world: ProxyGrid, paddingMeters: number): ProxyGrid => {
  if (world.sampling !== 'cell-center') throw new Error('CS2 grids are cell-centered')
  const spacing = world.spacing / 4
  const padding = Math.ceil(paddingMeters / spacing)
  return { ...world, sizeKm: world.sizeKm / 4, spacing, padding, side: world.n + 2 * padding }
}

/** Ring width in world pixels: CS2_RING_M, within the playable map's padding (4 playable pixels per world pixel) */
export const ringWorldPixels = (world: ProxyGrid, playable: ProxyGrid) =>
  Math.max(Math.min(Math.round(CS2_RING_M / world.spacing), Math.floor(playable.padding / 4)), 0)

/**
 * Put the playable map into the world map (in place). `playable` has side n + 2 × 4R (ring of R world pixels on each
 * side); inside the playable area the weight is 1, at Chebyshev distance o (world px) outside it 1 − smoothstep
 */
export const composeWorldMap = (world: Float32Array, n: number, playable: Float32Array, ringR: number) => {
  const nb = n / 4
  const c0 = (n - nb) / 2
  const outer = 4 * ringR
  const ps = n + 2 * outer
  for (let J = c0 - ringR; J < c0 + nb + ringR; J++) {
    const oy = Math.max(c0 - J, J - (c0 + nb - 1), 0)
    for (let I = c0 - ringR; I < c0 + nb + ringR; I++) {
      const ox = Math.max(c0 - I, I - (c0 + nb - 1), 0)
      const o = Math.max(ox, oy)
      let w = 1
      if (o > 0) {
        const t = (o - 0.5) / ringR
        w = 1 - t * t * (3 - 2 * t)
      }
      let sum = 0
      const py = 4 * (J - c0) + outer
      const px = 4 * (I - c0) + outer
      for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) sum += playable[(py + b) * ps + px + a]!
      const k = J * n + I
      world[k] = w * (sum / 16) + (1 - w) * world[k]!
    }
  }
}
