// The map image of the Download tab (ADR 0016). Same area as the heightmap: the last Preview (rotation and
// preset included). Source: OpenFreeMap (no key, the default: drawn here by MapLibre, turned by the bearing, ADR 0023),
// Mapbox (turned by the bearing: labels stay level) or MapTiler (no bearing in its API: the tiles are turned here,
// labels turn with the map, user decision 2026-12-07); a source without its key cannot be chosen. The style list
// follows the source.
// Zoom and image size are Auto or Custom as in Ver2; CS2 has Full area (the world map) or the playable area. The
// choices are kept with the project. The file is kept in memory until the next map image, Save or Discard, and is
// named `lng_lat_angle_style.png` (user decision 2026-12-07)

import { cancelMapImage, makeMapImage } from '~/core/clients/mapImageClient'
import { CS2_PLAYABLE_OFFSET, MAX_IMAGES, ofmRequestEstimate, planMapImage, TILE_REQUEST } from '~/core/mapImage/plan'
import { createOfmRenderer } from '~/core/mapImage/ofmRenderer'
import { checkKeylessQuota, describeQuotaRefusal, noteKeylessUsage, settleKeylessUsage } from '~/core/dl/keylessQuota'
import { getWaterSource, KEYLESS_HOURLY_TILES } from '~/core/sources/definitions'
import { forgetMaptilerAccess, maptilerAccess } from '~/core/mapImage/maptilerAccess'
import { attributionOf, MAP_IMAGE_STYLES, styleById } from '~/core/mapImage/styles'
import { baseFileName } from '~/composables/useDownloadSession'
import { isCancelled } from '~/core/fetch/scheduler'
import type { MapImageArea, MapImageMethod, MapImageProgress, MapImageSource, MapTilerAccess, OfmRenderer } from '~/types/mapImage'
import { MAP_IMAGE_SOURCES } from '~/types/mapImage'

interface MapImageFile {
  name: string
  blob: Blob
  width: number
  height: number
  ms: number
  retries: number
  /** Saved with Save at least once: discarding it, or a new run, loses nothing */
  saved?: boolean
}

/** MapTiler key: static maps (paid plans) or tiles only (free plan), checked when MapTiler is chosen */
const mtAccess = ref<MapTilerAccess | 'checking' | 'error'>()
let mtCheck = 0

const checkAccess = async (key: string) => {
  if (!key) return
  const id = ++mtCheck
  mtAccess.value = 'checking'
  try {
    const a = await maptilerAccess(key)
    if (id === mtCheck) mtAccess.value = a
  } catch {
    if (id === mtCheck) mtAccess.value = 'error'
  }
}

/** The key is saved as it is typed: check it once typing pauses, not each partial key */
const ACCESS_CHECK_DELAY_MS = 500
let accessWatched = false
let accessTimer: ReturnType<typeof setTimeout> | undefined
/**
 * Check the key when MapTiler is the source of a map image that can be made. One watcher for the app: the session is
 * used by several components, and a watcher each sent one request each. Detached, so it outlives the first caller
 */
const watchAccess = (use: () => boolean, key: () => string) => {
  if (accessWatched) return
  accessWatched = true
  effectScope(true).run(() => watch(() => [use(), key()] as const, ([on, k], prev) => {
    const keyChanged = !!prev && prev[1] !== k
    if (keyChanged) mtAccess.value = undefined
    clearTimeout(accessTimer)
    if (!on || mtAccess.value !== undefined) return
    if (keyChanged) accessTimer = setTimeout(() => void checkAccess(k), ACCESS_CHECK_DELAY_MS)
    else void checkAccess(k)
  }, { immediate: true }))
}

const running = ref(false)
const progress = ref<MapImageProgress>()
const result = shallowRef<MapImageFile>()
const error = ref('')

/** Drawing the OpenFreeMap sections, while a map image from it runs (cancel stops it) */
let ofm: { renderer?: OfmRenderer, controller: AbortController } | undefined

/** User-facing text for a failed map image */
const describe = (e: Error, source: MapImageSource) => {
  const m = e.message
  if (source === 'openfreemap') {
    if (/webgl|context/i.test(m)) return `Map image failed: ${m}. This browser could not draw the map (WebGL).`
    return /\b(429|5\d\d)\b|did not answer/.test(m) ? `${m}. OpenFreeMap may be busy: try again later.` : `Map image failed: ${m}`
  }
  if (/\b(401|403)\b/.test(m)) return `${m}: the key was refused. Check the keys in Settings, and that the plan of the key includes static maps.`
  if (/\b429\b/.test(m)) return `${m}: too many requests. Wait a while and try again.`
  if (/memory|allocation/i.test(m)) return 'Not enough memory for this image. Try a smaller image size.'
  return `Map image failed: ${m}`
}

export const useMapImageSession = () => {
  const session = usePreviewSession()
  const keys = useApiKeys()
  // Choices, kept with the project
  const { source, style, zoomMode, zoom, sizeMode, size, fullArea } = toRefs(useExportSettings().mapImage)

  const snap = computed(() => session.snapshot.value)
  const hasKey = computed<Record<MapImageSource, boolean>>(() => ({
    openfreemap: true,
    mapbox: !!keys.mapbox,
    maptiler: !!keys.maptiler,
  }))
  const dl = useDownloadSession()
  const rotated = computed(() => !!snap.value && snap.value.angle !== 0)
  /** Every source in the panel's order; those without their key are shown disabled */
  const allSources = MAP_IMAGE_SOURCES
  /** Sources that can be chosen (OpenFreeMap always) */
  const sources = computed(() => allSources.filter(id => hasKey.value[id]))
  /** OpenFreeMap waits for a DL that takes its water from there (ADR 0023: at most 6 requests at a time) */
  const ofmBusy = computed(() => source.value === 'openfreemap' && dl.usesOpenFreeMap.value)
  /** MapTiler on a rotated area: turned here (static images north up, or tiles) */
  const localRotation = computed(() => rotated.value && source.value === 'maptiler')

  /** After a change of plan: forget the answer for the key and check again */
  const recheckAccess = async () => {
    const key = keys.maptiler
    if (!key) return
    await forgetMaptilerAccess(key)
    await checkAccess(key)
  }
  // Module state only (not this call's computeds, which stop with the component that made them)
  watchAccess(() => source.value === 'maptiler' && !!session.snapshot.value, () => keys.maptiler)

  /** How the images are fetched; undefined while the MapTiler key is checked */
  const method = computed<MapImageMethod | undefined>(() => {
    if (source.value === 'mapbox' || source.value === 'openfreemap') return 'bearing'
    if (mtAccess.value === 'static') return 'local'
    if (mtAccess.value === 'tiles') return 'xyz'
    return undefined
  })
  /** Requests per image / tile: MapTiler counts a static image as 15 (docs: sessions vs requests), a 256 px tile as 1 */
  const perImage = computed(() => source.value === 'maptiler' && method.value === 'local' ? 15 : 1)

  // Keep the choice on a source that fits, and the style in the source's list (ADR 0016: else its default)
  watch(sources, (list) => {
    if (list.length && !list.includes(source.value)) source.value = list[0]!
  }, { immediate: true })
  // Same kind on the other source when it has one (Satellite stays Satellite)
  watch(source, (src) => {
    if (styleById(src, style.value)) return
    const slug = Object.values(MAP_IMAGE_STYLES).flat().find(x => x.id === style.value)?.slug
    style.value = (MAP_IMAGE_STYLES[src].find(x => x.slug === slug) ?? MAP_IMAGE_STYLES[src][0]!).id
  }, { immediate: true })

  const cs2 = computed(() => snap.value?.gridType === 'cs2')
  const area = computed<MapImageArea | undefined>(() => snap.value && {
    lng: snap.value.lng,
    lat: snap.value.lat,
    sizeKm: snap.value.sizeKm,
    heightKm: snap.value.heightKm,
    angle: snap.value.angle,
    offset: cs2.value && !fullArea.value ? CS2_PLAYABLE_OFFSET : 0,
  })
  const plan = computed(() => area.value && planMapImage(area.value, {
    zoomMode: zoomMode.value,
    zoom: zoom.value,
    sizeMode: sizeMode.value,
    size: size.value,
  }, method.value ?? 'xyz'))
  /** OpenFreeMap: the tiles and style files MapLibre will ask for (an estimate) */
  const requests = computed(() => !plan.value || !area.value
    ? 0
    : source.value === 'openfreemap' ? ofmRequestEstimate(area.value, plan.value) : plan.value.images * perImage.value)

  // Auto values show in the disabled fields; switching to Custom starts from them
  watch(plan, (p) => {
    if (!p) return
    if (zoomMode.value === 'auto') zoom.value = p.zoom
    if (sizeMode.value === 'auto') size.value = p.size
  }, { immediate: true })

  const tooMany = computed(() => !!plan.value && plan.value.images > MAX_IMAGES)
  // Only from a Preview that came to the end: the area is then the one the viewport shows
  const canStart = computed(() => session.previewDone.value && !!plan.value && !!method.value && !tooMany.value && !running.value && !ofmBusy.value && sources.value.includes(source.value))

  const start = async () => {
    const p = snap.value
    const a = area.value
    const pl = plan.value
    const st = styleById(source.value, style.value)
    if (!p || !a || !pl || !st || !canStart.value) return
    const src = source.value
    // OpenFreeMap: the hourly limit of the keyless sources, shared with the DLs (ADR 0023)
    const water = getWaterSource('openfreemap')
    const estimates = src === 'openfreemap' ? [{ id: water.id, label: water.label, hourlyLimit: KEYLESS_HOURLY_TILES, tiles: requests.value }] : []
    const refusal = checkKeylessQuota(estimates)
    clearUnexpectedError()
    error.value = refusal
      ? describeQuotaRefusal(refusal, `${hasKey.value.mapbox || hasKey.value.maptiler ? '' : 'add a Mapbox or MapTiler key in Settings and '}choose Mapbox or MapTiler as the source`)
      : ''
    if (refusal) return
    running.value = true
    result.value = undefined
    progress.value = undefined
    const run = src === 'openfreemap' ? { controller: new AbortController() } as NonNullable<typeof ofm> : undefined
    ofm = run
    let started = 0
    try {
      if (run) {
        run.renderer = await createOfmRenderer(st.id, TILE_REQUEST, run.controller.signal)
        started = noteKeylessUsage(estimates)
      }
      const renderer = run?.renderer
      const r = await makeMapImage({
        source: src,
        style: st.id,
        key: src === 'mapbox' ? keys.mapbox : keys.maptiler,
        area: { ...a },
        plan: { ...pl },
        attribution: attributionOf(src, st),
        imagery: st.imagery,
        // MapTiler's free plan asks for its logo
        logo: src === 'mapbox' ? 'mapbox' : pl.method === 'xyz' ? 'maptiler' : undefined,
      }, (pr) => {
        progress.value = pr
      }, renderer && (t => renderer.render(t.lng, t.lat, pl.zoom, a.angle)))
      if (renderer) settleKeylessUsage(estimates, started, { [water.id]: { requests: renderer.requests() } })
      result.value = { name: `${baseFileName(p)}_${st.slug}.png`, ...r, retries: r.retries + (renderer?.retries() ?? 0) }
    } catch (e) {
      const err = e as Error
      if (!isCancelled(err)) error.value = describe(err, src)
      // The worker stops at the first failure; the sections being drawn stop with it
      run?.controller.abort()
    } finally {
      run?.renderer?.dispose()
      if (ofm === run) ofm = undefined
      running.value = false
    }
  }

  const cancel = () => {
    if (!running.value) return
    ofm?.controller.abort()
    void cancelMapImage()
  }

  /** Save dialog; marks the file saved unless the dialog was closed */
  const save = async (f: MapImageFile) => {
    const ok = await saveFile(f.name, f.blob, { description: 'PNG image', accept: { 'image/png': ['.png'] } })
    if (ok && result.value === f) result.value = { ...f, saved: true }
    return ok
  }
  /** The file not saved yet: a new run or leaving the page would lose it */
  const unsaved = computed(() => result.value && !result.value.saved ? result.value : undefined)

  const discard = () => {
    result.value = undefined
  }

  return {
    source,
    style,
    zoomMode,
    zoom,
    sizeMode,
    size,
    fullArea,
    snap,
    allSources,
    sources,
    ofmBusy,
    rotated,
    localRotation,
    mtAccess: readonly(mtAccess),
    recheckAccess,
    method,
    perImage,
    hasKey,
    cs2,
    plan,
    requests,
    tooMany,
    running: readonly(running),
    progress: readonly(progress),
    result,
    unsaved,
    error: readonly(error),
    canStart,
    start,
    cancel,
    save,
    discard,
  }
}
