// Ver3 UI: the last Preview (ADR 0008). Modify and Download read only this snapshot and its data; editing the
// area on the Map tab does nothing until Preview is pressed again.
// Skeleton: the area being edited still comes from the Ver2 map settings (the map and its handles are Ver2's).

import { buildBathymetry, buildProxy, buildSeabedDetail, buildWater, cancelProxy, type BathymetryResult, type ProxyProgress, type ProxyResult, type WaterResult } from '~/core/fetchClient'
import { applySeabedDetail, seabedDetailNeed, seabedDetailOnGrid, type SeabedDetailFields, type SeabedDetailNeed } from '~/core/water/seabedDetail'
import { proxyPaddingMeters } from '~/core/proxy/padding'
import type { GbsParams } from '~/core/proxy/gbs'
import type { WaterwayClass } from '~/core/water/rasterize'
import type { AvailableSourceId } from '~/core/sources/definitions'
import type { TerrainView, ViewMode } from '~/core/preview/TerrainView'
import { bindStages, seabedDetailWeights, stagesOnPreviewStart, stagesOnProxy, stagesOnView, stagesOnWater, stagesRestoreRange, stagesSaveRange, type StagesRangeState } from './usePipelineStages'

/** Everything a Preview fixes: the area and the settings used for fetching */
export interface PreviewSnapshot {
  lng: number
  lat: number
  sizeKm: number
  angle: number
  outputResolution: number
  /** Ver2 map type of the area (preset); the CS2 playable variant counts as CS2 */
  gridType: GridType
  sampling: 'vertex' | 'cell-center'
  previewResolution: number
  sourceId: AvailableSourceId
  /** Fetch the seabed (MapTiler Ocean); off skips the request */
  bathymetry: boolean
  oversampling: GbsParams
  lineClasses: WaterwayClass[]
}

export type GridType = Exclude<MapType, 'cs2play'>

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
const proxyStatus = ref<LoadStatus>('idle')
const waterStatus = ref<LoadStatus>('idle')
const seabedStatus = ref<LoadStatus>('idle')
const progress = ref<ProxyProgress>()
const errorMessage = ref('')
/** Why the water / seabed layer failed (shown in the status bar) */
const waterError = ref('')
const seabedError = ref('')
const viewMode = ref<ViewMode>('3d')
/** Bumped on every frame the viewer draws: overlays in screen coordinates (depth points) follow the camera with it */
const viewTick = ref(0)
/** The viewer exists (it is made with the first terrain of a Preview): until then the stage has nothing to show */
const hasView = ref(false)
export type ColorMode = 'grayscale' | 'hypsometric'
/** Display only (the output is not changed): colors of the heights and the vertical exaggeration of 3D */
const colorMode = ref<ColorMode>('grayscale')
const exaggeration = ref(1)
/** Water surface shown (the view controls); display only, the water stages still shape the heights */
const showWater = ref(true)
/** Range of the height exaggeration slider */
export const EXAGGERATION = { min: 1, max: 10, step: 0.5 } as const
const HEIGHT_RANGE_DELAY_MS = 300
/** Lowest / highest final height inside the area of the last Preview (header of the preview tabs) */
const heightRange = shallowRef<{ min: number, max: number }>()
let rangeTimer: ReturnType<typeof setTimeout> | undefined
/** Read the range back a moment after the last change (a full-grid GPU read-back) */
const scheduleHeightRange = () => {
  clearTimeout(rangeTimer)
  rangeTimer = setTimeout(() => {
    try {
      heightRange.value = view?.finalHeightRange() ?? undefined
    } catch {
      heightRange.value = undefined
    }
  }, HEIGHT_RANGE_DELAY_MS)
}
let colorPresets: typeof import('~/core/preview/TerrainView').COLOR_PRESETS | undefined
/** The correction editing screen is open: the water is shaded by the correction */
let correctionShade = false

// Large arrays stay out of Vue's reactivity
let proxy: ProxyResult | undefined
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
let view: TerrainView | undefined
let container: HTMLElement | undefined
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
  proxy: ProxyResult | undefined
  water: WaterResult | undefined
  seabed: BathymetryResult | undefined
  seabedDetail: SeabedDetailFields
  stages: StagesRangeState
} | undefined
/** The status bar's states before the run, put back when it is cancelled (a failure keeps its error) */
let statusBefore: {
  proxy: LoadStatus
  water: LoadStatus
  seabed: LoadStatus
  error: string
  waterError: string
  seabedError: string
} | undefined
// Nuxt composables taken in setup (usePreviewSession), not in click handlers
let mapbox: ReturnType<typeof useMapbox> | undefined
let appSettings: ReturnType<typeof useAppSettings> | undefined

/** Water layers of the proxy's grid, or undefined */
const waterOfProxy = () => (proxy && water && water.grid.side === proxy.grid.side ? water : undefined)

// The Modify tab's stage settings reach the viewer through these
bindStages({
  view: () => view,
  grid: () => proxy?.grid,
  waterMask: () => waterOfProxy()?.mask ?? null,
})

const settings = () => mapbox!.value.settings
const toGridType = (t: MapType): GridType => t === 'cs2play' ? 'cs2' : t

const isCancelled = (e: unknown) => (e as Error).name === 'CancelledError'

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

/** The area being edited (Ver2 settings for now) as a snapshot */
const takeSnapshot = (): PreviewSnapshot => {
  const s = settings()
  const gridType = toGridType(s.gridInfo)
  return {
    lng: s.lng,
    lat: s.lat,
    sizeKm: s.size,
    angle: s.angle,
    outputResolution: s.resolution,
    gridType,
    sampling: samplingOf(s),
    // Settings tab (ADR 0015 §5; default phones and tablets 1024, desktop 2048)
    previewResolution: appSettings!.previewResolution.value,
    // Map tab inputs, kept in the Ver2 settings keys of the same meaning (useMapbox / actualSeafloor)
    sourceId: s.useMapbox ? 'mapbox' : 'maptiler',
    bathymetry: s.actualSeafloor,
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
  paddingMeters: proxyPaddingMeters(),
})

/** Land colors of the color mode (grayscale fixed, the color mode from Settings > Display) and the water color */
const applyColors = () => {
  if (!view || !colorPresets || !appSettings) return
  const d = appSettings.display
  if (colorMode.value === 'grayscale') view.setColorStops(colorPresets.grayscale)
  else view.setColorStops(d.landStops.map(s => [s.at / 100, s.color] as const), true)
  view.setWaterColor(d.waterColor, d.waterOpacity / 100)
}
let colorsWatched = false

/** The viewer is created on the first result (Three.js is loaded only then, ADR 0008); `wanted` is asked again after
 * the load, so a run cancelled meanwhile does not leave an empty viewer */
const ensureView = async (wanted: () => boolean = () => true) => {
  if (view || !container) return view
  const mod = await import('~/core/preview/TerrainView')
  if (view || !container || !wanted()) return view
  view = new mod.TerrainView(container)
  hasView.value = true
  view.setMode(viewMode.value)
  view.onRender = () => { viewTick.value++ }
  view.onHeightsChange = scheduleHeightRange
  view.setCorrectionShade(correctionShade)
  colorPresets = mod.COLOR_PRESETS
  applyColors()
  view.setExaggeration(exaggeration.value)
  stagesOnView()
  return view
}

const showProxy = async (r: ProxyResult, id: number) => {
  const v = await ensureView(() => id === run)
  if (!v || id !== run) return
  proxy = r
  v.setProxy(r.grid, r.data)
  stagesOnProxy()
  applyWater()
  applySeabed()
}

/** Clear the water and the seabed layers of the viewer (a new grid is coming) */
const clearLayers = () => {
  view?.clearWater()
  view?.setBathymetry(1, null)
  view?.setUseBathymetry(false)
}

/**
 * A terrain of the running Preview (interim or final): the first one replaces what the viewer shows. What was shown is
 * kept to put back, the depth points move to the new range (and are kept too), and the water / seabed that came early
 * join it
 */
const showRunProxy = async (r: ProxyResult, id: number, p: PreviewSnapshot) => {
  if (shownRun !== id) {
    backup = {
      run: shownRun,
      snapshot: shownSnapshot.value,
      proxy,
      water,
      seabed,
      seabedDetail,
      stages: stagesSaveRange(),
    }
    stagesOnPreviewStart({ lng: p.lng, lat: p.lat, sizeKm: p.sizeKm, angle: p.angle })
    // No terrain until showProxy sets this run's: the new water / seabed never meet the last terrain meanwhile
    proxy = undefined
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
  await showProxy(r, id)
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
  proxy = b.proxy
  water = b.water
  seabed = b.seabed
  seabedDetail = b.seabedDetail
  seabedDetailPending = { gullies: false, noise: false }
  seabedShown = undefined
  clearLayers()
  if (!proxy) {
    // A first Preview: nothing to go back to, the stage shows its notice again
    view?.dispose()
    view = undefined
    hasView.value = false
    heightRange.value = undefined
    return
  }
  view?.setProxy(proxy.grid, proxy.data)
  stagesOnProxy()
  applyWater()
  applySeabed()
}

/** Water layers need the proxy of the same grid */
const applyWater = () => {
  const w = waterOfProxy()
  if (!view || !w) return
  view.setWater(w.grid.side, w)
  view.setWaterDisplay(showWater.value, false)
  stagesOnWater()
}

const applySeabed = () => {
  if (!view || !proxy || !seabed || seabed.grid.side !== proxy.grid.side) return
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
  const s = settings()
  const settle = () => {
    if (need.gullies) seabedDetailPending.gullies = false
    if (need.noise) seabedDetailPending.noise = false
  }
  if (need.gullies) seabedDetailPending.gullies = true
  if (need.noise) seabedDetailPending.noise = true
  buildSeabedDetail({ area: { lng: p.lng, lat: p.lat, sizeKm: p.sizeKm, angle: p.angle }, keys: { maptiler: s.accessTokenMT, mapbox: s.accessToken }, need })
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
    proxy: proxyStatus.value,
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
  proxyStatus.value = 'fetching'
  waterStatus.value = 'fetching'
  seabedStatus.value = p.bathymetry ? 'fetching' : 'idle'

  const s = settings()
  const keys = { maptiler: s.accessTokenMT, mapbox: s.accessToken }
  const grid = gridInput(p)

  // The proxy first: buildProxy cancels every request already in flight (a new area), so the water and the seabed
  // must be asked after it, or they are cancelled
  const proxyPromise = buildProxy(
    { grid, sourceId: p.sourceId, keys, oversampling: p.oversampling },
    (pr) => {
      if (id === run) progress.value = pr
    },
    (interim) => {
      if (id !== run) return
      proxyStatus.value = 'interim'
      void showRunProxy(interim, id, p)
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
    const r = await proxyPromise
    if (id !== run) return
    await showRunProxy(r, id, p)
    if (id !== run) return
    // Came to the end: this is now the last Preview
    snapshot.value = p
    runSnapshot.value = undefined
    backup = undefined
    proxyStatus.value = 'ready'
  } catch (e) {
    if (id !== run) return
    if (isCancelled(e)) {
      cancel()
      return
    }
    // Failed: the last Preview comes back on the stage; the status bar keeps this error
    putBack()
    const before = statusBefore
    proxyStatus.value = 'error'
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
  void cancelProxy()
  putBack()
  const before = statusBefore
  statusBefore = undefined
  progress.value = undefined
  proxyStatus.value = before?.proxy ?? 'idle'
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
  mapbox ??= useMapbox()
  appSettings ??= useAppSettings()
  if (!colorsWatched) {
    colorsWatched = true
    // Detached: lives with the module, not with the first component that called this
    effectScope(true).run(() => watch(() => appSettings!.display, applyColors, { deep: true }))
  }
  const busy = computed(() => proxyStatus.value === 'fetching' || proxyStatus.value === 'interim')
  /** What was changed since the last Preview (the area, the source, Bathymetry, or the fetch settings of the Settings
   * tab): Modify and Download still show the last one */
  const changes = computed(() => {
    if (!snapshot.value) return []
    const s = settings()
    return changesBetween(snapshot.value, { ...snapshot.value, lng: s.lng, lat: s.lat, sizeKm: s.size, angle: s.angle, outputResolution: s.resolution, gridType: toGridType(s.gridInfo), sampling: samplingOf(s), sourceId: s.useMapbox ? 'mapbox' : 'maptiler', bathymetry: s.actualSeafloor, previewResolution: appSettings!.previewResolution.value, oversampling: { ...appSettings!.oversampling } })
  })
  const previewOutdated = computed(() => changes.value.length > 0)
  /** "Area and oversampling changed since the last preview" (empty when nothing changed) */
  const changesText = computed(() => previewOutdated.value ? `${listChanges(changes.value)} changed since the last preview` : '')

  /** Called by the preview stage with its element; the viewer lives as long as the element */
  const attach = (el: HTMLElement) => {
    container = el
  }
  const detach = () => {
    view?.dispose()
    view = undefined
    hasView.value = false
    container = undefined
  }

  const setViewMode = (m: ViewMode) => {
    viewMode.value = m
    view?.setMode(m)
  }
  /** The reset button: the camera eases back */
  const resetCamera = () => view?.resetCamera(true)
  /** 2D view: normalized area coordinates (x right, y down, 0..1) <-> CSS pixels in the stage */
  const setColorMode = (m: ColorMode) => {
    colorMode.value = m
    applyColors()
  }
  const setExaggeration = (v: number) => {
    const x = Math.min(Math.max(Math.round(v / EXAGGERATION.step) * EXAGGERATION.step, EXAGGERATION.min), EXAGGERATION.max)
    exaggeration.value = x
    view?.setExaggeration(x)
  }
  const setShowWater = (on: boolean) => {
    showWater.value = on
    view?.setWaterDisplay(on, false)
  }
  const setCorrectionShade = (on: boolean) => {
    correctionShade = on
    view?.setCorrectionShade(on)
  }
  const toScreen = (x: number, y: number) => view?.normalizedToScreen(x, y)
  const toNormalized = (px: number, py: number) => view?.screenToNormalized(px, py)

  return {
    snapshot: readonly(snapshot),
    shownSnapshot: readonly(shownSnapshot),
    runSnapshot: readonly(runSnapshot),
    proxyStatus: readonly(proxyStatus),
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
    /** A Preview came to the end and none runs: the stage shows its terrain, so the downloads can be made of it */
    previewDone: computed(() => !!snapshot.value && !busy.value),
    hasView: readonly(hasView),
    changes,
    previewOutdated,
    changesText,
    start,
    cancel,
    attach,
    detach,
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
