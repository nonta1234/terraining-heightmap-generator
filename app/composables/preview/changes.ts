// What changed since the last Preview, as a list and as text (pure functions)

import type { PreviewSnapshot } from '~/types/preview'

/** What differs between the last Preview and the current settings, in the order of the panels (Map tab, then Settings) */
export const changesBetween = (a: PreviewSnapshot, b: PreviewSnapshot) => {
  const changes: string[] = []
  if (a.lng !== b.lng || a.lat !== b.lat || a.sizeKm !== b.sizeKm || a.angle !== b.angle
    || a.outputResolution !== b.outputResolution || a.outputResolutionH !== b.outputResolutionH || a.gridType !== b.gridType || a.sampling !== b.sampling) changes.push('area')
  if (a.sourceId !== b.sourceId) changes.push('terrain source')
  if (a.waterSource !== b.waterSource) changes.push('water source')
  if (a.bathymetry !== b.bathymetry) changes.push('bathymetry')
  if (a.previewResolution !== b.previewResolution) changes.push('preview resolution')
  if (JSON.stringify(a.oversampling) !== JSON.stringify(b.oversampling)) changes.push('oversampling')
  return changes
}

/** "Area", "Area and oversampling", "Area, bathymetry and oversampling" */
export const listChanges = (changes: string[]) => {
  const text = changes.length > 1 ? `${changes.slice(0, -1).join(', ')} and ${changes.at(-1)}` : changes[0] ?? ''
  return text.charAt(0).toUpperCase() + text.slice(1)
}
