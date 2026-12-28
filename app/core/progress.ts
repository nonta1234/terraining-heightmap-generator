/** Shares of the progress lines: each phase has its part of the line, sized by its usual time (no measure, only a guide) */
import type { PreviewDemProgress } from '~/types/fetch'
import type { BarPosition } from '~/types/progress'

/** A position inside one part (from–to) of a longer line */
export const within = (p: BarPosition, from: number, to: number): BarPosition =>
  ({ at: from + (to - from) * p.at, upTo: from + (to - from) * p.upTo })

/** `done` of `total` equal steps, on the way to the next one */
export const stepsDone = (done: number, total: number): BarPosition =>
  ({ at: total > 0 ? done / total : 1, upTo: total > 0 ? Math.min(done + 1, total) / total : 1 })

/** A step that cannot tell how far it is: the line moves through its part slowly */
const UNKNOWN: BarPosition = { at: 0, upTo: 1 }

/** Preview: zoom ceilings (no count), zoom check, tiles, then assembling and the viewer's build */
const PREVIEW = { check: 0.1, tiles: 0.15, assembling: 0.8, end: 0.99 }

export const previewBar = (p: PreviewDemProgress | undefined): BarPosition => {
  if (!p) return within(UNKNOWN, 0, PREVIEW.check)
  if (p.phase === 'preparing') return within({ at: p.share, upTo: p.share }, PREVIEW.check, PREVIEW.tiles)
  if (p.phase === 'fetching' || p.phase === 'refetching') return within(stepsDone(p.done, p.total), PREVIEW.tiles, PREVIEW.assembling)
  return within(UNKNOWN, PREVIEW.assembling, PREVIEW.end)
}

/** Map image: the renderer's start (OpenFreeMap), tiles, then logo and PNG */
const MAP_IMAGE = { tiles: 0.1, encoding: 0.8, end: 0.99 }

export const mapImageBar = (phase: 'fetching' | 'encoding' | undefined, done: number, total: number): BarPosition =>
  !phase
    ? within(UNKNOWN, 0, MAP_IMAGE.tiles)
    : phase === 'fetching'
      ? within(stepsDone(done, total), MAP_IMAGE.tiles, MAP_IMAGE.encoding)
      : within(UNKNOWN, MAP_IMAGE.encoding, MAP_IMAGE.end)
