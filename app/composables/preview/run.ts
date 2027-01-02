// Running a Preview (ADR 0008): start, cancel, and putting the last one back when a run does not finish. A Preview
// replaces the last one only once it comes to the end (user decision 2026-12-10).

import { buildBathymetry, buildLandCover, buildPreviewDem, buildWater, cancelFetch } from '~/core/clients/fetchClient'
import { previewPaddingMeters } from '~/core/grid/padding'
import { isCancelled } from '~/core/fetch/scheduler'
import { stagesOnPreviewStart, stagesOnSettled, stagesOnView, stagesRestoreRange, stagesSaveRange } from '../usePipelineStages'
import { demStatus, errorMessage, layerTiles, LINE_CLASSES, progress, runIds, runSnapshot, seabedError, seabedStatus, sessionSettings, shownSnapshot, snapshot, waterError, waterStatus } from './state'
import { water as waterOptions } from '../pipeline/state'
import { dropNextLayers, receiveLandCover, receiveSeabed, receiveWater, restoreLayers, saveLayers, setLayersDem, startRunLayers } from './layers'
import { disposeView, ensureView } from './view'
import { clearHeightRange, clearLandShares, clearPickedPoint, setupDisplay } from './display'
import { bathymetrySourceOf, getSource, getWaterSource, usableBathymetry, usableDemSource, usableWaterSource } from '~/core/sources/definitions'
import { describe } from './describe'
import { historyEntryOf } from './history'
import { clearUnexpectedError } from '~/composables/useUnexpectedError'
import type { PreviewDemResult } from '~/types/fetch'
import type { LoadStatus, PreviewSnapshot, SavedLayers } from '~/types/preview'
import type { StagesRangeState } from '~/types/water'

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

// The erosion is computed once per Preview, when both its terrain and its water are final (the water may come last, or
// fail). A failed run counts too: the last Preview was put back. Detached: lives with the module
effectScope(true).run(() => watch(
  () => (demStatus.value === 'ready' || demStatus.value === 'error') && waterStatus.value !== 'fetching',
  (settled) => {
    if (settled) stagesOnSettled()
  },
))

/** The area being edited as a snapshot */
const takeSnapshot = (): PreviewSnapshot => {
  const s = useArea()
  const keys = useApiKeys()
  return {
    lng: s.lng,
    lat: s.lat,
    sizeKm: s.sizeKm,
    heightKm: areaHeightKm(s),
    angle: s.angle,
    outputResolution: s.resolution,
    outputResolutionH: areaResolutionH(s),
    gridType: s.preset,
    sampling: samplingOf(s),
    // Settings tab (ADR 0015 §5; default phones and tablets 1024, desktop 2048)
    previewResolution: sessionSettings.app!.previewResolution.value,
    // Map tab inputs
    // A source whose key is missing gives way, as the Map tab shows (usableDemSource)
    sourceId: usableDemSource(s.demSource, keys),
    waterSource: usableWaterSource(s.waterSource, keys),
    waterDetail: s.waterDetail,
    bathymetry: usableBathymetry(s.bathymetry, keys),
    upsampling: upsamplingOf(s, sessionSettings.app!.gbs),
    interpolation: s.interpolation,
    lineClasses: [...LINE_CLASSES],
  }
}

const gridInput = (p: PreviewSnapshot) => ({
  lng: p.lng,
  lat: p.lat,
  sizeKm: p.sizeKm,
  angle: p.angle,
  outputResolution: p.outputResolution,
  outputResolutionH: p.outputResolutionH,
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
    stagesOnPreviewStart({ lng: p.lng, lat: p.lat, sizeKm: p.sizeKm, heightKm: p.heightKm, angle: p.angle })
    startRunLayers()
    clearLandShares()
    clearPickedPoint()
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

/** A layer still loading when a new Preview starts is cancelled with it: put back, it must not show as loading */
const settledStatus = (s: LoadStatus): LoadStatus => s === 'fetching' ? 'idle' : s

export const start = async () => {
  const id = ++runIds.run
  const p = takeSnapshot()
  const history = historyEntryOf()
  runSnapshot.value = p
  dropNextLayers()
  backup = undefined
  statusBefore = {
    dem: demStatus.value,
    water: settledStatus(waterStatus.value),
    seabed: settledStatus(seabedStatus.value),
    error: errorMessage.value,
    waterError: waterError.value,
    seabedError: seabedError.value,
  }
  errorMessage.value = ''
  waterError.value = ''
  seabedError.value = ''
  clearUnexpectedError()
  progress.value = undefined
  layerTiles.value = {}
  demStatus.value = 'fetching'
  waterStatus.value = 'fetching'
  const bathymetrySource = bathymetrySourceOf(p.bathymetry)
  seabedStatus.value = bathymetrySource ? 'fetching' : 'idle'

  const apiKeys = useApiKeys()
  const keys = { maptiler: apiKeys.maptiler, mapbox: apiKeys.mapbox }
  const grid = gridInput(p)

  // The DEM first: buildPreviewDem cancels every request already in flight (a new area), so the water and the seabed
  // must be asked after it, or they are cancelled
  const demPromise = buildPreviewDem(
    { grid, sourceId: p.sourceId, water: { source: p.waterSource, detail: p.waterDetail }, keys, upsampling: p.upsampling, interpolation: p.interpolation, cs2: p.gridType === 'cs2' },
    (pr) => {
      if (id === runIds.run) progress.value = pr
    },
    (interim) => {
      if (id !== runIds.run) return
      demStatus.value = 'interim'
      void showRunDem(interim, id, p)
    },
  )
  // Water polygons from their own source, whatever the terrain source (ADR 0005, ADR 0023). Before this run's terrain is
  // shown they wait for it (receiveWater)
  const waterLabel = getWaterSource(p.waterSource).label
  buildWater({ grid, source: p.waterSource, detail: p.waterDetail, keys, lineClasses: p.lineClasses, level: { thinWater: waterOptions.thinWater, waterLines: waterOptions.waterLines, lineWidth: waterOptions.lineWidth } }, (c) => {
    if (id === runIds.run) layerTiles.value.water = c
  })
    .then((w) => {
      if (id !== runIds.run) return
      waterStatus.value = 'ready'
      receiveWater(w, runIds.shown === id)
      history.waterDone()
    })
    .catch((e: unknown) => {
      if (id !== runIds.run) return
      waterStatus.value = isCancelled(e) ? 'idle' : 'error'
      if (!isCancelled(e)) waterError.value = describe(e, waterLabel, 'Water')
    })
  // Seabed from Mapzen or MapTiler Ocean (ADR 0006, ADR 0023), unless Bathymetry is None
  if (bathymetrySource) {
    const label = getSource(bathymetrySource).label
    buildBathymetry({ grid, source: bathymetrySource, keys }, (c) => {
      if (id === runIds.run) layerTiles.value.seabed = c
    })
      .then((b) => {
        if (id !== runIds.run) return
        seabedStatus.value = 'ready'
        receiveSeabed(b, runIds.shown === id)
      })
      .catch((e: unknown) => {
        if (id !== runIds.run) return
        seabedStatus.value = isCancelled(e) ? 'idle' : 'error'
        if (!isCancelled(e)) seabedError.value = describe(e, label, 'Seabed')
      })
  }

  // Land cover from ESA WorldCover for the realistic colors. Without it the land stays grass: no status, only a warning
  buildLandCover({ grid })
    .then((c) => {
      if (id === runIds.run) receiveLandCover(c, runIds.shown === id)
    })
    .catch((e: unknown) => {
      if (id === runIds.run && !isCancelled(e)) console.warn('Land cover:', e instanceof Error ? e.message : e)
    })

  try {
    const r = await demPromise
    if (id !== runIds.run) return
    await showRunDem(r, id, p)
    if (id !== runIds.run) return
    // Came to the end: this is now the last Preview, with the zoom ceilings for the texts of its DL
    snapshot.value = {
      ...p,
      zoomCaps: r.zoomCaps,
      zoom: { effective: r.stats.effectiveZoom, fetched: r.stats.zoom, reached: r.stats.reachedZoom, download: r.downloadZoom },
    }
    runSnapshot.value = undefined
    backup = undefined
    demStatus.value = 'ready'
    history.terrainDone()
  } catch (e) {
    if (id !== runIds.run) return
    if (isCancelled(e)) {
      cancel()
      return
    }
    // Failed: the water and the seabed of this run are stopped (their results would not be shown, and their statuses
    // would overwrite the ones put back), the last Preview comes back on the stage; the status bar keeps this error
    runIds.run++
    void cancelFetch()
    putBack()
    const before = statusBefore
    demStatus.value = 'error'
    const source = getSource(p.sourceId)
    errorMessage.value = describe(e, source.label, undefined, source.auth === 'none')
    waterStatus.value = before?.water ?? 'idle'
    seabedStatus.value = before?.seabed ?? 'idle'
    waterError.value = ''
    seabedError.value = ''
  }
}

/** Cancel the running Preview: everything goes back to the last one (the stage, the points and the status bar) */
export const cancel = () => {
  if (!runSnapshot.value) return
  runIds.run++
  void cancelFetch()
  putBack()
  const before = statusBefore
  statusBefore = undefined
  progress.value = undefined
  layerTiles.value = {}
  demStatus.value = before?.dem ?? 'idle'
  waterStatus.value = before?.water ?? 'idle'
  seabedStatus.value = before?.seabed ?? 'idle'
  errorMessage.value = before?.error ?? ''
  waterError.value = before?.waterError ?? ''
  seabedError.value = before?.seabedError ?? ''
}
