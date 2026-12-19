// The picture of the preview as it is seen (camera button, user decision 2026-12-20): the terrain only, without the
// controls and the overlays, with the credits of its data. Saved as `lng_lat_angle_2d.png` or `_3d.png`

import { LAND_COVER_CREDIT, bathymetrySourceOf, getSource, getWaterSource } from '~/core/sources/definitions'
import { canvasToPng, drawCredits, joinCredits } from '~/core/preview/viewImage'
import { baseFileName } from '~/composables/useDownloadSession'
import { saveFile } from '~/utils/saveFile'
import { colorMode, viewMode } from './display'
import { shownSnapshot } from './state'
import { getView } from './view'

/** Call from a click: the save dialog needs one */
export const savePicture = async () => {
  const p = shownSnapshot.value
  const picture = getView()?.capture()
  if (!p || !picture) return
  const seabed = bathymetrySourceOf(p.bathymetry)
  drawCredits(picture.ctx, joinCredits([
    getSource(p.sourceId).attribution,
    getWaterSource(p.waterSource).attribution,
    ...(seabed ? [getSource(seabed).attribution] : []),
    ...(colorMode.value === 'realistic' ? [LAND_COVER_CREDIT] : []),
  ]), picture.scale)
  const name = `${baseFileName(p)}_${viewMode.value}.png`
  await saveFile(name, await canvasToPng(picture.ctx.canvas), { description: 'PNG image', accept: { 'image/png': ['.png'] } })
}
