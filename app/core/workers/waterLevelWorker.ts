/**
 * Works out the surface of the fresh water again (core/water/level.ts) when the settings of the narrow water change after
 * the Preview; for a new Preview the fetch coordinator does it. One computation, then the client ends the worker
 */
import * as Comlink from 'comlink'
import init from '~~/wasm/pipeline_lib/pkg'
import { packedLevelBuffers, WaterLevelBuild } from '~/core/water/level'
import type { PackedWaterLevel, WaterLevelRows, WaterLevelSetup } from '~/types/water'
import type { WaterLevelWorkerApi } from '~/types/workers'

class WaterLevelWorker implements WaterLevelWorkerApi {
  private build?: WaterLevelBuild

  public async begin(setup: WaterLevelSetup) {
    await init()
    this.build = new WaterLevelBuild(setup)
  }

  public add(rows: WaterLevelRows) {
    this.build!.add(rows)
  }

  public finish(): PackedWaterLevel {
    const packed = this.build!.finishPacked()
    return Comlink.transfer(packed, packedLevelBuffers(packed))
  }
}

Comlink.expose(new WaterLevelWorker())
