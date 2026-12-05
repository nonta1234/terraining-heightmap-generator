/**
 * Chunk plan of a DL (ADR 0009). The whole output grid (n samples per side) is split into cols × cols square chunks
 * of `core` samples. Every chunk has the same core, so the last chunk on each axis starts at n − core and overlaps
 * its neighbour; each chunk owns (writes) only its own part [own0, own1) of the axis, so every global sample is
 * written by exactly one chunk.
 *
 * Seam crossfade (erosion only; user decision 2026-12-05): erosion runs per chunk, so the two sides of a seam differ.
 * Each chunk also keeps B samples beyond each inner seam (they lie in its padding), and pass 2 blends the neighbours
 * over [seam − B, seam + B) with smoothstep weights that sum to 1. With B = 0 every sample has one chunk of weight 1.
 */

/** Half width (m) of the crossfade band on each side of a seam. Erosion reaches 810 m (STAGE_MAX_RADIUS_M), so a
 * neighbour's value at most 500 m into its padding still has its full erosion input within the 1,780 m padding */
export const SEAM_BLEND_M = 500
export interface ChunkAxis {
  /** First core sample of the chunk (global index) */
  start: number
  /** Owned range [own0, own1) (global indices) */
  own0: number
  own1: number
}

export interface Chunk {
  index: number
  col: number
  row: number
  x: ChunkAxis
  y: ChunkAxis
}

export interface ChunkPlan {
  n: number
  cols: number
  core: number
  chunks: Chunk[]
}

export const planChunks = (n: number, maxCore: number): ChunkPlan => {
  const cols = Math.max(Math.ceil(n / Math.max(Math.floor(maxCore), 1)), 1)
  const core = Math.ceil(n / cols)
  const axes: ChunkAxis[] = []
  for (let k = 0; k < cols; k++) {
    const own0 = k * core
    axes.push({ start: Math.min(own0, n - core), own0, own1: Math.min(own0 + core, n) })
  }
  const chunks: Chunk[] = []
  for (let row = 0; row < cols; row++) {
    for (let col = 0; col < cols; col++) chunks.push({ index: chunks.length, col, row, x: axes[col]!, y: axes[row]! })
  }
  return { n, cols, core, chunks }
}

/** Half width B (samples) of the crossfade band: B ≤ padding, and the bands of one chunk do not overlap */
export const blendSamples = (plan: ChunkPlan, spacing: number, padding: number) => {
  if (plan.cols < 2) return 0
  const narrowest = Math.min(...plan.chunks.map(c => c.x.own1 - c.x.own0))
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
