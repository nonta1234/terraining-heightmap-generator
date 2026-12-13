// The heightmap download (ADR 0013, structure.md §2.5 / §3.4). The job is made when Download is pressed,
// from the last Preview (its area, source, Bathymetry and Oversampling), the Modify stages and the height conversion
// of the project, and stays fixed while it runs: changing Modify meanwhile does not change the running DL.
// idle → running (progress) → done (files) / error / cancelled.
// The files stay in OPFS until the next DL; each is saved with the save dialog, under the name `lng_lat_angle`
// (CS2: `_world` and `_playable`), user decision 2026-12-07. The dialog needs a click, so the result shows a Save
// button per file instead of opening it when the DL ends

import { cancelFetch, download, type DownloadProgress, type DownloadResult } from '~/core/clients/fetchClient'
import { removeOutFile } from '~/core/dl/opfs'
import { dlStorageId } from '~/core/dl/tabStorage'
import { encodeFit } from '~/core/dl/encode'
import type { HeightConversion } from '~/types/types'
import type { PreviewSnapshot } from '~/composables/usePreviewSession'
import { bathymetrySourceOf, getSource, getWaterSource } from '~/core/sources/definitions'
import { isCancelled } from '~/core/fetch/scheduler'
import { clone } from '~/utils/clone'
import { estimateDownloadTiles } from '~/core/dl/estimate'
import { checkKeylessQuota, noteKeylessUsage, settleKeylessUsage, type QuotaRefusal } from '~/core/dl/keylessQuota'
import type { DownloadJob } from '~/core/dl/job'

type HeightmapFormat = 'raw' | 'png'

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
const progress = ref<DownloadProgress>()
const result = shallowRef<Omit<DownloadResult, 'files'> & { files: SavedFile[] }>()
const error = ref('')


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

const count = (n: number) => n.toLocaleString('en-US')
/** User-facing text for a DL over a keyless source's hourly limit, with the way round it */
const describeRefusal = (r: QuotaRefusal, water: boolean, maptilerKey: boolean) => {
  const instead = water
    ? `${maptilerKey ? '' : 'add a MapTiler key in Settings and '}choose MapTiler as the water source`
    : `${maptilerKey ? '' : 'add a MapTiler or Mapbox key in Settings and '}choose it as the terrain source`
  const head = `To spare ${r.label}, downloads without a key take at most ${count(r.limit)} of its tiles an hour.`
  return r.waitMinutes === null
    ? `${head} This download needs about ${count(r.need)}: ${instead}.`
    : `${head} This download needs about ${count(r.need)}, and ${count(r.used)} were taken in the last hour. Try again in ${r.waitMinutes} min, or ${instead}.`
}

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

  // The last Preview came to the end (its terrain is the one shown) and nothing else runs
  const canStart = computed(() => !!session.snapshot.value && session.previewDone.value && !running.value)

  const start = async () => {
    const p = session.snapshot.value
    if (!p || running.value) return
    const keys = useApiKeys()
    const cs2 = p.gridType === 'cs2'
    const job: DownloadJob = {
      grid: {
        lng: p.lng,
        lat: p.lat,
        sizeKm: p.sizeKm,
        angle: p.angle,
        outputResolution: p.outputResolution,
        previewResolution: p.previewResolution,
        sampling: p.sampling,
        paddingMeters: 0,
      },
      sourceId: p.sourceId,
      ...(p.zoomCaps ? { zoomCaps: { ...p.zoomCaps } } : {}),
      keys: { maptiler: keys.maptiler, mapbox: keys.mapbox },
      waterSource: p.waterSource,
      lineClasses: [...p.lineClasses],
      // From the memory budget and the cores (the development panel keeps the manual values)
      maxChunk: 2048,
      parallel: 0,
      oversampling: clone(p.oversampling),
      effects: clone(st.effects),
      erosion: st.erosionActive.value ? clone(st.erosion) : null,
      // The water stages always run (ADR 0015 §1)
      water: {
        ...clone(st.waterStage),
        bathymetry: bathymetrySourceOf(p.bathymetry),
        thinWater: st.water.thinWater,
        waterLines: st.water.waterLines,
        lineWidth: st.water.lineWidth,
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
    }
    // The hourly limit of the keyless sources (ADR 0023)
    const estimates = estimateDownloadTiles(job)
    const refusal = checkKeylessQuota(estimates)
    error.value = refusal ? describeRefusal(refusal, refusal.id === getWaterSource(job.waterSource).id, !!keys.maptiler) : ''
    if (refusal) return
    running.value = true
    result.value = undefined
    progress.value = undefined
    await holdScreen()
    const started = noteKeylessUsage(estimates)
    try {
      const res = await download(job, (pr) => {
        progress.value = pr
      })
      settleKeylessUsage(estimates, started, res.requests)
      const base = baseFileName(p)
      const { files, ...info } = res
      result.value = {
        ...info,
        files: files.map((f) => {
          const output = f.name.split('-')[0]!
          return { output, name: `${base}${suffixOf(output, cs2)}.${format.value}`, stored: f.name, file: f.file }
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
    progress: readonly(progress),
    result,
    unsaved,
    error: readonly(error),
    format,
    canStart,
    start,
    cancel,
    save,
    discard,
  }
}
