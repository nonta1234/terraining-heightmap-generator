/** The grid on which a DL works out the surface of its water (waterSurface.ts) */
import { createSampleGrid } from '~/core/grid/sampleGrid'
import { previewPaddingMeters } from '~/core/grid/padding'
import type { SampleGrid, SampleGridInput } from '~/types/grid'

/**
 * Longest side of the grid with its padding (samples): the world map of CS2 (4096) fits at its own resolution. Phones and
 * tablets have the memory of one chunk (budget.ts)
 */
const MAX_SIDE = 4608
const MAX_SIDE_MOBILE = 2304

/** The grid of the surface: the output's samples, or fewer where it is larger than MAX_SIDE. CS2: the world map's, for both maps */
export const surfaceGrid = (output: SampleGridInput, mobile: boolean): SampleGrid => {
  const input = { ...output, previewResolution: Number.POSITIVE_INFINITY, paddingMeters: previewPaddingMeters() }
  const whole = createSampleGrid(input)
  const most = mobile ? MAX_SIDE_MOBILE : MAX_SIDE
  if (Math.max(whole.width, whole.height) <= most) return whole
  // Two samples less: the padding is rounded up on both sides
  const lengthM = Math.max(whole.sizeKm, whole.heightKm) * 1000
  return createSampleGrid({ ...input, previewResolution: Math.floor((most - 2) * lengthM / (lengthM + 2 * input.paddingMeters)) })
}
