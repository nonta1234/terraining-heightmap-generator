/**
 * Textures of the preview: the single-channel data textures the shaders read with texelFetch, the water profile
 * table and the color ramp
 */
import { ClampToEdgeWrapping, DataArrayTexture, DataTexture, FloatType, ImageLoader, LinearFilter, LinearMipmapLinearFilter, NearestFilter, NoColorSpace, RedFormat, RepeatWrapping, RGBAFormat, RGFormat, UnsignedByteType, WebGLRenderTarget } from 'three'
import { PROFILE_LUT_SIZE } from '~/core/water/profile'
import type { RasterSize } from '~/types/grid'
import type { ColorStops } from '~/types/preview'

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

/** One 8-bit value per sample, drawn on the GPU (the tree density), read with texelFetch */
export const createByteTarget = ({ width, height }: RasterSize) => new WebGLRenderTarget(width, height, {
  format: RedFormat,
  type: UnsignedByteType,
  internalFormat: 'R8',
  minFilter: NearestFilter,
  magFilter: NearestFilter,
  depthBuffer: false,
  generateMipmaps: false,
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

/** Width and height (px) of the layers of the ground texture */
const GROUND_SIZE = 512

/**
 * Ground texture until the rock pattern is loaded: one mid-gray texel (no pattern). Layer 0: the rock, its pattern in the
 * alpha (ADR 0025)
 */
export const createEmptyGroundTexture = () => {
  const texture = new DataArrayTexture(new Uint8Array(4).fill(128), 1, 1, 1)
  texture.needsUpdate = true
  return texture
}

/** Pixels (RGBA) of an image at the size of the ground layers, bottom row first like the images Three.js uploads */
const groundPixels = (image: HTMLImageElement) => {
  const canvas = document.createElement('canvas')
  canvas.width = GROUND_SIZE
  canvas.height = GROUND_SIZE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('No 2D canvas')
  ctx.setTransform(1, 0, 0, -1, 0, GROUND_SIZE)
  ctx.drawImage(image, 0, 0, GROUND_SIZE, GROUND_SIZE)
  return ctx.getImageData(0, 0, GROUND_SIZE, GROUND_SIZE).data
}

/** Ground texture with the seamless grayscale rock pattern of the app: repeating, with mipmaps */
export const loadGroundTexture = async (patternUrl: string) => {
  const pixels = groundPixels(await new ImageLoader().loadAsync(patternUrl))
  const data = new Uint8Array(pixels.length)
  for (let i = 0; i < pixels.length; i += 4) data[i + 3] = pixels[i]!
  const texture = new DataArrayTexture(data, GROUND_SIZE, GROUND_SIZE, 1)
  texture.colorSpace = NoColorSpace
  texture.generateMipmaps = true
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.anisotropy = 8
  texture.needsUpdate = true
  return texture
}

const hexToRgb = (hex: string): [number, number, number] => {
  const v = Number.parseInt(hex.slice(1), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/** #rrggbb as 0..1 channels */
export const hexToUnit = (hex: string) => hexToRgb(hex).map(c => c / 255) as [number, number, number]
