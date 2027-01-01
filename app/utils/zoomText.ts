// Texts of Fetch zoom, Upsampling, Interpolation and Water detail (Map and Download tabs)
import type { DownloadZoom } from '~/types/dl'
import type { Interpolation } from '~/types/grid'
import type { WaterDetail } from '~/types/sources'

/** Auto, −1, −2, −3 (zooms below Auto) */
export const fetchZoomText = (offset: number) => (offset < 0 ? `−${-offset}` : 'Auto')

/** Off, x2, x4, x8 */
export const upsamplingText = (steps: number) => (steps > 0 ? `x${2 ** steps}` : 'Off')

export const INTERPOLATION_TEXT: Record<Interpolation, string> = { 'bilinear': 'Bilinear', 'mitchell': 'Bicubic', 'catmull-rom': 'Bicubic (sharp)', 'lanczos': 'Lanczos' }

/**
 * `Download: z12 → z15 (Target 15.85, interpolated)`: the zooms of the download, not of the preview. The target is shown
 * as the area needs it, fractional (it changes with the latitude); the note compares the whole zooms
 */
export const zoomsText = ({ effective, target, fetched, reached }: Omit<DownloadZoom, 'output'>) => {
  const note = reached < target ? ', interpolated' : reached > target ? ', oversampled' : ''
  return `Download: z${fetched}${reached > fetched ? ` → z${reached}` : ''} (Target ${effective.toFixed(2)}${note})`
}

export const WATER_DETAIL_TEXT: Record<WaterDetail, string> = { low: 'Low', mid: 'Mid', high: 'High' }

/** `Download: z14`; CS2: `Download: z14 (playable), z13 (world)`: the water tiles of the download */
export const waterZoomsText = ({ world, playable }: { world: number, playable?: number }) =>
  playable === undefined ? `Download: z${world}` : `Download: z${playable} (playable), z${world} (world)`
