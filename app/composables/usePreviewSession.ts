// The last Preview (ADR 0008). Modify and Download read only this snapshot and its data; editing the
// area on the Map tab does nothing until Preview is pressed again.
// The area being edited comes from useArea. Here: running a Preview (start / cancel / put back). The shared state is
// in preview/state.ts, the data layers in preview/layers.ts, the viewer in preview/view.ts, its display in
// preview/display.ts.

import { buildBathymetry, buildPreviewDem, buildWater, cancelFetch, type PreviewDemResult } from '~/core/clients/fetchClient'
import { previewPaddingMeters } from '~/core/grid/padding'
import { stagesOnPreviewStart, stagesOnView, stagesRestoreRange, stagesSaveRange, type StagesRangeState } from './usePipelineStages'
import { isCancelled } from '~/core/fetch/scheduler'
import { demStatus, errorMessage, LINE_CLASSES, progress, runIds, runSnapshot, seabedError, seabedStatus, sessionSettings, shownSnapshot, snapshot, waterError, waterStatus, type LoadStatus, type PreviewSnapshot } from './preview/state'
import { dropNextLayers, receiveSeabed, receiveWater, restoreLayers, saveLayers, setLayersDem, startRunLayers, type SavedLayers } from './preview/layers'
import { attachView, detachView, disposeView, ensureView, hasView } from './preview/view'
import { describe } from './preview/describe'
import { changesBetween, listChanges } from './preview/changes'
import { bindDisplaySettings, clearHeightRange, colorMode, exaggeration, heightRange, resetCamera, setColorMode, setCorrectionShade, setExaggeration, setShowWater, setupDisplay, setViewMode, showWater, toNormalized, toScreen, viewMode, viewTick } from './preview/display'

export { EXAGGERATION } from './preview/display'
export type { LoadStatus, PreviewSnapshot } from './preview/state'

/** What the viewer showed before the running Preview's terrain replaced it, to put back if that one does not finish */
let backup: {
  run: number
  snapshot: PreviewSnapshot | undefined
  layers: SavedLayers
  stages: StagesRangeState
} | undefined
/** The status bar's states before the run, put back when it is cancelled (a failure keeps its error) */
let statusBefore: {
  dem: LoadStatus
  water: LoadStatus
  seabed: LoadStatus
  error: string
  waterError: string
  seabedError: string
} | undefined

/** The area being edited as a snapshot */
const takeSnapshot = (): PreviewSnapshot => {
  const s = useArea()
  return {
    lng: s.lng,
    lat: s.lat,
    sizeKm: s.sizeKm,
    angle: s.angle,
    outputResolution: s.resolution,
    gridType: s.preset,
    sampling: samplingOf(s),
    // Settings tab (ADR 0015 §5; default phones and tablets 1024, desktop 2048)
    previewResolution: sessionSettings.app!.previewResolution.value,
    // Map tab inputs
    sourceId: s.demSource,
    bathymetry: s.bathymetry,
    oversampling: { ...sessionSettings.app!.oversampling },
    lineClasses: [...LINE_CLASSES],
  }
}

const gridInput = (p: PreviewSnapshot) => ({
  lng: p.lng,
  lat: p.lat,
  sizeKm: p.sizeKm,
  angle: p.angle,
  outputResolution: p.outputResolution,
  previewResolution: p.previewResolution,
  sampling: p.sampling,
  paddingMeters: previewPaddingMeters(),
})

const showDem = async (r: PreviewDemResult, id: number) => {
  const v = await ensureView(() => id === runIds.run, (v) => {
    setupDisplay(v)
    stagesOnView()
  })
  if (!v || id !== runIds.run) return
  setLayersDem(v, r)
}

/**
 * A terrain of the running Preview (interim or final): the first one replaces what the viewer shows. What was shown is
 * kept to put back, the depth points move to the new range (and are kept too), and the water / seabed that came early
 * join it
 */
const showRunDem = async (r: PreviewDemResult, id: number, p: PreviewSnapshot) => {
  if (runIds.shown !== id) {
    backup = {
      run: runIds.shown,
      snapshot: shownSnapshot.value,
      layers: saveLayers(),
      stages: stagesSaveRange(),
    }
    stagesOnPreviewStart({ lng: p.lng, lat: p.lat, sizeKm: p.sizeKm, angle: p.angle })
    startRunLayers()
    shownSnapshot.value = p
    runIds.shown = id
  }
  await showDem(r, id)
}

/** The running Preview did not finish: the viewer goes back to what it showed before (or to nothing on a first one) */
const putBack = () => {
  dropNextLayers()
  runSnapshot.value = undefined
  const b = backup
  backup = undefined
  if (!b) return // its terrain was never shown: the viewer still shows the last Preview
  stagesRestoreRange(b.stages)
  shownSnapshot.value = b.snapshot
  runIds.shown = b.run
  if (!restoreLayers(b.layers)) {
    // A first Preview: nothing to go back to, the viewport shows its notice again
    disposeView()
    clearHeightRange()
  }
}

const start = async () => {
  const id = ++runIds.run
  const p = takeSnapshot()
  runSnapshot.value = p
  dropNextLayers()
  backup = undefined
  statusBefore = {
    dem: demStatus.value,
    water: waterStatus.value,
    seabed: seabedStatus.value,
    error: errorMessage.value,
    waterError: waterError.value,
    seabedError: seabedError.value,
  }
  errorMessage.value = ''
  waterError.value = ''
  seabedError.value = ''
  progress.value = undefined
  demStatus.value = 'fetching'
  waterStatus.value = 'fetching'
  seabedStatus.value = p.bathymetry ? 'fetching' : 'idle'

  const apiKeys = useApiKeys()
  const keys = { maptiler: apiKeys.maptiler, mapbox: apiKeys.mapbox }
  const grid = gridInput(p)

  // The DEM first: buildPreviewDem cancels every request already in flight (a new area), so the water and the seabed
  // must be asked after it, or they are cancelled
  const demPromise = buildPreviewDem(
    { grid, sourceId: p.sourceId, keys, oversampling: p.oversampling },
    (pr) => {
      if (id === runIds.run) progress.value = pr
    },
    (interim) => {
      if (id !== runIds.run) return
      demStatus.value = 'interim'
      void showRunDem(interim, id, p)
    },
  )
  // Water polygons come from MapTiler regardless of the terrain source (ADR 0005). Before this run's terrain is shown
  // they wait for it (receiveWater)
  buildWater({ grid, keys, lineClasses: p.lineClasses })
    .then((w) => {
      if (id !== runIds.run) return
      waterStatus.value = 'ready'
      receiveWater(w, runIds.shown === id)
    })
    .catch((e: unknown) => {
      if (id !== runIds.run) return
      waterStatus.value = isCancelled(e) ? 'idle' : 'error'
      if (!isCancelled(e)) waterError.value = describe(e, 'MapTiler', 'Water')
    })
  // Seabed from MapTiler Ocean (ADR 0006), only when Bathymetry is on
  if (p.bathymetry) {
    buildBathymetry({ grid, keys })
      .then((b) => {
        if (id !== runIds.run) return
        seabedStatus.value = 'ready'
        receiveSeabed(b, runIds.shown === id)
      })
      .catch((e: unknown) => {
        if (id !== runIds.run) return
        seabedStatus.value = isCancelled(e) ? 'idle' : 'error'
        if (!isCancelled(e)) seabedError.value = describe(e, 'MapTiler', 'Seabed')
      })
  }

  try {
    const r = await demPromise
    if (id !== runIds.run) return
    await showRunDem(r, id, p)
    if (id !== runIds.run) return
    // Came to the end: this is now the last Preview
    snapshot.value = p
    runSnapshot.value = undefined
    backup = undefined
    demStatus.value = 'ready'
  } catch (e) {
    if (id !== runIds.run) return
    if (isCancelled(e)) {
      cancel()
      return
    }
    // Failed: the last Preview comes back on the stage; the status bar keeps this error
    putBack()
    const before = statusBefore
    demStatus.value = 'error'
    errorMessage.value = describe(e, p.sourceId === 'mapbox' ? 'Mapbox' : 'MapTiler')
    waterStatus.value = before?.water ?? 'idle'
    seabedStatus.value = before?.seabed ?? 'idle'
    waterError.value = ''
    seabedError.value = ''
  }
}

/** Cancel the running Preview: everything goes back to the last one (the stage, the points and the status bar) */
const cancel = () => {
  if (!runSnapshot.value) return
  runIds.run++
  void cancelFetch()
  putBack()
  const before = statusBefore
  statusBefore = undefined
  progress.value = undefined
  demStatus.value = before?.dem ?? 'idle'
  waterStatus.value = before?.water ?? 'idle'
  seabedStatus.value = before?.seabed ?? 'idle'
  errorMessage.value = before?.error ?? ''
  waterError.value = before?.waterError ?? ''
  seabedError.value = before?.seabedError ?? ''
}

export const usePreviewSession = () => {
  const settings = sessionSettings.app ??= useAppSettings()
  bindDisplaySettings(() => settings.display)
  const busy = computed(() => demStatus.value === 'fetching' || demStatus.value === 'interim')
  /** What was changed since the last Preview (the area, the source, Bathymetry, or the fetch settings of the Settings
   * tab): Modify and Download still show the last one */
  const changes = computed(() => {
    if (!snapshot.value) return []
    const s = useArea()
    return changesBetween(snapshot.value, { ...snapshot.value, lng: s.lng, lat: s.lat, sizeKm: s.sizeKm, angle: s.angle, outputResolution: s.resolution, gridType: s.preset, sampling: samplingOf(s), sourceId: s.demSource, bathymetry: s.bathymetry, previewResolution: settings.previewResolution.value, oversampling: { ...settings.oversampling } })
  })
  const previewOutdated = computed(() => changes.value.length > 0)
  /** "Area and oversampling changed since the last preview" (empty when nothing changed) */
  const changesText = computed(() => previewOutdated.value ? `${listChanges(changes.value)} changed since the last preview` : '')

  return {
    snapshot: readonly(snapshot),
    shownSnapshot: readonly(shownSnapshot),
    runSnapshot: readonly(runSnapshot),
    demStatus: readonly(demStatus),
    waterStatus: readonly(waterStatus),
    seabedStatus: readonly(seabedStatus),
    progress: readonly(progress),
    errorMessage: readonly(errorMessage),
    waterError: readonly(waterError),
    seabedError: readonly(seabedError),
    viewMode: readonly(viewMode),
    viewTick: readonly(viewTick),
    colorMode: readonly(colorMode),
    exaggeration: readonly(exaggeration),
    showWater: readonly(showWater),
    heightRange: readonly(heightRange),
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
    setCorrectionShade,
    setColorMode,
    setExaggeration,
    setShowWater,
  }
}
