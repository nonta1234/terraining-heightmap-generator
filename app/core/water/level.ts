/**
 * One shape and one surface for all fresh water (wasm/pipeline_lib/src/water_level.rs): the polygons, the water narrower
 * than the grid and the waterway lines, with a level that only falls on the way to the sea.
 * Call `await init()` of pipeline_lib before use.
 */
import { WaterLevel } from '~~/wasm/pipeline_lib/pkg'
import type { RasterSize } from '~/types/grid'
import type { ThinWaterFields } from './thin'
import type { WaterFields, WaterLevelFields } from '~/types/water'

/** Samples handed over at a time: the copies in the Wasm memory, which never shrinks, stay small */
const PART_SAMPLES = 1 << 20

export interface WaterLevelInput {
  mask: Uint8Array
  /** The DEM before the water stage */
  heights: Float32Array
  fields: Pick<WaterFields, 'sdf' | 'toOcean' | 'toFresh'>
  thin: Pick<ThinWaterFields, 'thinDist' | 'thinHalf'>
  /** Waterway lines, x0, y0, x1, y1 per piece (grid coordinates); empty while they are off */
  lines: Float32Array
  /** m */
  lineWidth: number
  /** m */
  seaLevel: number
}

/** `reachMeters`: how far from the water the fields are needed (the widest bank) */
export const buildWaterLevel = (input: WaterLevelInput, { width, height }: RasterSize, spacing: number, reachMeters: number): WaterLevelFields => {
  const { mask, heights, fields, thin, lines } = input
  const builder = new WaterLevel(width, height, spacing, input.seaLevel, reachMeters, lines, input.lineWidth)
  try {
    const part = Math.max(Math.floor(PART_SAMPLES / width), 1) * width
    for (let i = 0; i < mask.length; i += part) {
      const rows = <T extends Uint8Array | Float32Array>(v: T) => v.subarray(i, i + part) as T
      builder.add_rows(rows(mask), rows(heights), rows(fields.sdf), rows(fields.toOcean), rows(fields.toFresh), rows(thin.thinDist), rows(thin.thinHalf))
    }
    builder.finish()
    return { shape: builder.shape(), level: builder.level(), path: builder.path(), half: builder.half() }
  } finally {
    builder.free()
  }
}
