import type { SampleGrid } from '~/types/grid'

/** Min / max of the inner samples (padding excluded) */
export const innerRange = (grid: SampleGrid, data: Float32Array) => {
  let min = Infinity
  let max = -Infinity
  for (let y = grid.padding; y < grid.padding + grid.ny; y++) {
    const row = y * grid.width
    for (let x = grid.padding; x < grid.padding + grid.nx; x++) {
      const v = data[row + x]!
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  return { min, max }
}
