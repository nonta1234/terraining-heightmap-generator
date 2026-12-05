/**
 * Memory budget of a DL (ADR 0009): how many chunks are processed at the same time.
 * The estimate per chunk counts the arrays that live together at the peak, per sample of the padded chunk grid:
 * - DEM mosaic (about 1–2 source px per sample after the tile margin; f32)                    ≈ 8 B
 * - water fields kept for the stages (mask u8 + 7 × f32), bathymetry, correction              ≈ 37 B
 * - stage arrays in JS (DEM, stage output) and their copies in Wasm memory (input + output)   ≈ 32 B
 * - erosion state in Wasm (heights, reference, mask, sediment and the thermal work arrays)    ≈ 24 B
 * - water mesh, crop and slack                                                                ≈ 19 B
 * Wasm memory never shrinks, so a chunk worker keeps its peak while the DL runs: the estimate is per worker.
 */
export const BYTES_PER_SAMPLE = 120

/** Share of the device memory a DL may use */
const BUDGET_SHARE = 0.25
/** Device memory assumed when the browser does not tell (GB) */
const DEFAULT_DEVICE_GB = 4
/** Upper limit of chunk workers (fetching shares one scheduler, so more workers mostly add memory) */
export const MAX_PARALLEL = 4

export const chunkBytes = (side: number) => side * side * BYTES_PER_SAMPLE

export const memoryBudget = () => {
  const gb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? DEFAULT_DEVICE_GB
  return gb * 1024 ** 3 * BUDGET_SHARE
}

/** Chunks in flight: within the budget, the cores (2 kept for the page and the fetch coordinator) and the chunk count */
export const parallelChunks = (side: number, chunks: number, requested = 0) => {
  const cores = Math.max((navigator.hardwareConcurrency || 4) - 2, 1)
  const byMemory = Math.max(Math.floor(memoryBudget() / chunkBytes(side)), 1)
  const auto = Math.min(byMemory, cores, MAX_PARALLEL)
  return Math.max(Math.min(requested > 0 ? requested : auto, chunks), 1)
}
