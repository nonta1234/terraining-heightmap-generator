/** Differences between the preview's GPU stages and their CPU references (the parity check of TerrainView) */

/** Difference between the preview (GPU) and the CPU reference of a stage (m) */
export interface ParityDiff {
  max: number
  mean: number
  /** Sample with the largest difference */
  at: { x: number, y: number }
}

export const diffOf = (gpu: Float32Array, cpu: Float32Array, side: number): ParityDiff => {
  let max = 0
  let sum = 0
  let at = 0
  for (let i = 0; i < gpu.length; i++) {
    const d = Math.abs(gpu[i]! - cpu[i]!)
    sum += d
    if (d > max) {
      max = d
      at = i
    }
  }
  return { max, mean: sum / gpu.length, at: { x: at % side, y: Math.floor(at / side) } }
}
