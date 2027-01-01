// What changed since the last Preview, as a list and as text (pure functions)

import type { Upsampling } from '~/types/grid'
import type { PreviewSnapshot } from '~/types/preview'

/** Off: the other parameters do nothing */
const gbsKey = ({ steps, margin, enhance, damping }: Upsampling) => (steps > 0 ? `${steps}/${margin}/${enhance}/${damping}` : '')

/** What differs between the last Preview and the current settings, in the order of the panels (Map tab, then Settings) */
export const changesBetween = (a: PreviewSnapshot, b: PreviewSnapshot) => {
  const changes: string[] = []
  if (a.lng !== b.lng || a.lat !== b.lat || a.sizeKm !== b.sizeKm || a.angle !== b.angle
    || a.outputResolution !== b.outputResolution || a.outputResolutionH !== b.outputResolutionH || a.gridType !== b.gridType || a.sampling !== b.sampling) changes.push('area')
  if (a.sourceId !== b.sourceId) changes.push('terrain source')
  if (a.waterSource !== b.waterSource) changes.push('water source')
  if (a.waterDetail !== b.waterDetail) changes.push('water detail')
  if (a.bathymetry !== b.bathymetry) changes.push('bathymetry')
  if (a.previewResolution !== b.previewResolution) changes.push('preview resolution')
  if (a.upsampling.fetchZoomOffset !== b.upsampling.fetchZoomOffset) changes.push('fetch zoom')
  if (gbsKey(a.upsampling) !== gbsKey(b.upsampling)) changes.push('upsampling')
  if (a.interpolation !== b.interpolation) changes.push('interpolation')
  return changes
}

/** "Area", "Area and upsampling", "Area, bathymetry and upsampling" */
export const listChanges = (changes: string[]) => {
  const text = changes.length > 1 ? `${changes.slice(0, -1).join(', ')} and ${changes.at(-1)}` : changes[0] ?? ''
  return text.charAt(0).toUpperCase() + text.slice(1)
}
