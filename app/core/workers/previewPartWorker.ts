/** One part of a Preview (core/fetch/previewParts.ts), beside the others; the worker ends with it */
import * as Comlink from 'comlink'
import init from '~~/wasm/pipeline_lib/pkg'
import { buildWaterFieldWasm } from '~/core/water/distanceWasm'
import { buildWaterLook } from '~/core/water/look'
import { blendLandCover } from '~/core/fetch/landCoverBlend'
import { upsampleBlock } from '~/core/grid/resampleWasm'
import type { UpsampleBlock } from '~/core/grid/resampleWasm'
import type { LandCoverMosaic } from '~/types/fetch'
import type { RasterSize, SampleGrid } from '~/types/grid'
import type { WaterFields } from '~/types/water'
import type { PreviewPartWorkerApi } from '~/types/workers'

class PreviewPartWorker implements PreviewPartWorkerApi {
  public async warm() {
    await init()
  }

  public async terrain(block: UpsampleBlock) {
    await init()
    const heights = upsampleBlock(block)
    return Comlink.transfer(heights, [heights.buffer])
  }

  public async field(name: keyof WaterFields, mask: Uint8Array, size: RasterSize, spacing: number, segments: Float32Array) {
    await init()
    const field = buildWaterFieldWasm(name, mask, size, spacing, segments)
    return Comlink.transfer(field, [field.buffer])
  }

  public look(shape: Float32Array, half: Float32Array, sea: Uint8Array, size: RasterSize, spacing: number) {
    const look = buildWaterLook(shape, half, sea, size, spacing)
    return Comlink.transfer(look, [look.data.buffer])
  }

  public landCover(mosaic: LandCoverMosaic, grid: SampleGrid, heights?: Float32Array) {
    const r = blendLandCover(mosaic, grid, heights)
    return Comlink.transfer(r, [r.data.buffer, r.wet.buffer])
  }
}

Comlink.expose(new PreviewPartWorker())
