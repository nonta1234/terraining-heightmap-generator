// Stage 4, erosion (ADR 0015 §3, ADR 0021): computed in a worker from the heights the preview shows after stages 2–3,
// kept as a change of height with the key of its input and settings. The toggles and a new Preview start it, Update
// recomputes a stale result, and a toggle back on reuses a matching result.

import { cancelErosion, erode } from '~/core/clients/erosionClient'
import { effects, erosion, grid, view, waterMask } from './state'
import { isCancelled } from '~/core/fetch/scheduler'
import { clone } from '~/utils/clone'
import type { RasterSize } from '~/types/grid'

/** Bumped when the input of the erosion changes outside this module (a new preview DEM or water mask) */
const inputVersion = ref(0)
export const erosionActive = computed(() => erosion.hydraulic || erosion.thermal)
/** Identifies a result: the input and the settings of the kinds that are on */
const erosionKey = computed(() => {
  const { hydraulic, thermal, talusAngle, ...h } = erosion
  return JSON.stringify([inputVersion.value, effects.blur, effects.sharpen, effects.noise, hydraulic ? h : null, thermal ? talusAngle : null])
})
let erosionCache: { key: string, size: RasterSize, delta: Float32Array } | undefined
const erosionCacheKey = ref('')
export const erosionRunning = ref(false)
/** Progress while computing, the time taken after */
export const erosionProgress = ref('')
export const erosionError = ref('')
let erosionRun = 0
/** inputVersion the last computation started from (-1: none) */
let startedInput = -1
/** The shown result is older than the input or the settings: Update is enabled and the tab gets the orange dot */
export const erosionStale = computed(() => erosionActive.value && !erosionRunning.value && erosionCacheKey.value !== erosionKey.value)

/**
 * User-facing text for a failed erosion preview: what went wrong and what to do. The download computes the erosion in
 * its own workers (Rust), so a preview that cannot run it does not stop the download from applying it
 */
const describeErosionError = (e: Error) => {
  const m = e.message ?? String(e)
  if (/float textures/i.test(m)) return 'This device cannot hand the preview to the erosion, so it cannot be previewed. The download still applies it.'
  if (/memory|allocation|out of bounds/i.test(m)) return 'Not enough memory for the erosion. Lower the preview resolution in Settings, or close other tabs, then press Update.'
  return `The erosion stopped unexpectedly (${m}). Press Update to try again.`
}

const runErosion = async () => {
  const v = view()
  const g = grid()
  if (!v || !g) return
  const run = ++erosionRun
  const key = erosionKey.value
  startedInput = inputVersion.value
  erosionRunning.value = true
  erosionError.value = ''
  erosionProgress.value = '0%'
  try {
    const read = v.readErosionInput()
    if (!read) return
    const out = await erode(read.input, read.reference, { width: g.width, height: g.height, spacing: g.spacing }, clone(erosion), waterMask(), (phase, done, total) => {
      if (run === erosionRun) erosionProgress.value = `${phase === 'hydraulic' ? 'Hydraulic' : 'Thermal'} ${Math.floor(done / total * 100)}%`
    })
    if (run !== erosionRun) return
    erosionCache = { key, size: { width: g.width, height: g.height }, delta: out.delta }
    erosionCacheKey.value = key
    erosionProgress.value = `${(out.ms / 1000).toFixed(1)} s`
    if (erosionActive.value) view()?.setErosionDelta(g, out.delta)
  } catch (error) {
    const e = error as Error
    if (run === erosionRun && !isCancelled(e)) erosionError.value = describeErosionError(e)
  } finally {
    if (run === erosionRun) erosionRunning.value = false
  }
}
const stopErosion = () => {
  erosionRun++
  erosionRunning.value = false
  erosionProgress.value = ''
  void cancelErosion()
}
/** A toggle: the cached result if it matches, else compute; both off takes the delta away (instant) */
watch(() => [erosion.hydraulic, erosion.thermal], () => {
  if (!erosionActive.value) {
    stopErosion()
    view()?.setErosionDelta(null, null)
    return
  }
  if (erosionCache && erosionCache.key === erosionKey.value) view()?.setErosionDelta(erosionCache.size, erosionCache.delta)
  else void runErosion()
})
/** Update: recompute from the latest input (an update, not a second pass); pressing it while computing cancels */
export const updateErosion = () => {
  if (erosionRunning.value) stopErosion()
  else void runErosion()
}

/** A new preview DEM (also the interim one): the result belongs to the old input */
export const erosionOnDem = () => {
  stopErosion()
  erosionCache = undefined
  erosionCacheKey.value = ''
  inputVersion.value++
  view()?.setErosionDelta(null, null)
}
/** A new water mask: a result computed before it is stale */
export const erosionOnWater = () => {
  inputVersion.value++
}
/**
 * The terrain and the water of a Preview are final: compute the erosion for them if it is on. Not when a computation
 * already started from this input (a Preview cancelled before its terrain was shown), so a stale result or one the user
 * cancelled still waits for Update
 */
export const erosionOnSettled = () => {
  if (erosionActive.value && startedInput !== inputVersion.value) void runErosion()
}
