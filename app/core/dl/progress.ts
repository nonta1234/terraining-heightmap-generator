/** Shares of a heightmap download's progress line (parts sized by their usual time: no measure, only a guide) */
import { stepsDone, within } from '~/core/progress'
import type { TileCount } from '~/types/fetch'
import type { BarPosition } from '~/types/progress'

/** Whole DL: water version and storage, the surface of the water, the outputs (equal parts), the files, cleaning up */
export const DL_BAR = { water: 0.03, outputs: 0.25, encoding: 0.88, cleanup: 0.98, end: 0.99 }

/** One output: seabed detail, zoom check, its chunks, pass 2 */
export const OUTPUT_BAR = { check: 0.04, chunks: 0.08, assembling: 0.9 }

/** One chunk: its tiles (terrain, water and seabed), what is left to do with them, the chunk worker */
const CHUNK_BAR = { tiles: 0.45, worker: 0.5 }

/** Start of each step of the chunk worker, in order; Erosion takes most of the time when it is on */
const STEPS: Record<string, number> = { 'upsampling': 0, 'resample': 0.15, 'water fields': 0.25, 'effects': 0.6, 'water': 0.8, 'write': 0.92 }
const EROSION_STEPS: Record<string, number> = { 'upsampling': 0, 'resample': 0.03, 'water fields': 0.06, 'effects': 0.15, 'hydraulic': 0.2, 'thermal': 0.75, 'water': 0.93, 'write': 0.97 }

/** The steps that report their share (stages.ts) */
const REPORTING = ['hydraulic', 'thermal']

/** `tiles`: from allTiles, undefined until all of them are counted */
export const chunkFetchBar = (tiles: TileCount | undefined): BarPosition => {
  if (!tiles) return { at: 0, upTo: 0 }
  return tiles.done < tiles.total ? within(stepsDone(tiles.done, tiles.total), 0, CHUNK_BAR.tiles) : { at: CHUNK_BAR.tiles, upTo: CHUNK_BAR.worker }
}

/** `done`: share of the step, from the steps that report it */
export const chunkStepBar = (step: string, eroding: boolean, done = 0): BarPosition => {
  const starts = eroding ? EROSION_STEPS : STEPS
  const from = starts[step] ?? 0
  const to = Math.min(1, ...Object.values(starts).filter(s => s > from))
  // A step that reports its share moves by its reports, and hardly between them
  const at = from + (to - from) * done
  return within({ at, upTo: REPORTING.includes(step) ? Math.min(to, at + (to - from) / 100) : to }, CHUNK_BAR.worker, 1)
}

/**
 * All chunks of an output. Several run at a time: until the next report the line may move by the smallest step among
 * them only, so that whichever reports next does not take it back
 */
export const chunksBar = (done: number, running: Iterable<BarPosition>, total: number): BarPosition => {
  let at = done
  let step = Infinity
  for (const c of running) {
    at += c.at
    step = Math.min(step, c.upTo - c.at)
  }
  return { at: at / total, upTo: (at + (Number.isFinite(step) ? step : 0)) / total }
}
