import * as Comlink from 'comlink'
import { levelRows, oddStart } from '~/core/water/level'
import WaterLevelWorker from '~/core/workers/waterLevelWorker.ts?worker'
import type { SampleGrid } from '~/types/grid'
import type { PackedWaterLevel, WaterLevelInput } from '~/types/water'
import type { WaterLevelWorkerApi } from '~/types/workers'

/**
 * The surface of the fresh water in a worker of its own, which ends with it: its Wasm memory, hundreds of MB on a large
 * grid, would stay otherwise. The input is copied part by part, so that neither the page stops nor a second copy of all
 * of it is made. cancel: stops it; the promise then never settles
 */
export const buildLevelInWorker = (input: WaterLevelInput, g: SampleGrid): { result: Promise<PackedWaterLevel>, cancel: () => void } => {
  const worker = new WaterLevelWorker()
  const remote = Comlink.wrap<WaterLevelWorkerApi>(worker)
  const run = async () => {
    await remote.begin({ size: { width: g.width, height: g.height }, odd: oddStart(g), spacing: g.spacing, lines: input.lines, options: { ...input.options }, seaLevel: input.seaLevel })
    for (const part of levelRows(input, g.width)) {
      const rows = { ...part }
      for (const k of Object.keys(rows) as (keyof typeof rows)[]) Object.assign(rows, { [k]: rows[k].slice() })
      await remote.add(Comlink.transfer(rows, Object.values(rows).map(v => v.buffer as ArrayBuffer)))
    }
    return remote.finish()
  }
  const failed = new Promise<never>((_, reject) => {
    worker.addEventListener('error', e => reject(new Error(`Water worker stopped: ${e.message || 'it could not be loaded'}`)), { once: true })
  })
  const end = () => worker.terminate()
  return { result: Promise.race([run(), failed]).finally(end), cancel: end }
}
