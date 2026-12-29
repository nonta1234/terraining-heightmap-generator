/**
 * Water distance fields with the Wasm port (wasm/pipeline_lib/src/water_fields.rs; the method is in the doc of
 * WaterFields, types/water.ts). Call `await init()` of pipeline_lib before use.
 */
import { build_channel_estuary, build_water_fields } from '~~/wasm/pipeline_lib/pkg'
import type { RasterSize } from '~/types/grid'
import type { WaterFields } from '~/types/water'

/** `onShare`: called with the share done (0–1) after each part */
export const buildWaterFieldsWasm = (mask: Uint8Array, size: RasterSize, spacing: number, segments?: Float32Array, onShare?: (share: number) => void): WaterFields => {
  const all = build_water_fields(mask, size.width, size.height, spacing, segments && segments.length > 0 ? segments : undefined, onShare)
  const n = size.width * size.height
  // Separate buffers (slice, not subarray): the preview transfers each field on its own
  return {
    sdf: all.slice(0, n),
    toOcean: all.slice(n, 2 * n),
    toFresh: all.slice(2 * n, 3 * n),
    estuary: all.slice(3 * n, 4 * n),
  }
}

/**
 * Channel estuary distance d_c (m, ADR 0005 §28) of thin water and waterway line channels on land: the distance from
 * the ocean through fresh water and the channels (wasm/pipeline_lib/src/water_fields.rs channel_estuary)
 */
export const buildChannelEstuaryWasm = (
  mask: Uint8Array,
  size: RasterSize,
  spacing: number,
  channels: { thinDist: Float32Array, thinHalf: Float32Array, lineDist: Float32Array },
): Float32Array =>
  build_channel_estuary(mask, channels.thinDist, channels.thinHalf, channels.lineDist, size.width, size.height, spacing)
