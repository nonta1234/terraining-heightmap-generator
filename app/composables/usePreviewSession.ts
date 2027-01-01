// The last Preview (ADR 0008). Modify and Download read only this snapshot and its data; editing the
// area on the Map tab does nothing until Preview is pressed again.
// The area being edited comes from useArea. This is the facade the components use; the pieces are in preview/:
// run.ts (start / cancel / put back), state.ts (snapshots, statuses), layers.ts (the data layers), view.ts (the
// viewer), display.ts (its display), changes.ts and describe.ts (texts).

import { demStatus, errorMessage, layerTiles, progress, runSnapshot, seabedError, seabedStatus, sessionSettings, shownSnapshot, snapshot, waterError, waterStatus } from './preview/state'
import { levelPending } from './preview/level'
import { cancel, start } from './preview/run'
import { attachView, detachView, hasView } from './preview/view'
import { savePicture } from './preview/picture'
import { changesBetween, listChanges } from './preview/changes'
import { usableBathymetry, usableDemSource, usableWaterSource } from '~/core/sources/definitions'
import { bindDisplaySettings, clearPickedPoint, colorMode, contourStep, contourSuppressed, cycleColorMode, cycleContourStep, setContourSuppressed, exaggeration, heightRange, landShares, pickedOnScreen, pickedPoint, playAreaPart, resetCamera, setColorMode, setCorrectionShade, setExaggeration, setFitRange, setShowPlayArea, setShowSky, setShowWater, setViewMode, showPlayArea, showSky, showWater, toNormalized, toScreen, viewMode, viewTick } from './preview/display'

export { EXAGGERATION_STEPS } from './preview/display'

export const usePreviewSession = () => {
  const settings = sessionSettings.app ??= useAppSettings()
  bindDisplaySettings(() => settings.display)
  const busy = computed(() => demStatus.value === 'fetching' || demStatus.value === 'interim')
  /** What was changed since the last Preview (the area, the source, Bathymetry, or the fetch settings of the Settings
   * tab): Modify and Download still show the last one */
  const changes = computed(() => {
    if (!snapshot.value) return []
    const s = useArea()
    const keys = useApiKeys()
    return changesBetween(snapshot.value, { ...snapshot.value, lng: s.lng, lat: s.lat, sizeKm: s.sizeKm, angle: s.angle, outputResolution: s.resolution, outputResolutionH: areaResolutionH(s), gridType: s.preset, sampling: samplingOf(s), sourceId: usableDemSource(s.demSource, keys), waterSource: usableWaterSource(s.waterSource, keys), waterDetail: s.waterDetail, bathymetry: usableBathymetry(s.bathymetry, keys), previewResolution: settings.previewResolution.value, upsampling: upsamplingOf(s, settings.gbs), interpolation: s.interpolation })
  })
  const previewOutdated = computed(() => changes.value.length > 0)
  /** "Area and upsampling changed since the last preview" (empty when nothing changed) */
  const changesText = computed(() => previewOutdated.value ? `${listChanges(changes.value)} changed since the last preview` : '')

  return {
    snapshot: readonly(snapshot),
    shownSnapshot: readonly(shownSnapshot),
    runSnapshot: readonly(runSnapshot),
    demStatus: readonly(demStatus),
    waterStatus: readonly(waterStatus),
    /** The surface of the fresh water is being made again for changed settings */
    levelPending,
    seabedStatus: readonly(seabedStatus),
    progress: readonly(progress),
    layerTiles: readonly(layerTiles),
    errorMessage: readonly(errorMessage),
    waterError: readonly(waterError),
    seabedError: readonly(seabedError),
    viewMode: readonly(viewMode),
    viewTick: readonly(viewTick),
    colorMode: readonly(colorMode),
    exaggeration: readonly(exaggeration),
    showWater: readonly(showWater),
    showSky: readonly(showSky),
    showPlayArea: readonly(showPlayArea),
    /** The terrain shown has a playable area (CS1 / CS2) */
    hasPlayArea: computed(() => playAreaPart.value !== undefined),
    contourStep: readonly(contourStep),
    contourSuppressed: readonly(contourSuppressed),
    heightRange: readonly(heightRange),
    landShares: readonly(landShares),
    pickedPoint: readonly(pickedPoint),
    busy,
    /** A Preview came to the end and none runs: the viewport shows its terrain, so the downloads can be made of it */
    previewDone: computed(() => !!snapshot.value && !busy.value),
    hasView: readonly(hasView),
    changes,
    previewOutdated,
    changesText,
    start,
    cancel,
    attach: attachView,
    detach: detachView,
    setViewMode,
    resetCamera,
    toScreen,
    toNormalized,
    pickedOnScreen,
    clearPickedPoint,
    savePicture,
    setCorrectionShade,
    setColorMode,
    cycleColorMode,
    setExaggeration,
    setShowWater,
    setShowSky,
    setShowPlayArea,
    cycleContourStep,
    setContourSuppressed,
    setFitRange,
  }
}
