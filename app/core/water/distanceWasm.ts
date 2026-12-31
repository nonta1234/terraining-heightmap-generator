/**
 * Water distance fields with the Wasm port (wasm/pipeline_lib/src/water_fields.rs; the method is in the doc of
 * WaterFields, types/water.ts). Call `await init()` of pipeline_lib before use.
 */
import { build_water_field, build_water_fields } from '~~/wasm/pipeline_lib/pkg'
import type { RasterSize } from '~/types/grid'
import type { WaterFields } from '~/types/water'

/** In the order of the Wasm side */
export const WATER_FIELD_NAMES = ['sdf', 'toOcean', 'toFresh'] as const satisfies (keyof WaterFields)[]

export const buildWaterFieldsWasm = (mask: Uint8Array, size: RasterSize, spacing: number, segments?: Float32Array): WaterFields => {
  const all = build_water_fields(mask, size.width, size.height, spacing, segments && segments.length > 0 ? segments : undefined)
  const n = size.width * size.height
  // Separate buffers (slice, not subarray): each field may be transferred on its own
  return {
    sdf: all.slice(0, n),
    toOcean: all.slice(n, 2 * n),
    toFresh: all.slice(2 * n, 3 * n),
  }
}

/** One of the fields alone, the same as in buildWaterFieldsWasm: for a worker each (previewParts.ts) */
export const buildWaterFieldWasm = (name: keyof WaterFields, mask: Uint8Array, size: RasterSize, spacing: number, segments: Float32Array) =>
  build_water_field(mask, size.width, size.height, spacing, segments, WATER_FIELD_NAMES.indexOf(name))
