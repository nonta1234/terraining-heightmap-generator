/** Shares of the progress lines: each phase has its part of the line, sized by its usual time (no measure, only a guide) */
import type { PreviewDemProgress, TileCount } from '~/types/fetch'
import type { BarPosition } from '~/types/progress'

/** A position inside one part (from–to) of a longer line */
export const within = (p: BarPosition, from: number, to: number): BarPosition =>
  ({ at: from + (to - from) * p.at, upTo: from + (to - from) * p.upTo })

/** `done` of `total` equal steps, on the way to the next one */
export const stepsDone = (done: number, total: number): BarPosition =>
  ({ at: total > 0 ? done / total : 1, upTo: total > 0 ? Math.min(done + 1, total) / total : 1 })

/** A step that cannot tell how far it is: the line moves through its part slowly */
const UNKNOWN: BarPosition = { at: 0, upTo: 1 }

/** Preview: zoom ceilings (no count), zoom check, tiles (terrain, water and seabed), then the steps after them */
const PREVIEW = { check: 0.1, tiles: 0.15, assembling: 0.7, end: 0.99 }

/**
 * The steps of each layer of a Preview after its tiles, in their order, weighted by their usual time (measured with
 * made-up terrain in Node, 2026-12-30: at 2048 the distance fields took 0.9–1.7 s, the water surface 1.0–4.7 s, the
 * resampling 0.4 s). Terrain: holes filled, resampled, shown. Water: distance fields, thin water and lines, the drawn surface and the level (these report on the way)
 */
export const STEP_WEIGHTS = { terrain: [2, 10, 8], water: [30, 10, 50], seabed: [2] }

/** Reports within a step come about this far apart (share of the step) */
const PART_OF_STEP = 0.1

/** The steps of all layers together: they run side by side, so the position is the weight of the done ones and parts */
export const allSteps = (layers: readonly { weights: readonly number[], done: number }[]): BarPosition => {
  let at = 0
  let total = 0
  let next = Infinity
  for (const { weights, done } of layers) {
    weights.forEach((w, i) => {
      total += w
      at += w * Math.min(Math.max(done - i, 0), 1)
    })
    const step = Math.floor(done)
    const left = step + 1 - done
    next = Math.min(next, (weights[step] ?? Infinity) * (left < 1 ? Math.min(left, PART_OF_STEP) : 1))
  }
  return { at: at / total, upTo: (at + (Number.isFinite(next) ? next : 0)) / total }
}

/**
 * Tiles of a Preview or a DL chunk: the terrain's and those of the layers it loads (water, seabed). Undefined until all of
 * them are counted, so that the total does not grow on the way
 */
export const allTiles = (p: PreviewDemProgress | undefined, layers: readonly (TileCount | undefined)[]): TileCount | undefined => {
  if (!p || p.phase === 'preparing') return undefined
  // Once assembling, the terrain tiles still missing were given up
  const sum = { done: p.phase === 'assembling' || p.phase === 'done' ? p.total : p.done, total: p.total }
  for (const l of layers) {
    if (!l) return undefined
    sum.done += l.done
    sum.total += l.total
  }
  return sum
}

/** `tiles`: from allTiles; `steps`: from allSteps (a layer may be at its steps while others still fetch) */
export const previewBar = (p: PreviewDemProgress | undefined, tiles: TileCount | undefined, steps: BarPosition): BarPosition => {
  if (!p) return within(UNKNOWN, 0, PREVIEW.check)
  if (p.phase === 'preparing') return within({ at: p.share, upTo: p.share }, PREVIEW.check, PREVIEW.tiles)
  if (!tiles) return { at: PREVIEW.tiles, upTo: PREVIEW.tiles }
  const fetched = within(tiles.done < tiles.total ? stepsDone(tiles.done, tiles.total) : { at: 1, upTo: 1 }, 0, PREVIEW.assembling - PREVIEW.tiles)
  const worked = within(steps, 0, PREVIEW.end - PREVIEW.assembling)
  // Until the next report the line may move by the smallest step only, whichever comes next
  const moves = [fetched, worked].map(b => b.upTo - b.at).filter(d => d > 0)
  const at = PREVIEW.tiles + fetched.at + worked.at
  return { at, upTo: at + (moves.length ? Math.min(...moves) : 0) }
}

/** Map image: the renderer's start (OpenFreeMap), tiles, then logo and PNG */
const MAP_IMAGE = { tiles: 0.1, encoding: 0.8, end: 0.99 }

export const mapImageBar = (phase: 'fetching' | 'encoding' | undefined, done: number, total: number): BarPosition =>
  !phase
    ? within(UNKNOWN, 0, MAP_IMAGE.tiles)
    : phase === 'fetching'
      ? within(stepsDone(done, total), MAP_IMAGE.tiles, MAP_IMAGE.encoding)
      : within(UNKNOWN, MAP_IMAGE.encoding, MAP_IMAGE.end)
