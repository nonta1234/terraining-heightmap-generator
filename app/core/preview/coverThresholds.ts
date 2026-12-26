/**
 * Alpha thresholds of the tree pictures that keep their cover in every mipmap. The mipmaps mix the leaves with the
 * gaps, so that the alpha of a tree far away falls below the edge at 0.5 and it would thin out; drawn as the alpha
 * itself instead (alpha to coverage), the fixed dither of the coverage repeats on every card over another and shows as a
 * moire. So the edge stays sharp at every distance, at the alpha above which the same share of the texels lies as above
 * 0.5 in the full picture, for each of the 2 x 2 kinds and each mipmap level (as the GPU makes them: means of 2 x 2).
 */

/** Mipmap levels with a threshold of their own, from the full picture on; coarser ones take the last */
export const COVER_LEVELS = 12

/** Thresholds of the 2 x 2 kinds of a square picture of size x size texels (alpha 0..255 every 4th byte from `offset`) */
const thresholdsOf = (rgba: Uint8Array | Uint8ClampedArray, size: number, offset = 3) => {
  const out = new Float32Array(4 * COVER_LEVELS).fill(0.5)
  const half = size >> 1
  for (let k = 0; k < 4; k++) {
    const x0 = (k % 2) * half
    const y0 = Math.floor(k / 2) * half
    let level = new Float32Array(half * half)
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) level[y * half + x] = rgba[((y0 + y) * size + x0 + x) * 4 + offset]! / 255
    }
    let n = half
    let share = 0
    for (const a of level) if (a >= 0.5) share++
    share /= level.length
    for (let l = 1; l < COVER_LEVELS; l++) {
      const m = n >> 1
      if (m < 1 || share <= 0) {
        out[k * COVER_LEVELS + l] = out[k * COVER_LEVELS + l - 1]!
        continue
      }
      const next = new Float32Array(m * m)
      for (let y = 0; y < m; y++) {
        for (let x = 0; x < m; x++) {
          const i = 2 * y * n + 2 * x
          next[y * m + x] = 0.25 * (level[i]! + level[i + 1]! + level[i + n]! + level[i + n + 1]!)
        }
      }
      level = next
      n = m
      // The alpha above which the share lies: the one at that rank down from the top
      const sorted = Float32Array.from(level).sort()
      const rank = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * (1 - share))))
      out[k * COVER_LEVELS + l] = Math.min(Math.max(sorted[rank]!, 0.02), 0.5)
    }
  }
  return out
}

/** Thresholds of a loaded picture (an image or a bitmap) */
export const coverThresholdsOfImage = (image: CanvasImageSource & { width: number, height: number }) => {
  const size = image.width
  const canvas = new OffscreenCanvas(size, image.height)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0)
  return thresholdsOf(context.getImageData(0, 0, size, size).data, size)
}
