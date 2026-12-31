/**
 * Textures of the preview: the single-channel data textures the shaders read with texelFetch, the water profile
 * table and the color ramp
 */
import { ClampToEdgeWrapping, DataArrayTexture, DataTexture, FloatType, ImageLoader, LinearFilter, LinearMipmapLinearFilter, NearestFilter, NoColorSpace, RedFormat, RepeatWrapping, RGBAFormat, RGFormat, UnsignedByteType, WebGLRenderTarget } from 'three'
import { PROFILE_LUT_SIZE } from '~/core/water/profile'
import type { RasterSize } from '~/types/grid'
import { GROUND_MATERIALS, type ColorStops, type GroundImages } from '~/types/preview'
import { canopyCrownPixels } from './canopyCrowns'
import { extractPattern, GROUND_SIZE, groundPixels, meanColor } from './groundImage'

/** Single-channel texture read with texelFetch (R32F for floats, R8 for the mask) */
export const createDataTexture = (data: Float32Array | Uint8Array, size: RasterSize, type: typeof FloatType | typeof UnsignedByteType) => {
  const texture = new DataTexture(data, size.width, size.height, RedFormat, type)
  texture.internalFormat = type === FloatType ? 'R32F' : 'R8'
  texture.minFilter = NearestFilter
  texture.magFilter = NearestFilter
  texture.generateMipmaps = false
  texture.flipY = false
  texture.unpackAlignment = 1
  texture.needsUpdate = true
  return texture
}

/** Two values per sample (r, g) as RG32F, read with texelFetch */
export const createPairTexture = (r: Float32Array, g: Float32Array, size: RasterSize) => {
  const data = new Float32Array(r.length * 2)
  for (let i = 0; i < r.length; i++) {
    data[i * 2] = r[i]!
    data[i * 2 + 1] = g[i]!
  }
  const texture = createDataTexture(data, size, FloatType)
  texture.format = RGFormat
  texture.internalFormat = 'RG32F'
  return texture
}

/** Four values per sample (row-major, one after the other) as RGBA32F, read with texelFetch */
export const createQuadTexture = (data: Float32Array, size: RasterSize) => {
  const texture = createDataTexture(data, size, FloatType)
  texture.format = RGBAFormat
  texture.internalFormat = 'RGBA32F'
  return texture
}

/** Profile table: PROFILE_LUT_SIZE x 4 R32F, read with texelFetch */
export const createProfileTexture = (data: Float32Array) => {
  const texture = new DataTexture(data, PROFILE_LUT_SIZE, 4, RedFormat, FloatType)
  texture.internalFormat = 'R32F'
  texture.minFilter = NearestFilter
  texture.magFilter = NearestFilter
  texture.generateMipmaps = false
  texture.flipY = false
  texture.needsUpdate = true
  return texture
}

/** 256 x 1 color ramp (RGBA8, linear filtering is fine for 8-bit textures); at least 2 stops (MIN_STOPS) */
export const createRampTexture = (stops: ColorStops) => {
  const width = 256
  const pixels = new Uint8Array(width * 4)
  const parsed = [...stops].sort((a, b) => a[0] - b[0]).map(([p, hex]) => ({ p, rgb: hexToRgb(hex) }))
  for (let i = 0; i < width; i++) {
    const t = i / (width - 1)
    let k = 0
    while (k < parsed.length - 2 && t > parsed[k + 1]!.p) k++
    const a = parsed[k]!
    const b = parsed[Math.min(k + 1, parsed.length - 1)]!
    const f = b.p > a.p ? Math.min(Math.max((t - a.p) / (b.p - a.p), 0), 1) : 0
    for (let c = 0; c < 3; c++) pixels[i * 4 + c] = Math.round(a.rgb[c]! + (b.rgb[c]! - a.rgb[c]!) * f)
    pixels[i * 4 + 3] = 255
  }
  const texture = new DataTexture(pixels, width, 1, RGBAFormat, UnsignedByteType)
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.colorSpace = NoColorSpace
  texture.needsUpdate = true
  return texture
}

/**
 * Four 8-bit values per sample, drawn on the GPU (treeDensityFragmentShader): single samples are read with texelFetch, the
 * noises filtered and from the mipmaps
 */
export const createTreeTarget = ({ width, height }: RasterSize) => new WebGLRenderTarget(width, height, {
  format: RGBAFormat,
  type: UnsignedByteType,
  minFilter: LinearMipmapLinearFilter,
  magFilter: LinearFilter,
  depthBuffer: false,
  generateMipmaps: true,
})

/** One 32-bit float per sample, drawn on the GPU, read with texelFetch; needs EXT_color_buffer_float */
export const createFloatTarget = ({ width, height }: RasterSize) => new WebGLRenderTarget(width, height, {
  format: RedFormat,
  type: FloatType,
  minFilter: NearestFilter,
  magFilter: NearestFilter,
  depthBuffer: false,
  generateMipmaps: false,
})

/** Sun and sky of the realistic colors (lightFragmentShader), two 8-bit values filtered between the points */
export const createLightTarget = ({ width, height }: RasterSize) => new WebGLRenderTarget(width, height, {
  format: RGFormat,
  type: UnsignedByteType,
  internalFormat: 'RG8',
  minFilter: LinearFilter,
  magFilter: LinearFilter,
  wrapS: ClampToEdgeWrapping,
  wrapT: ClampToEdgeWrapping,
  depthBuffer: false,
  generateMipmaps: false,
})

/** Light until it is drawn: full sun and sky (no shadow) */
export const createFullLightTexture = () => {
  const texture = new DataTexture(new Uint8Array([255, 255]), 1, 1, RGFormat, UnsignedByteType)
  texture.needsUpdate = true
  return texture
}

/** Land cover (desert, scrub, dryness, snow) of the realistic colors: 8-bit values filtered between the points */
export const createLandCoverTexture = (data: Uint8Array, { width, height }: RasterSize) => {
  const texture = new DataTexture(data, width, height, RGBAFormat, UnsignedByteType)
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.wrapS = ClampToEdgeWrapping
  texture.wrapT = ClampToEdgeWrapping
  texture.generateMipmaps = false
  texture.flipY = false
  texture.unpackAlignment = 1
  texture.needsUpdate = true
  return texture
}

/** No land cover: grass everywhere, as before */
export const createNoLandCoverTexture = () => createLandCoverTexture(new Uint8Array(8), { width: 1, height: 2 })

/**
 * Ground texture until the rock pattern is loaded: one mid-gray texel (no pattern). Layer 0: the rock, its pattern in the
 * alpha (ADR 0025)
 */
export const createEmptyGroundTexture = () => {
  const texture = new DataArrayTexture(new Uint8Array(4).fill(128), 1, 1, 1)
  texture.needsUpdate = true
  return texture
}

/** The crowns of the canopy, baked once (about 50 ms) */
let crowns: Uint8Array | undefined

/**
 * Ground texture, repeating, with mipmaps: a layer for each of GROUND_MATERIALS, only the rock's without images of the
 * user, then the crowns of the canopy. The alpha of the rock is its pattern: that of its image, or the seamless grayscale
 * pattern of the app. means: the mean colors of the images (0..1), undefined for a material without one (or whose image
 * cannot be read); canopyLayer: the layer of the crowns
 */
export const loadGroundTexture = async (patternUrl: string, images: GroundImages) => {
  const pattern = groundPixels(await new ImageLoader().loadAsync(patternUrl))
  const layers = await Promise.all(GROUND_MATERIALS.map(async (m) => {
    const blob = images[m]
    if (!blob) return undefined
    try {
      const bitmap = await createImageBitmap(blob)
      const pixels = groundPixels(bitmap)
      bitmap.close()
      return pixels
    } catch {
      return undefined
    }
  }))
  // The crowns of the canopy last (canopyCrowns.ts)
  const canopyLayer = layers.some(Boolean) ? layers.length : 1
  const count = canopyLayer + 1
  const data = new Uint8Array(pattern.length * count)
  layers.forEach((pixels, i) => {
    if (pixels) data.set(pixels, pattern.length * i)
  })
  crowns ??= canopyCrownPixels()
  data.set(crowns, pattern.length * canopyLayer)
  // Layer 0
  const rock = layers[GROUND_MATERIALS.indexOf('rock')]
  if (rock) extractPattern(rock, pattern).forEach((v, i) => { data[i * 4 + 3] = v })
  else for (let i = 0; i < pattern.length; i += 4) data[i + 3] = pattern[i]!
  const texture = new DataArrayTexture(data, GROUND_SIZE, GROUND_SIZE, count)
  texture.colorSpace = NoColorSpace
  texture.generateMipmaps = true
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.anisotropy = 8
  texture.needsUpdate = true
  return { texture, means: layers.map(pixels => pixels && meanColor(pixels)), canopyLayer }
}

const hexToRgb = (hex: string): [number, number, number] => {
  const v = Number.parseInt(hex.slice(1), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/** #rrggbb as 0..1 channels */
export const hexToUnit = (hex: string) => hexToRgb(hex).map(c => c / 255) as [number, number, number]
