/**
 * Works out the surface of the fresh water (core/water/level.ts): for a new Preview, asked by the fetch coordinator
 * (whole), for a DL (plain), and again when the settings of the narrow water change after it (begin, add, finish). One computation, then
 * the client ends the worker
 */
import * as Comlink from 'comlink'
import init from '~~/wasm/pipeline_lib/pkg'
import { buildPackedWaterLevelBeside, buildWaterLevel, levelInputBuffers, packedLevelBuffers, WaterLevelBuild, withLook } from '~/core/water/level'
import { lookIn, PreviewParts } from '~/core/fetch/previewParts'
import type { SampleGrid } from '~/types/grid'
import type { PackedWaterLevel, WaterLevelInput, WaterLevelRows, WaterLevelSetup } from '~/types/water'
import type { WaterLevelWorkerApi } from '~/types/workers'

class WaterLevelWorker implements WaterLevelWorkerApi {
  private build?: WaterLevelBuild
  /** Opened at once: a worker does not start while this thread is busy */
  private look = new PreviewParts().open()

  public async begin(setup: WaterLevelSetup) {
    await init()
    this.build = new WaterLevelBuild(setup)
  }

  public add(rows: WaterLevelRows) {
    this.build!.add(rows)
  }

  public async finish(): Promise<PackedWaterLevel> {
    const packed = await withLook(this.build!.finishPacked(lookIn(this.look)))
    return Comlink.transfer(packed, packedLevelBuffers(packed))
  }

  public async whole({ heights, ...input }: WaterLevelInput, grid: SampleGrid) {
    await init()
    const level = await buildPackedWaterLevelBeside({ ...input, heights }, grid, lookIn(this.look))
    return Comlink.transfer({ level, input }, [...packedLevelBuffers(level), ...levelInputBuffers(input)])
  }

  public async plain(input: WaterLevelInput, grid: SampleGrid) {
    this.look.end()
    await init()
    const { level, path, half } = buildWaterLevel(input, grid)
    return Comlink.transfer({ level, path, half }, [level.buffer, path.buffer, half.buffer])
  }
}

Comlink.expose(new WaterLevelWorker())
