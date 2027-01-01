// The heightmap download (ADR 0013, structure.md §2.5 / §3.4). The job is made when Download is pressed,
// from the last Preview (its area, source, Bathymetry and Upsampling), the Modify stages and the height conversion
// of the project, and stays fixed while it runs: changing Modify meanwhile does not change the running DL.
// idle → running (progress) → done (files) / error / cancelled.
// The files stay in OPFS until the next DL; each is saved with the save dialog, under the name `lng_lat_angle`
// (CS2: `_world` and `_playable`), user decision 2026-12-07. The dialog needs a click, so the result shows a Save
// button per file instead of opening it when the DL ends

import { cancelFetch, download } from '~/core/clients/fetchClient'
import { removeOutFile } from '~/core/dl/opfs'
import { dlStorageId } from '~/core/dl/tabStorage'
import { encodeFit } from '~/core/dl/encode'
import type { HeightConversion } from '~/types/area'
import { bathymetrySourceOf, getSource, getWaterSource } from '~/core/sources/definitions'
import { shownLevel, shownSeaLevel } from './preview/layers'
import { shownWaterOptions } from './pipeline/state'
import { isCancelled } from '~/core/fetch/scheduler'
import { clone } from '~/utils/clone'
import { estimateDownloadTiles } from '~/core/dl/estimate'
import { downloadZooms } from '~/core/dl/zoom'
import { checkKeylessQuota, describeQuotaRefusal, noteKeylessUsage, settleKeylessUsage } from '~/core/dl/keylessQuota'
import type { DownloadJob, DownloadProgress, DownloadResult, QuotaRefusal, HeightmapFormat } from '~/types/dl'
import type { TerrainZoom } from '~/types/grid'
import type { PreviewSnapshot } from '~/types/preview'


interface SavedFile {
  /** Output name from the DL: heightmap / worldmap */
  output: string
  /** Suggested file name */
  name: string
  /** Name of the file in OPFS (until the next DL) */
  stored: string
  file: File
  /** Saved with Save at least once: discarding it, or a new DL, loses nothing */
  saved?: boolean
}

const running = ref(false)
/** The running DL takes its water from OpenFreeMap: a map image from it waits (ADR 0023: at most 6 requests at a time) */
const usesOpenFreeMap = ref(false)
const progress = ref<DownloadProgress>()
const result = shallowRef<Omit<DownloadResult, 'files'> & { files: SavedFile[] }>()
const error = ref('')
/** Zooms the DL of a Preview really fetches, per output, once known (settleZoom may lower the expected ones) */
const settledZooms = shallowRef<{ of: object, zooms: Record<string, TerrainZoom> }>()

/** `139.76710_35.68120_15.00`: the center (5 decimals, about 1 m) and the rotation of the Preview */
export const baseFileName = (p: Pick<PreviewSnapshot, 'lng' | 'lat' | 'angle'>) =>
  `${p.lng.toFixed(5)}_${p.lat.toFixed(5)}_${p.angle.toFixed(2)}`

const meters = (v: number) => `${v.toFixed(1)} m`
/**
 * Heights that do not fit the 16-bit range with the project's height conversion (user decision 2026-12-07): what the
 * panel warns about, before the DL from the preview's final heights and after it from the DL's exact range
 */
export const heightFitWarnings = (hc: HeightConversion, range: { min: number, max: number } | undefined | null): string[] => {
  if (!range) return []
  const fit = encodeFit(hc, range.min, range.max)
  const out: string[] = []
  if (fit.over) out.push(`Heights above ${meters(fit.over.top)} are cut off (highest point ${meters(range.max)}). Lower the height scale, raise the elevation scale or use Normalize.`)
  if (fit.under) out.push(`Heights below the base level (${meters(fit.under.base)}) are written as 0 (lowest point ${meters(range.min)}). Lower the base level or turn on Adjust to min.`)
  return out
}

/** The output grid of a Preview's DL */
const gridOf = (p: Omit<PreviewSnapshot, 'lineClasses'>): DownloadJob['grid'] => ({
  lng: p.lng,
  lat: p.lat,
  sizeKm: p.sizeKm,
  angle: p.angle,
  outputResolution: p.outputResolution,
  outputResolutionH: p.outputResolutionH,
  previewResolution: p.previewResolution,
  sampling: p.sampling,
  paddingMeters: 0,
})

const suffixOf = (output: string, cs2: boolean) =>
  output === 'worldmap' ? '_world' : cs2 ? '_playable' : ''

/** Keeps the screen on during a DL (phones stop the page when the screen goes off) */
let wakeLock: { release: () => Promise<void> } | undefined
const holdScreen = async () => {
  try {
    wakeLock = await (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen')
  } catch {
    // Not allowed (background tab, battery saver): the DL runs anyway
  }
}
const releaseScreen = () => {
  void wakeLock?.release().catch(() => {})
  wakeLock = undefined
}

/** User-facing text for a DL over OpenFreeMap's hourly limit (the one source with a limit), with the way round it */
const describeRefusal = (r: QuotaRefusal, maptilerKey: boolean) =>
  describeQuotaRefusal(r, `${maptilerKey ? '' : 'add a MapTiler key in Settings and '}choose MapTiler as the water source`)

/** User-facing text for a failed DL */
const describe = (e: Error, keylessTerrain: boolean) => {
  const m = e.message
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid key/i.test(m)) {
    // A keyless terrain source (Mapterhorn): the refusal may be its own or MapTiler's (water, seabed)
    return keylessTerrain
      ? 'A data source refused the request. Check the MapTiler key in Settings, or try again later.'
      : 'The terrain source refused the API key. Check the keys in Settings.'
  }
  if (/memory|allocation|out of memory/i.test(m)) return 'Not enough memory for this download. Try a smaller resolution, or close other tabs.'
  return `Download failed: ${m}`
}

export const useDownloadSession = () => {
  const session = usePreviewSession()
  const st = usePipelineStages()
  const isMobileOrTablet = useMobileOrTablet()
  const app = useAppSettings()
  /** Output format, kept with the project */
  const format = toRef(useExportSettings().heightmap, 'format') as Ref<HeightmapFormat>

  /** Files of the result not saved yet: a new DL or leaving the page would lose them */
  const unsaved = computed(() => result.value?.files.filter(f => !f.saved) ?? [])

  // The last Preview came to the end (its terrain is the one shown), its water too (the sea level and the surface of the
  // fresh water come from it), and
  // nothing else runs
  const canStart = computed(() => !!session.snapshot.value && session.previewDone.value && session.waterStatus.value !== 'fetching' && !session.levelPending.value && !running.value)

  /** Terrain zooms of the last Preview's DL, per output: the expected ones, then those of the DL itself */
  const zooms = computed(() => {
    const p = session.snapshot.value
    if (!p) return []
    const settled = settledZooms.value?.of === p ? settledZooms.value.zooms : {}
    return downloadZooms({ grid: gridOf(p), sourceId: p.sourceId, zoomCaps: p.zoomCaps, upsampling: p.upsampling, cs2: p.gridType === 'cs2' })
      .map(z => ({ ...z, ...settled[z.output] }))
  })

  const start = async () => {
    const p = session.snapshot.value
    if (!p || running.value) return
    const keys = useApiKeys()
    const cs2 = p.gridType === 'cs2'
    const narrow = shownWaterOptions.value ?? st.water
    const job: DownloadJob = {
      grid: gridOf(p),
      sourceId: p.sourceId,
      ...(p.zoomCaps ? { zoomCaps: { ...p.zoomCaps } } : {}),
      keys: { maptiler: keys.maptiler, mapbox: keys.mapbox },
      waterSource: p.waterSource,
      waterDetail: p.waterDetail,
      lineClasses: [...p.lineClasses],
      // From the memory budget and the cores (the development panel keeps the manual values)
      maxChunk: 2048,
      parallel: 0,
      upsampling: clone(p.upsampling),
      interpolation: p.interpolation,
      effects: clone(st.effects),
      erosion: st.erosionActive.value ? clone(st.erosion) : null,
      // The water stages always run (ADR 0015 §1)
      water: {
        ...clone(st.waterStage),
        seaLevel: shownSeaLevel(),
        bathymetry: bathymetrySourceOf(p.bathymetry),
        // As shown: the settings its surface was made with
        thinWater: narrow.thinWater,
        waterLines: narrow.waterLines,
        lineWidth: narrow.lineWidth,
        level: shownLevel(),
        // Off with Bathymetry (user decision 2026-12-12)
        depthPoints: st.correction.enabled && p.bathymetry === 'none' ? clone(st.correction.points) : null,
        seabedDetail: { ...st.seabedDetailWeights.value },
      },
      format: format.value,
      pngCompression: app.download.pngCompression,
      encode: { ...useHeightConversion() },
      cs2,
      mobile: isMobileOrTablet(),
      storage: dlStorageId(),
      archiveCacheBytes: app.mapterhornCacheMb.value * 1024 ** 2,
    }
    // The hourly limit of OpenFreeMap (ADR 0023)
    const estimates = estimateDownloadTiles(job)
    const refusal = checkKeylessQuota(estimates)
    clearUnexpectedError()
    error.value = refusal ? describeRefusal(refusal, !!keys.maptiler) : ''
    if (refusal) return
    running.value = true
    usesOpenFreeMap.value = getWaterSource(job.waterSource).id === 'openfreemap'
    result.value = undefined
    progress.value = undefined
    await holdScreen()
    const started = noteKeylessUsage(estimates)
    try {
      const res = await download(job, (pr) => {
        progress.value = pr
        const known = settledZooms.value?.of === p ? settledZooms.value.zooms : {}
        const last = known[pr.output]
        if (pr.zoom && (last?.fetched !== pr.zoom.fetched || last.reached !== pr.zoom.reached)) {
          settledZooms.value = { of: p, zooms: { ...known, [pr.output]: pr.zoom } }
        }
      })
      settleKeylessUsage(estimates, started, res.requests)
      const base = baseFileName(p)
      const { files, ...info } = res
      result.value = {
        ...info,
        files: files.map((f) => {
          const output = f.name.split('-')[0]!
          return { output, name: `${base}${suffixOf(output, cs2)}.${job.format}`, stored: f.name, file: f.file }
        }),
      }
    } catch (e) {
      const err = e as Error
      if (!isCancelled(err)) {
        error.value = describe(err, getSource(p.sourceId).auth === 'none')
        // A failed chunk ends the DL, but the other chunks' fetches would go on to their end (requests for nothing,
        // and their progress over the next DL's): stop them, as a failed Preview does
        void cancelFetch()
      }
    } finally {
      running.value = false
      usesOpenFreeMap.value = false
      releaseScreen()
    }
  }

  const cancel = () => {
    if (running.value) void cancelFetch()
  }

  /** Save dialog; marks the file saved unless the dialog was closed */
  const save = async (f: SavedFile) => {
    const ok = await saveFile(f.name, f.file, f.name.endsWith('.png')
      ? { description: 'PNG heightmap', accept: { 'image/png': ['.png'] } }
      : { description: 'RAW heightmap', accept: { 'application/octet-stream': ['.raw'] } })
    const r = result.value
    if (ok && r?.files.includes(f)) result.value = { ...r, files: r.files.map(x => x === f ? { ...x, saved: true } : x) }
    return ok
  }

  /** Discard a file not saved yet: out of OPFS and the list (the result goes when no file is left) */
  const discard = async (f: SavedFile) => {
    const r = result.value
    // The result may have been replaced while the dialog was open: its stored files can have the same names
    if (!r?.files.includes(f)) return
    await removeOutFile(dlStorageId(), f.stored)
    const files = r.files.filter(x => x !== f)
    result.value = files.length ? { ...r, files } : undefined
  }

  return {
    /** A download is in progress: the Map tab's Preview button is disabled meanwhile (a new preview would cancel it) */
    running: readonly(running),
    usesOpenFreeMap: readonly(usesOpenFreeMap),
    progress: readonly(progress),
    result,
    unsaved,
    error: readonly(error),
    format,
    canStart,
    zooms,
    start,
    cancel,
    save,
    discard,
  }
}
