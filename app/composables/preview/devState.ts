// The state of the preview as one JSON value, for checking only (?preview_dev=true, PreviewDevPanel.vue): what is shown,
// every setting that shapes it, the camera and what it looks at. restorePreviewState fetches the same Preview and shows
// it the same way, so that a view someone reports can be opened again. No API key, no Overpass address and no image of
// the user goes into it.

import { parseProject, serializeProject } from '~/core/project/projectFile'
import { projectValue, applyProjectValue } from '~/composables/project/lastProject'
import { erosionActive, erosionError, erosionRunning, erosionStale } from '~/composables/pipeline/erosionRunner'
import { groundImages } from '~/composables/useGroundTextures'
import { colorMode, contourStep, exaggeration, landShares, heightRange, pickedPoint, setColorMode, setExaggeration, setShowPlayArea, setShowSky, setShowWater, setViewMode, showPlayArea, showSky, showWater, viewMode } from './display'
import { levelPending } from './level'
import { demStatus, errorMessage, seabedError, seabedStatus, sessionSettings, shownSnapshot, waterError, waterStatus } from './state'
import { start } from './run'
import { getView } from './view'
import { clone } from '~/utils/clone'
import type { PreviewSnapshot, ViewState } from '~/types/preview'
import type { TabId } from '~/types/ui'

const KIND = 'terraining-preview-state'
const VERSION = 1
/** How often the restore looks whether everything is there (ms) */
const POLL_MS = 100

/** changes: what was edited since the Preview shown (usePreviewSession) */
export const previewState = (changes: readonly string[]) => {
  const v = getView()?.viewState
  const shown = shownSnapshot.value
  const app = sessionSettings.app
  if (!v || !shown || !app) return undefined
  const { cameras, target, center, corners, metersPerPixel, stage, grid, forestTuning, gpu, maxTextureSize } = v
  const { bearing, tilt, distance } = cameras.mode === '3d' ? cameras.camera3d : { ...cameras.camera2d, tilt: 0, distance: undefined }
  return {
    kind: KIND,
    version: VERSION,
    savedAt: new Date().toISOString(),
    tab: useTab().tab.value,
    stage: usePipelineStages().currentStage.value,
    /** To read: the camera in words. bearing is on the map (deg clockwise from north), elevation the angle over the horizon */
    view: {
      mode: cameras.mode,
      bearing: wrapAngle(bearing + shown.angle),
      tilt,
      elevation: 90 - tilt,
      distanceKm: distance,
      metersPerPixel,
      target,
      center,
      corners,
    },
    /** To put back: both cameras as they are */
    cameras,
    display: {
      colorMode: colorMode.value,
      exaggeration: exaggeration.value,
      water: showWater.value,
      sky: showSky.value,
      playArea: showPlayArea.value,
      contourStep: contourStep.value,
      ...clone(app.display),
      forestTuning,
      /** Materials with an image of the user (the images stay in the browser) */
      groundImages: Object.keys(groundImages.value),
    },
    readings: { heightRange: heightRange.value, landShares: landShares.value, pickedPoint: pickedPoint.value },
    status: {
      terrain: demStatus.value,
      water: waterStatus.value,
      seabed: seabedStatus.value,
      erosion: !erosionActive.value ? 'off' : erosionRunning.value ? 'running' : erosionStale.value ? 'stale' : 'ready',
      errors: [errorMessage.value, waterError.value, seabedError.value, erosionError.value].filter(Boolean),
      /** Edited since this Preview: the project below is then not what is shown */
      changes: [...changes],
    },
    /** What the Preview shown was made with */
    shown: clone(shown),
    grid,
    /** The project as in its file */
    project: JSON.parse(serializeProject(projectValue())) as unknown,
    environment: {
      stage,
      window: { width: window.innerWidth, height: window.innerHeight },
      userAgent: navigator.userAgent,
      gpu,
      maxTextureSize,
    },
  }
}
export type PreviewState = NonNullable<ReturnType<typeof previewState>>

/** The area and the fetch settings of the Preview shown, over those edited since */
const applyShown = (s: PreviewSnapshot) => {
  Object.assign(useArea(), {
    lng: s.lng,
    lat: s.lat,
    sizeKm: s.sizeKm,
    angle: s.angle,
    preset: s.gridType,
    resolution: s.outputResolution,
    resolutionH: s.outputResolutionH,
    demSource: s.sourceId,
    waterSource: s.waterSource,
    // A state copied before Water detail was made with what is Low now
    waterDetail: s.waterDetail ?? 'low',
    bathymetry: s.bathymetry,
    interpolation: s.interpolation,
    fetchZoomOffset: s.upsampling.fetchZoomOffset,
    upsamplingSteps: s.upsampling.steps,
  })
  const app = sessionSettings.app!
  const { margin, enhance, damping } = s.upsampling
  Object.assign(app.gbs, { margin, enhance, damping })
  app.previewResolution.value = s.previewResolution as typeof app.previewResolution.value
}

const settled = () =>
  demStatus.value !== 'fetching' && demStatus.value !== 'interim' && waterStatus.value !== 'fetching' && !levelPending.value && seabedStatus.value !== 'fetching'
  && !erosionRunning.value && (!erosionStale.value || !!erosionError.value)

/** Replaces the project and the display settings of this browser, fetches the Preview (unless it is shown) and shows it as in the state */
export const restorePreviewState = async (state: PreviewState) => {
  if (state?.kind !== KIND || state.version !== VERSION) throw new Error('Not a preview state')
  const project = parseProject(state.project, projectValue())
  if (!project.ok) throw new Error(project.error)
  const d = state.display
  // The same Preview is there already: only the settings and the camera change, nothing is fetched
  const same = demStatus.value === 'ready' && JSON.stringify(shownSnapshot.value) === JSON.stringify(state.shown)
  applyProjectValue(project)
  applyShown(state.shown)
  const { landStops, waterColorMode, waterColor, waterOpacity, waterOpacityRealistic } = d
  Object.assign(sessionSettings.app!.display, { landStops, waterColorMode, waterColor, waterOpacity, waterOpacityRealistic })
  useTab().setTab(state.tab as TabId)
  usePipelineStages().currentStage.value = state.stage
  setViewMode(state.cameras.mode)
  setColorMode(d.colorMode)
  setExaggeration(d.exaggeration)
  setShowWater(d.water)
  setShowSky(d.sky)
  setShowPlayArea(d.playArea)
  contourStep.value = d.contourStep
  getView()?.setContourStep(d.contourStep)
  if (!same) await start()
  do await new Promise(r => setTimeout(r, POLL_MS))
  while (!settled())
  const view = getView()
  if (!view) throw new Error(errorMessage.value || 'No preview')
  view.setForestTuning(d.forestTuning)
  view.restoreCameras(state.cameras as ViewState['cameras'])
  viewMode.value = state.cameras.mode
}
