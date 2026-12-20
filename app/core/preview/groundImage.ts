/**
 * Images of the user on the ground of the realistic colors (ADR 0025): cut to a small square, and what the shaders need
 * of it, the mean color (seen from afar) and for the rock its brightness pattern
 */

/** Width and height (px) of the layers of the ground texture */
export const GROUND_SIZE = 512
/** Behind the transparent parts of an image */
const BACKGROUND = '#808080'
/** Parts wider than about this share of the image count as uneven brightness, not as pattern */
const PATTERN_BLUR = 1 / 16

const squareCanvas = () => {
  const canvas = document.createElement('canvas')
  canvas.width = GROUND_SIZE
  canvas.height = GROUND_SIZE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('No 2D canvas')
  ctx.imageSmoothingQuality = 'high'
  return { canvas, ctx }
}

/** The square in the middle of an image file at the size of the layers, without transparency. Throws when it is not an image */
export const cropGroundImage = async (file: Blob): Promise<Blob> => {
  const image = await createImageBitmap(file)
  const { canvas, ctx } = squareCanvas()
  const side = Math.min(image.width, image.height)
  ctx.fillStyle = BACKGROUND
  ctx.fillRect(0, 0, GROUND_SIZE, GROUND_SIZE)
  ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, GROUND_SIZE, GROUND_SIZE)
  image.close()
  // PNG where the browser cannot write WebP (Safari)
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('The image could not be made.'))), 'image/webp', 0.9)
  })
}

/** Pixels (RGBA) of an image at the size of the layers, bottom row first like the images Three.js uploads */
export const groundPixels = (image: CanvasImageSource) => {
  const { ctx } = squareCanvas()
  ctx.setTransform(1, 0, 0, -1, 0, GROUND_SIZE)
  ctx.drawImage(image, 0, 0, GROUND_SIZE, GROUND_SIZE)
  return ctx.getImageData(0, 0, GROUND_SIZE, GROUND_SIZE).data
}

/** Mean color, 0..1 */
export const meanColor = (pixels: Uint8ClampedArray): [number, number, number] => {
  let r = 0
  let g = 0
  let b = 0
  for (let i = 0; i < pixels.length; i += 4) {
    r += pixels[i]!
    g += pixels[i + 1]!
    b += pixels[i + 2]!
  }
  const n = pixels.length / 4 * 255
  return [r / n, g / n, b / n]
}

/** Standard deviation */
const deviation = (v: Float32Array) => {
  let sum = 0
  for (const x of v) sum += x
  const mean = sum / v.length
  let squares = 0
  for (const x of v) squares += (x - mean) ** 2
  return Math.sqrt(squares / v.length)
}

/** Box blur that goes on across the edges, as the image repeats */
const blurRepeating = (v: Float32Array, radius: number) => {
  const size = GROUND_SIZE
  let from = v
  for (const [step, line] of [[1, size], [size, 1]] as const) {
    const to = new Float32Array(v.length)
    for (let l = 0; l < size; l++) {
      const at = (i: number) => from[l * line + ((i + size) % size) * step]!
      let sum = 0
      for (let i = -radius; i <= radius; i++) sum += at(i)
      for (let i = 0; i < size; i++) {
        to[l * line + i * step] = sum / (2 * radius + 1)
        sum += at(i + radius + 1) - at(i - radius)
      }
    }
    from = to
  }
  return from
}

const brightness = (pixels: Uint8ClampedArray) => {
  const v = new Float32Array(pixels.length / 4)
  for (let i = 0; i < v.length; i++) v[i] = 0.299 * pixels[i * 4]! + 0.587 * pixels[i * 4 + 1]! + 0.114 * pixels[i * 4 + 2]!
  return v
}

/**
 * Brightness pattern of an image around 128, with the contrast of another pattern (its pixels), so that every image shows
 * from afar about as much as the rock pattern of the app. The brightness that changes over wide parts of the image is
 * taken out: it would show as repeating blotches
 */
export const extractPattern = (pixels: Uint8ClampedArray, like: Uint8ClampedArray) => {
  const v = brightness(pixels)
  const radius = Math.round(GROUND_SIZE * PATTERN_BLUR)
  const wide = blurRepeating(blurRepeating(v, radius), radius)
  for (let i = 0; i < v.length; i++) v[i] = v[i]! - wide[i]!
  // An image of one color has no pattern to strengthen
  const own = deviation(v)
  const scale = own < 0.5 ? 0 : deviation(brightness(like)) / own
  return Uint8ClampedArray.from(v, x => 128 + x * scale)
}
