// OSM data of the Download tab (ADR 0016). Roads and railways of the last Preview's area, fitted to the
// heightmap's area (frame.ts). CS2: the playable area only, as Ver2 (user decision 2026-12-07). The file is kept in
// memory until the next one, Save or Discard, and named as the heightmap (`lng_lat_angle`, CS2 `_playable`) .osm

import { cancelOsm, makeOsm } from '~/core/clients/osmClient'
import { overpassEndpoints } from '~/core/osm/overpass'
import { CS2_PLAYABLE_OFFSET } from '~/core/mapImage/plan'
import { areaInWorldCoords } from '~/utils/areaShape'
import { baseFileName } from '~/composables/useDownloadSession'
import { isCancelled } from '~/core/fetch/scheduler'
import type { OsmFrame, OsmProgress } from '~/types/osm'

interface OsmFile {
  name: string
  blob: Blob
  ways: number
  nodes: number
  ms: number
  /** Saved with Save at least once: discarding it, or a new run, loses nothing */
  saved?: boolean
}

const running = ref(false)
const progress = ref<OsmProgress>()
const result = shallowRef<OsmFile>()
const error = ref('')

const describe = (e: Error, custom: boolean) => {
  const m = e.message
  if (custom && !/\b(429|504)\b|timed out|timeout/i.test(m)) return `OSM data failed: ${m}. Check the Overpass URL in Settings.`
  if (/\b429\b/.test(m)) return `${m}: the Overpass servers are busy. Try again later.`
  if (/timed out|timeout|\b504\b/i.test(m)) return `${m}. The area may be too dense: try Exclude paths, or try again later.`
  return `OSM data failed: ${m}`
}

export const useOsmSession = () => {
  const session = usePreviewSession()
  /** Leave out footways, paths, cycleways, steps…; kept with the project */
  const excludePaths = toRef(useExportSettings().osm, 'excludePaths')
  const app = useAppSettings()
  const snap = computed(() => session.snapshot.value)
  const cs2 = computed(() => snap.value?.gridType === 'cs2')

  /** The heightmap's area: the same extent as the DL grid (createSampleGrid), in world units */
  const frame = computed<OsmFrame | undefined>(() => {
    const p = snap.value
    if (!p) return undefined
    const e = areaInWorldCoords(p.lng, p.lat, p.sizeKm, p.heightKm, 1)
    const half = (cs2.value ? 1 - 2 * CS2_PLAYABLE_OFFSET : 1) / 2
    return { cx: e.centerX, cy: e.centerY, halfW: e.width * half, halfH: e.height * half, angle: p.angle }
  })

  // Only from a Preview that came to the end: the area is then the one the viewport shows
  const canStart = computed(() => session.previewDone.value && !!frame.value && !running.value)

  const start = async () => {
    const p = snap.value
    const f = frame.value
    if (!p || !f || running.value) return
    running.value = true
    error.value = ''
    clearUnexpectedError()
    result.value = undefined
    progress.value = undefined
    try {
      const r = await makeOsm({ frame: { ...f }, excludePaths: excludePaths.value, endpoints: overpassEndpoints(app.osm.overpassUrl) }, (pr) => {
        progress.value = pr
      })
      result.value = { name: `${baseFileName(p)}${cs2.value ? '_playable' : ''}.osm`, ...r }
    } catch (e) {
      const err = e as Error
      if (!isCancelled(err)) error.value = describe(err, !!app.osm.overpassUrl.trim())
    } finally {
      running.value = false
    }
  }

  const cancel = () => {
    if (running.value) void cancelOsm()
  }

  /** Save dialog; marks the file saved unless the dialog was closed */
  const save = async (f: OsmFile) => {
    const ok = await saveFile(f.name, f.blob, { description: 'OpenStreetMap data', accept: { 'application/xml': ['.osm'] } })
    if (ok && result.value === f) result.value = { ...f, saved: true }
    return ok
  }
  /** The file not saved yet: a new run or leaving the page would lose it */
  const unsaved = computed(() => result.value && !result.value.saved ? result.value : undefined)

  const discard = () => {
    result.value = undefined
  }

  return {
    excludePaths,
    snap,
    cs2,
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
