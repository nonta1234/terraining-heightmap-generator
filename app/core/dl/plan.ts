/**
 * Chunk plan of a DL (ADR 0009). The whole output grid (nx × ny samples) is split into cols × rows chunks of
 * coreX × coreY samples. Every chunk has the same core, so the last chunk on each axis starts at n − core and overlaps
 * its neighbour; each chunk owns (writes) only its own part [own0, own1) of the axis, so every global sample is
 * written by exactly one chunk.
 *
 * Seam crossfade (erosion only; user decision 2026-12-05): erosion runs per chunk, so the two sides of a seam differ.
 * Each chunk also keeps B samples beyond each inner seam (they lie in its padding), and pass 2 blends the neighbours
 * over [seam − B, seam + B) with smoothstep weights that sum to 1. With B = 0 every sample has one chunk of weight 1.
 */

import type { Chunk, ChunkAxis } from '~/types/dl'

/** Half width (m) of the crossfade band on each side of a seam. Erosion reaches 810 m (STAGE_MAX_RADIUS_M), so a
 * neighbour's value at most 500 m into its padding still has its full erosion input within the 1,780 m padding */
export const SEAM_BLEND_M = 500

interface ChunkPlan {
  cols: number
  rows: number
  coreX: number
  coreY: number
  chunks: Chunk[]
}

/** One axis of n samples in parts of at most maxCore */
const planAxis = (n: number, maxCore: number) => {
  const count = Math.max(Math.ceil(n / Math.max(Math.floor(maxCore), 1)), 1)
  const core = Math.ceil(n / count)
  const axes: ChunkAxis[] = []
  for (let k = 0; k < count; k++) {
    const own0 = k * core
    axes.push({ start: Math.min(own0, n - core), own0, own1: Math.min(own0 + core, n) })
  }
  return { core, axes }
}

export const planChunks = (nx: number, ny: number, maxCore: number): ChunkPlan => {
  const x = planAxis(nx, maxCore)
  const y = planAxis(ny, maxCore)
  const cols = x.axes.length
  const rows = y.axes.length
  const chunks: Chunk[] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) chunks.push({ index: chunks.length, col, row, x: x.axes[col]!, y: y.axes[row]! })
  }
  return { cols, rows, coreX: x.core, coreY: y.core, chunks }
}

/** Half width B (samples) of the crossfade band: B ≤ padding, and the bands of one chunk do not overlap */
export const blendSamples = (plan: ChunkPlan, spacing: number, padding: number) => {
  if (plan.chunks.length < 2) return 0
  // Only the axes that have a seam
  const narrowest = Math.min(...plan.chunks.flatMap(c => [
    ...(plan.cols > 1 ? [c.x.own1 - c.x.own0] : []),
    ...(plan.rows > 1 ? [c.y.own1 - c.y.own0] : []),
  ]))
  return Math.max(Math.min(Math.round(SEAM_BLEND_M / spacing), padding, Math.floor(narrowest / 2)), 0)
}

/**
 * Range [ext0, ext1) of an axis that a chunk stores: its owned part plus B beyond each inner seam, and `outer`
 * samples beyond the whole grid's edge (in the padding; the CS2 playable map keeps a ring for the world map)
 */
export const storedRange = (a: ChunkAxis, b: number, n: number, outer = 0) => ({
  ext0: a.own0 > 0 ? a.own0 - b : -outer,
  ext1: a.own1 < n ? a.own1 + b : n + outer,
})

/** Weight of a chunk at global index x of an axis (0 outside its stored range) */
export const axisWeight = (a: ChunkAxis, b: number, n: number, x: number) => {
  const ramp = (seam: number) => {
    const t = Math.min(Math.max((x - seam + b + 0.5) / (2 * b), 0), 1)
    return t * t * (3 - 2 * t)
  }
  // The edge chunks also own the ring beyond the whole grid (storedRange's outer)
  if (b === 0) return (a.own0 === 0 || x >= a.own0) && (a.own1 === n || x < a.own1) ? 1 : 0
  const rise = a.own0 > 0 ? ramp(a.own0) : 1
  const fall = a.own1 < n ? 1 - ramp(a.own1) : 1
  return rise * fall
}
