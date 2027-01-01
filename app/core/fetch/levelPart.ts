/**
 * The surface of the fresh water of a new Preview in a worker of its own (previewParts.ts): seconds on a large grid, in which
 * the coordinator could not hand on the land cover. In one piece: it goes from the sea up the rivers
 */
import * as Comlink from 'comlink'
import WaterLevelWorker from '~/core/workers/waterLevelWorker.ts?worker'
import { levelInputBuffers } from '~/core/water/level'
import type { PreviewPart, PreviewParts } from './previewParts'
import type { SampleGrid } from '~/types/grid'
import type { WaterLevelInput } from '~/types/water'
import type { WaterLevelWorkerApi } from '~/types/workers'

export const openLevel = (parts: PreviewParts) => parts.open<WaterLevelWorkerApi>(new WaterLevelWorker())

/** All but the heights, which are copied, moves to the worker and comes back with the level */
export const buildLevelIn = (part: PreviewPart<WaterLevelWorkerApi>, input: WaterLevelInput, grid: SampleGrid) =>
  part.run(w => w.whole(Comlink.transfer(input, levelInputBuffers(input)), grid))
