// The last Preview (ADR 0008). Modify and Download read only this snapshot and its data; editing the
// area on the Map tab does nothing until Preview is pressed again.
// The area being edited comes from useArea. The viewer is held by preview/view.ts, its display by preview/display.ts.

import { buildBathymetry, buildPreviewDem, buildSeabedDetail, buildWater, cancelFetch, type BathymetryResult, type PreviewDemProgress, type PreviewDemResult, type WaterResult } from '~/core/clients/fetchClient'
import { applySeabedDetail, seabedDetailNeed, seabedDetailOnGrid, type SeabedDetailFields, type SeabedDetailNeed } from '~/core/water/seabedDetail'
import { previewPaddingMeters } from '~/core/grid/padding'
import type { GbsParams } from '~/core/grid/gbs'
import type { WaterwayClass } from '~/core/water/rasterize'
import type { AvailableSourceId } from '~/core/sources/definitions'
import { bindStages, seabedDetailWeights, stagesOnPreviewStart, stagesOnDem, stagesOnView, stagesOnWater, stagesRestoreRange, stagesSaveRange, type StagesRangeState } from './usePipelineStages'
import { isCancelled } from '~/core/fetch/scheduler'
import { attachView, detachView, disposeView, ensureView, getView, hasView } from './preview/view'
import { bindDisplaySettings, clearHeightRange, colorMode, exaggeration, heightRange, resetCamera, setColorMode, setCorrectionShade, setExaggeration, setShowWater, setupDisplay, setViewMode, showWater, toNormalized, toScreen, viewMode, viewTick } from './preview/display'

export { EXAGGERATION } from './preview/display'

/** Everything a Preview fixes: the area and the settings used for fetching */
export interface PreviewSnapshot {
  lng: number
  lat: number
  sizeKm: number
  angle: number
  outputResolution: number
  /** Map type of the area (preset); the CS2 playable variant counts as CS2 */
  gridType: MapType
  sampling: 'vertex' | 'cell-center'
  previewResolution: number
  sourceId: AvailableSourceId
  /** Fetch the seabed (MapTiler Ocean); off skips the request */
  bathymetry: boolean
  oversampling: GbsParams
  lineClasses: WaterwayClass[]
}

export type LoadStatus = 'idle' | 'fetching' | 'interim' | 'ready' | 'error'

// Fixed for now; these move to the Settings tab
const LINE_CLASSES: WaterwayClass[] = ['river', 'canal', 'stream']

// A Preview replaces the last one only once it comes to the end (user decision 2026-12-10): cancelled or failed, the
// last one stays, on the stage too. Three snapshots:
// - snapshot: the last Preview that came to the end; downloads and "changed since the last preview" go by it
// - shownSnapshot: the one whose data is in the viewer (the running one once its first terrain is shown)
// - runSnapshot: the one being fetched
const snapshot = shallowRef<PreviewSnapshot>()
const shownSnapshot = shallowRef<PreviewSnapshot>()
const runSnapshot = shallowRef<PreviewSnapshot>()
const demStatus = ref<LoadStatus>('idle')
const waterStatus = ref<LoadStatus>('idle')
const seabedStatus = ref<LoadStatus>('idle')
const progress = ref<PreviewDemProgress>()
const errorMessage = ref('')
/** Why the water / seabed layer failed (shown in the status bar) */
const waterError = ref('')
const seabedError = ref('')

// Large arrays stay out of Vue's reactivity
let dem: PreviewDemResult | undefined
let water: WaterResult | undefined
let seabed: BathymetryResult | undefined
/**
 * Seabed detail fields on the seabed's grid (unit weights). Each is built when first needed in this Preview (Gullies
 * or Noise other than None) and kept; `pending` marks the ones asked for
 */
const noDetail = (): SeabedDetailFields => ({ gullies: null, noise: null })
let seabedDetail = noDetail()
let seabedDetailPending: SeabedDetailNeed = { gullies: false, noise: false }
/** The seabed with the detail, rewritten when the strength changes */
let seabedShown: Float32Array | undefined
/** Bumped by every run: results of an older run are dropped */
let run = 0
/** The run whose data is in the viewer (0: none) */
let shownRun = 0
/** Water and seabed of the running Preview that came before its terrain was shown: kept for it, not shown on the
 * terrain of the last one */
let nextWater: WaterResult | undefined
let nextSeabed: BathymetryResult | undefined
/** What the viewer showed before the running Preview's terrain replaced it, to put back if that one does not finish */
let backup: {
  run: number
  snapshot: PreviewSnapshot | undefined
  dem: PreviewDemResult | undefined
  water: WaterResult | undefined
  seabed: BathymetryResult | undefined
  seabedDetail: SeabedDetailFields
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
// Nuxt composables taken in setup (usePreviewSession), not in click handlers
let appSettings: ReturnType<typeof useAppSettings> | undefined

/** Water layers of the preview DEM's grid, or undefined */
const waterOfDem = () => (dem && water && water.grid.side === dem.grid.side ? water : undefined)

// The Modify tab's stage settings reach the viewer through these
bindStages({
  view: getView,
  grid: () => dem?.grid,
  waterMask: () => waterOfDem()?.mask ?? null,
})

/**
 * User-facing text for a failed Preview step, short enough for the one-line status bar (the full text is its
 * tooltip): what went wrong and what to do. `part` names the step for the water and the seabed (the terrain is
 * already named by "Preview failed"); `service` is who answered the requests
 */
const describe = (e: unknown, service: string, part?: string) => {
  const m = (e as Error).message ?? String(e)
  const prefix = part ? `${part}: ` : ''
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid key/i.test(m)) return `${prefix}${service} refused the API key. Check it in Settings.`
  if (/maximum texture size/i.test(m)) return 'Preview resolution too high for this device. Lower it in Settings.'
  if (/float textures/i.test(m)) return m
  if (/memory|allocation/i.test(m)) return `${prefix}Not enough memory. Lower the preview resolution in Settings.`
  if (/no elevation data|failed to fetch|network|timed? ?out|\b(429|5\d\d)\b/i.test(m)) return `${prefix}No data from ${service}. Check the connection and press Preview again.`
  return `${prefix}${m}`
}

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
    previewResolution: appSettings!.previewResolution.value,
    // Map tab inputs
    sourceId: s.demSource,
    bathymetry: s.bathymetry,
    oversampling: { ...appSettings!.oversampling },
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
  const v = await ensureView(() => id === run, (v) => {
    setupDisplay(v)
    stagesOnView()
  })
  if (!v || id !== run) return
  dem = r
  v.setDem(r.grid, r.data)
  stagesOnDem()
  applyWater()
  applySeabed()
}

/** Clear the water and the seabed layers of the viewer (a new grid is coming) */
const clearLayers = () => {
  const view = getView()
  view?.clearWater()
  view?.setBathymetry(1, null)
  view?.setUseBathymetry(false)
}

/**
 * A terrain of the running Preview (interim or final): the first one replaces what the viewer shows. What was shown is
 * kept to put back, the depth points move to the new range (and are kept too), and the water / seabed that came early
 * join it
 */
const showRunDem = async (r: PreviewDemResult, id: number, p: PreviewSnapshot) => {
  if (shownRun !== id) {
    backup = {
      run: shownRun,
      snapshot: shownSnapshot.value,
      dem,
      water,
      seabed,
      seabedDetail,
      stages: stagesSaveRange(),
    }
    stagesOnPreviewStart({ lng: p.lng, lat: p.lat, sizeKm: p.sizeKm, angle: p.angle })
    // No terrain until showDem sets this run's: the new water / seabed never meet the last terrain meanwhile
    dem = undefined
    water = nextWater
    seabed = nextSeabed
    nextWater = nextSeabed = undefined
    seabedDetail = noDetail()
    seabedDetailPending = { gullies: false, noise: false }
    seabedShown = undefined
    clearLayers()
    shownSnapshot.value = p
    shownRun = id
  }
  await showDem(r, id)
}

/** The running Preview did not finish: the viewer goes back to what it showed before (or to nothing on a first one) */
const putBack = () => {
  nextWater = nextSeabed = undefined
  runSnapshot.value = undefined
  const b = backup
  backup = undefined
  if (!b) return // its terrain was never shown: the viewer still shows the last Preview
  stagesRestoreRange(b.stages)
  shownSnapshot.value = b.snapshot
  shownRun = b.run
  dem = b.dem
  water = b.water
  seabed = b.seabed
  seabedDetail = b.seabedDetail
  seabedDetailPending = { gullies: false, noise: false }
  seabedShown = undefined
  clearLayers()
  if (!dem) {
    // A first Preview: nothing to go back to, the viewport shows its notice again
    disposeView()
    clearHeightRange()
    return
  }
  getView()?.setDem(dem.grid, dem.data)
  stagesOnDem()
  applyWater()
  applySeabed()
}

/** Water layers need the preview DEM of the same grid */
const applyWater = () => {
  const view = getView()
  const w = waterOfDem()
  if (!view || !w) return
  view.setWater(w.grid.side, w)
  view.setWaterDisplay(showWater.value, false)
  stagesOnWater()
}

const applySeabed = () => {
  const view = getView()
  if (!view || !dem || !seabed || seabed.grid.side !== dem.grid.side) return
  const weights = seabedDetailWeights.value
  const need = seabedDetailNeed(weights)
  const missing = {
    gullies: need.gullies && !seabedDetail.gullies && !seabedDetailPending.gullies,
    noise: need.noise && !seabedDetail.noise && !seabedDetailPending.noise,
  }
  if (missing.gullies || missing.noise) requestSeabedDetail(missing)
  const ready = (need.gullies && seabedDetail.gullies) || (need.noise && seabedDetail.noise)
  const data = ready
    ? (seabedShown = applySeabedDetail(seabed.data, seabedDetail, weights, seabedShown?.length === seabed.data.length ? seabedShown : undefined))
    : seabed.data
  view.setBathymetry(seabed.grid.side, data)
  view.setUseBathymetry(true)
}

/** Seabed detail (ADR 0006 §2): built in the worker over the map range, then upsampled to the seabed's grid */
const requestSeabedDetail = (need: SeabedDetailNeed) => {
  const p = shownSnapshot.value
  if (!seabed || !p) return
  const id = run
  const grid = seabed.grid
  const keys = useApiKeys()
  const settle = () => {
    if (need.gullies) seabedDetailPending.gullies = false
    if (need.noise) seabedDetailPending.noise = false
  }
  if (need.gullies) seabedDetailPending.gullies = true
  if (need.noise) seabedDetailPending.noise = true
  buildSeabedDetail({ area: { lng: p.lng, lat: p.lat, sizeKm: p.sizeKm, angle: p.angle }, keys: { maptiler: keys.maptiler, mapbox: keys.mapbox }, need })
    .then((r) => {
      if (id !== run) return
      settle()
      const f = seabedDetailOnGrid(r.fields, r.size, grid)
      seabedDetail = { gullies: f.gullies ?? seabedDetail.gullies, noise: f.noise ?? seabedDetail.noise }
      applySeabed()
    })
    .catch((e: unknown) => {
      if (id !== run) return
      settle()
      if (!isCancelled(e)) seabedError.value = describe(e, 'MapTiler', 'Seabed detail')
    })
}
watch(seabedDetailWeights, () => applySeabed())

const start = async () => {
  const id = ++run
  const p = takeSnapshot()
  runSnapshot.value = p
  nextWater = nextSeabed = undefined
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
      if (id === run) progress.value = pr
    },
    (interim) => {
      if (id !== run) return
      demStatus.value = 'interim'
      void showRunDem(interim, id, p)
    },
  )
  // Water polygons come from MapTiler regardless of the terrain source (ADR 0005). Before this run's terrain is shown
  // they wait for it (nextWater)
  buildWater({ grid, keys, lineClasses: p.lineClasses })
    .then((w) => {
      if (id !== run) return
      waterStatus.value = 'ready'
      if (shownRun !== id) {
        nextWater = w
        return
      }
      water = w
      applyWater()
    })
    .catch((e: unknown) => {
      if (id !== run) return
      waterStatus.value = isCancelled(e) ? 'idle' : 'error'
      if (!isCancelled(e)) waterError.value = describe(e, 'MapTiler', 'Water')
    })
  // Seabed from MapTiler Ocean (ADR 0006), only when Bathymetry is on
  if (p.bathymetry) {
    buildBathymetry({ grid, keys })
      .then((b) => {
        if (id !== run) return
        seabedStatus.value = 'ready'
        if (shownRun !== id) {
          nextSeabed = b
          return
        }
        seabed = b
        applySeabed()
      })
      .catch((e: unknown) => {
        if (id !== run) return
        seabedStatus.value = isCancelled(e) ? 'idle' : 'error'
        if (!isCancelled(e)) seabedError.value = describe(e, 'MapTiler', 'Seabed')
      })
  }

  try {
    const r = await demPromise
    if (id !== run) return
    await showRunDem(r, id, p)
    if (id !== run) return
    // Came to the end: this is now the last Preview
    snapshot.value = p
    runSnapshot.value = undefined
    backup = undefined
    demStatus.value = 'ready'
  } catch (e) {
    if (id !== run) return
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
  run++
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

/** What differs between the last Preview and the current settings, in the order of the panels (Map tab, then Settings) */
const changesBetween = (a: PreviewSnapshot, b: PreviewSnapshot) => {
  const changes: string[] = []
  if (a.lng !== b.lng || a.lat !== b.lat || a.sizeKm !== b.sizeKm || a.angle !== b.angle
    || a.outputResolution !== b.outputResolution || a.gridType !== b.gridType || a.sampling !== b.sampling) changes.push('area')
  if (a.sourceId !== b.sourceId) changes.push('terrain source')
  if (a.bathymetry !== b.bathymetry) changes.push('bathymetry')
  if (a.previewResolution !== b.previewResolution) changes.push('preview resolution')
  if (JSON.stringify(a.oversampling) !== JSON.stringify(b.oversampling)) changes.push('oversampling')
  return changes
}

/** "Area", "Area and oversampling", "Area, bathymetry and oversampling" */
const listChanges = (changes: string[]) => {
  const text = changes.length > 1 ? `${changes.slice(0, -1).join(', ')} and ${changes.at(-1)}` : changes[0] ?? ''
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export const usePreviewSession = () => {
  const settings = appSettings ??= useAppSettings()
  bindDisplaySettings(() => settings.display)
  const busy = computed(() => demStatus.value === 'fetching' || demStatus.value === 'interim')
  /** What was changed since the last Preview (the area, the source, Bathymetry, or the fetch settings of the Settings
   * tab): Modify and Download still show the last one */
  const changes = computed(() => {
    if (!snapshot.value) return []
    const s = useArea()
    return changesBetween(snapshot.value, { ...snapshot.value, lng: s.lng, lat: s.lat, sizeKm: s.sizeKm, angle: s.angle, outputResolution: s.resolution, gridType: s.preset, sampling: samplingOf(s), sourceId: s.demSource, bathymetry: s.bathymetry, previewResolution: appSettings!.previewResolution.value, oversampling: { ...appSettings!.oversampling } })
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
