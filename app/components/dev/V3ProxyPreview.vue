<script setup lang="ts">
// Temporary developer panel for the Ver3 fetch phase (ADR 0017 / 0018 / 0012).
// Uses the Ver2 map settings for the range and rotation. Open the app with ?v3=true.
import { buildBathymetry, buildProxy, buildWater, cancelProxy, download, type BathymetryResult, type DownloadProgress, type DownloadResult, type ProxyProgress, type ProxyResult, type WaterResult } from '~/core/fetchClient'
import { proxyPaddingMeters } from '~/core/proxy/padding'
import type { WaterStageParams } from '~/core/preview/TerrainView'
import { NOISE_LIMITS } from '~/core/effects/noise'
import { EROSION_DEFAULTS, EROSION_LIMITS, type ErosionParams } from '~/core/effects/erosion'
import { cancelErosion, erode } from '~/core/erosionClient'
import { EFFECT_DEFAULTS, EFFECT_FADE_LIMIT, EFFECT_MAX_RADIUS_M, EFFECT_THRESHOLD_LIMIT, type EffectParams } from '~/core/preview/effects'
import { PROFILE_LIMITS, PROFILE_PRESETS } from '~/core/water/profile'
import { WATERWAY_CLASSES, type WaterwayClass } from '~/core/water/rasterize'
import { MAX_LINE_WIDTH_M } from '~/core/water/thin'
import { CORNER_COUNT, correctionOnGrid, defaultDepthPoints, DEPTH_CORRECTION_LIMIT, updatePointsForRange, type DepthPoint, type PointRange } from '~/core/water/depthCorrection'
import type { AvailableSourceId } from '~/core/sources/definitions'

const mapbox = useMapbox()
const previewResolution = ref(1024)
const sourceId = ref<AvailableSourceId>('maptiler')
const progress = ref<ProxyProgress>()
const result = ref<ProxyResult>()
const errorMessage = ref('')
const running = ref(false)
const water = shallowRef<WaterResult>()
const waterError = ref('')
const bathymetry = shallowRef<BathymetryResult>()
const bathymetryError = ref('')
const useBathymetry = ref(true)

const run = async () => {
  const s = mapbox.value.settings
  errorMessage.value = ''
  waterError.value = ''
  water.value = undefined
  view?.clearWater()
  bathymetryError.value = ''
  bathymetry.value = undefined
  view?.setBathymetry(1, null)
  running.value = true
  updatePointsOnPreview()
  const grid = gridInput()
  const keys = { maptiler: s.accessTokenMT, mapbox: s.accessToken }
  try {
    const proxyPromise = buildProxy(
      { grid, sourceId: sourceId.value, keys },
      (p) => { progress.value = p },
      (r) => { show(r) },
    )
    // Water polygons come from MapTiler regardless of the terrain source (ADR 0005, user decision 2026-12-04)
    buildWater({ grid, keys, lineClasses: [...lineClasses.value] })
      .then((w) => {
        water.value = w
        applyWater()
      })
      .catch((error: Error) => {
        if (error.name !== 'CancelledError') waterError.value = error.message
      })
    // Seabed from MapTiler Ocean (ADR 0006)
    buildBathymetry({ grid, keys })
      .then((b) => {
        bathymetry.value = b
        applyBathymetry()
      })
      .catch((error: Error) => {
        if (error.name !== 'CancelledError') bathymetryError.value = error.message
      })
    const res = await proxyPromise
    await show(res)
  } catch (error) {
    const e = error as Error
    if (e.name !== 'CancelledError') errorMessage.value = e.message
  } finally {
    running.value = false
  }
}

/** Range of the Ver2 map settings as a proxy grid input */
const gridInput = () => {
  const s = mapbox.value.settings
  const gridType = s.gridInfo === 'cs2play' ? 'cs2' : s.gridInfo
  return {
    lng: s.lng,
    lat: s.lat,
    sizeKm: s.size,
    angle: s.angle,
    outputResolution: s.resolution,
    previewResolution: previewResolution.value,
    sampling: (mapSpec[gridType].correction === 1 ? 'vertex' : 'cell-center') as 'vertex' | 'cell-center',
    paddingMeters: proxyPaddingMeters(),
  }
}

// DL M1 (ADR 0009 / 0013): the Preview range at the output resolution with the panel's stage settings
const dlFormat = ref<'png' | 'raw'>('png')
const dlMaxChunk = ref(2048)
/** Chunks in flight; 0 = auto (memory budget and cores) */
const dlParallel = ref(0)
const dlRunning = ref(false)
const dlProgress = ref<DownloadProgress>()
const dlResult = shallowRef<Omit<DownloadResult, 'bytes'>>()
const dlError = ref('')
watch(dlParallel, (v) => {
  const r = Math.min(Math.max(Math.round(v || 0), 0), 8)
  if (r !== v) dlParallel.value = r
})
watch(dlMaxChunk, (v) => {
  const r = Math.min(Math.max(Math.round(v || 256), 256), 8192)
  if (r !== v) dlMaxChunk.value = r
})
/** Plain copy of reactive settings for postMessage */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}
const runDownload = async () => {
  const s = mapbox.value.settings
  dlRunning.value = true
  dlError.value = ''
  dlResult.value = undefined
  dlProgress.value = undefined
  try {
    const res = await download({
      grid: gridInput(),
      sourceId: sourceId.value,
      keys: { maptiler: s.accessTokenMT, mapbox: s.accessToken },
      lineClasses: [...lineClasses.value],
      maxChunk: dlMaxChunk.value,
      parallel: dlParallel.value,
      effects: clone(effects),
      erosion: erosionActive.value ? clone(erosion) : null,
      water: stageEnabled.value
        ? {
            ...clone(stage),
            useBathymetry: useBathymetry.value,
            thinWater: thinWater.value,
            waterLines: waterLines.value,
            lineWidth: lineWidth.value,
            depthPoints: correctionEnabled.value ? clone(depthPoints.value) : null,
          }
        : null,
      format: dlFormat.value,
      encode: { type: s.type, baseLevel: s.baseLevel, adjToMin: s.adjToMin, vertScale: s.vertScale, elevationScale: s.elevationScale },
    }, (p) => { dlProgress.value = p })
    const { bytes, ...info } = res
    dlResult.value = info
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: dlFormat.value === 'png' ? 'image/png' : 'application/octet-stream' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `heightmap-v3-${res.n}.${dlFormat.value}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  } catch (error) {
    const e = error as Error
    if (e.name !== 'CancelledError') dlError.value = e.message
  } finally {
    dlRunning.value = false
  }
}

const avg = (sum: number, count: number) => (count > 0 ? (sum / count).toFixed(0) : '-')

// Three.js viewer, loaded on first use (ADR 0008: keep Three.js out of the initial bundle)
type TerrainViewModule = typeof import('~/core/preview/TerrainView')
let view: InstanceType<TerrainViewModule['TerrainView']> | undefined
let presets: TerrainViewModule['COLOR_PRESETS'] | undefined
const viewRef = ref<HTMLDivElement>()
const viewMode = ref<'2d' | '3d'>('3d')
const exaggeration = ref(1)
const colorPreset = ref<'grayscale' | 'hypsometric'>('grayscale')

const show = async (r: ProxyResult) => {
  result.value = r
  await nextTick()
  if (!viewRef.value) return
  try {
    if (!view) {
      const mod = await import('~/core/preview/TerrainView')
      presets = mod.COLOR_PRESETS
      view = new mod.TerrainView(viewRef.value)
      view.setMode(viewMode.value)
      view.setExaggeration(exaggeration.value)
      view.setColorStops(presets[colorPreset.value])
      view.onRender = () => { viewTick.value++ }
      view.setShowCorrection(showCorrection.value)
      view.onEffectError = (m) => { effectError.value = m }
      pushEffects()
    }
    view.setProxy(r.grid, r.data)
    inputVersion.value++
    applyWater()
    applyBathymetry()
    applyCorrection()
  } catch (error) {
    errorMessage.value = (error as Error).message
  }
}

// Stage 2: Blur / Sharpen (ADR 0015). Amount in %, radius in m (reach, 3σ; max 200 m)
const effects = reactive<EffectParams>(JSON.parse(JSON.stringify(EFFECT_DEFAULTS)) as EffectParams)
const effectError = ref('')

// Development: preview shaders against the CPU references (which the Wasm port matches bit for bit)
const parityText = ref('')
const runParityCheck = () => {
  try {
    const r = view?.parityCheck()
    if (!r) return
    const fmt = (name: string, d: { max: number, mean: number, at: { x: number, y: number } } | null) =>
      d ? `${name}: max ${d.max.toExponential(2)} m at (${d.at.x}, ${d.at.y}), mean ${d.mean.toExponential(2)} m` : `${name}: off`
    parityText.value = `${fmt('Blur / Sharpen / Noise', r.effects)}; ${fmt('Water stages', r.water)}`
  } catch (error) {
    parityText.value = `Parity check failed: ${(error as Error).message}`
  }
}
const pushEffects = () => view?.setEffects(JSON.parse(JSON.stringify(effects)) as EffectParams)
watch(effects, () => {
  for (const k of ['blur', 'sharpen'] as const) {
    const e = effects[k]
    const amount = Math.min(Math.max(Math.round(e.amount || 0), 0), k === 'blur' ? 100 : 200)
    const radius = Math.min(Math.max(Math.round(e.radius || 1), 1), EFFECT_MAX_RADIUS_M)
    const threshold = Math.min(Math.max(Math.round(e.threshold || 0), -EFFECT_THRESHOLD_LIMIT), EFFECT_THRESHOLD_LIMIT)
    const fade = Math.min(Math.max(Math.round(e.fade || 0), 0), EFFECT_FADE_LIMIT)
    if (amount !== e.amount) e.amount = amount
    if (radius !== e.radius) e.radius = radius
    if (threshold !== e.threshold) e.threshold = threshold
    if (fade !== e.fade) e.fade = fade
  }
  const n = effects.noise
  const clampInt = (v: number, lo: number, hi: number) => Math.min(Math.max(Math.round(v || 0), lo), hi)
  const fixed = {
    amplitude: clampInt(n.amplitude, 0, NOISE_LIMITS.amplitude),
    scale: clampInt(n.scale, NOISE_LIMITS.scaleMin, NOISE_LIMITS.scaleMax),
    octaves: clampInt(n.octaves, 1, NOISE_LIMITS.octaves),
    seed: clampInt(n.seed, 0, NOISE_LIMITS.seed),
    threshold: clampInt(n.threshold, -NOISE_LIMITS.threshold, NOISE_LIMITS.threshold),
    fade: clampInt(n.fade, 0, NOISE_LIMITS.fade),
    slope: clampInt(n.slope, 0, NOISE_LIMITS.slope),
    slopeFade: clampInt(n.slopeFade, 0, NOISE_LIMITS.slopeFade),
    shoreFade: clampInt(n.shoreFade, 0, NOISE_LIMITS.shoreFade),
  }
  for (const [k, v] of Object.entries(fixed) as [keyof typeof fixed, number][]) {
    if (n[k] !== v) n[k] = v
  }
  pushEffects()
}, { deep: true })

// Stage 4: Erosion (ADR 0021, ADR 0015 §3). Toggle starts the computation; Update recomputes when stale
const erosion = reactive<ErosionParams>({ ...EROSION_DEFAULTS })
/** Bumped when the proxy or the water mask changes (part of the erosion input) */
const inputVersion = ref(0)
/** Either kind of erosion is on */
const erosionActive = computed(() => erosion.hydraulic || erosion.thermal)
/** Identifies the result: the input and the settings of the kinds that are on */
const erosionKey = computed(() => {
  const { hydraulic, thermal, talusAngle, ...h } = erosion
  return JSON.stringify([inputVersion.value, effects.blur, effects.sharpen, effects.noise, hydraulic ? h : null, thermal ? talusAngle : null])
})
let erosionCache: { key: string, side: number, delta: Float32Array } | undefined
const erosionCacheKey = ref('')
const erosionRunning = ref(false)
const erosionProgress = ref('')
const erosionError = ref('')
let erosionRun = 0
const erosionStale = computed(() => erosionActive.value && !erosionRunning.value && erosionCacheKey.value !== erosionKey.value)

const runErosion = async () => {
  const r = result.value
  if (!view || !r) return
  const run = ++erosionRun
  const key = erosionKey.value
  erosionRunning.value = true
  erosionError.value = ''
  erosionProgress.value = '0%'
  try {
    const read = view.readErosionInput()
    if (!read) return
    const mask = water.value && water.value.grid.side === r.grid.side ? water.value.mask : null
    const out = await erode(read.input, read.reference, { side: r.grid.side, spacing: r.grid.spacing }, JSON.parse(JSON.stringify(erosion)) as ErosionParams, mask, (phase, done, total) => {
      if (run === erosionRun) erosionProgress.value = `${phase === 'hydraulic' ? 'Hydraulic' : 'Thermal'} ${Math.floor(done / total * 100)}%`
    })
    if (run !== erosionRun) return
    erosionCache = { key, side: r.grid.side, delta: out.delta }
    erosionCacheKey.value = key
    erosionProgress.value = `${(out.ms / 1000).toFixed(1)} s`
    if (erosionActive.value) view.setErosionDelta(r.grid.side, out.delta)
  } catch (error) {
    const e = error as Error
    if (run === erosionRun && e.name !== 'CancelledError') erosionError.value = e.message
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
// A toggle changes the result: show the cached one if it matches, else compute; both off removes the delta
watch(() => [erosion.hydraulic, erosion.thermal], () => {
  if (!erosionActive.value) {
    stopErosion()
    view?.setErosionDelta(1, null)
    return
  }
  // Same input and settings as the cached result: use it without computing
  if (erosionCache && erosionCache.key === erosionKey.value) view?.setErosionDelta(erosionCache.side, erosionCache.delta)
  else void runErosion()
})
/** Update: recompute with the latest input; pressing it while computing cancels */
const onErosionUpdate = () => {
  if (erosionRunning.value) stopErosion()
  else void runErosion()
}
watch(erosion, () => {
  const fixed = {
    rain: Math.min(Math.max(Math.round(erosion.rain || 1), 1), EROSION_LIMITS.rain),
    maxTravel: Math.min(Math.max(Math.round(erosion.maxTravel || 1), 1), EROSION_LIMITS.maxTravel),
    brushRadius: Math.min(Math.max(Math.round(erosion.brushRadius || 0), 0), EROSION_LIMITS.brushRadius),
    strength: Math.min(Math.max(Math.round(erosion.strength || 1), 1), EROSION_LIMITS.strength),
    carry: Math.min(Math.max(Math.round(erosion.carry || 1), 1), EROSION_LIMITS.carry),
    seed: Math.min(Math.max(Math.round(erosion.seed || 0), 0), EROSION_LIMITS.seed),
    talusAngle: Math.min(Math.max(Math.round(erosion.talusAngle || EROSION_LIMITS.talusAngleMin), EROSION_LIMITS.talusAngleMin), EROSION_LIMITS.talusAngleMax),
  }
  for (const [k, v] of Object.entries(fixed) as [keyof typeof fixed, number][]) {
    if (erosion[k] !== v) erosion[k] = v
  }
}, { deep: true })

const showWater = ref(true)
const thinWater = ref(false)
watch(thinWater, v => view?.setThinWater(v))
// Water lines (ADR 0005 §26): option, off by default. Width like Ver2 streamWidth (1–15 m, default 10 m)
const waterLines = ref(false)
const lineWidth = ref(10)
const lineClasses = ref<WaterwayClass[]>(['river', 'canal', 'stream'])
watch([waterLines, lineWidth], ([on, w]) => {
  const r = Math.min(Math.max(Math.round(w || 1), 1), MAX_LINE_WIDTH_M)
  if (r !== w) {
    lineWidth.value = r
    return
  }
  view?.setWaterLines(on, r)
})
const showDistance = ref(false)

/** Show the water layers once both the proxy and the water fields are there (same grid) */
const applyWater = () => {
  const w = water.value
  if (!view || !w || !result.value || result.value.grid.side !== w.grid.side) return
  view.setWater(w.grid.side, w)
  inputVersion.value++ // erosion skips water
  view.setThinWater(thinWater.value)
  view.setWaterLines(waterLines.value, lineWidth.value)
  pushStage()
  view.setWaterDisplay(showWater.value, showDistance.value)
}

watch([showWater, showDistance], ([a, b]) => view?.setWaterDisplay(a, b))

const applyBathymetry = () => {
  const b = bathymetry.value
  if (!view || !b || !result.value || result.value.grid.side !== b.grid.side) return
  view.setBathymetry(b.grid.side, b.data)
  view.setUseBathymetry(useBathymetry.value)
}
watch(useBathymetry, v => view?.setUseBathymetry(v))
/** With bathymetry the ocean target depth comes from the seabed; the depth input is not used (ADR 0006 §4) */
const oceanDepthUnused = computed(() => useBathymetry.value && !!bathymetry.value)

// Water stages (test of ADR 0005 §22). Water side defaults from Ver2: depth 40 m, littoral 160 m, riparian 10 m, sine
const stageEnabled = ref(true)
const stage = reactive<WaterStageParams>({
  depthOcean: 40,
  depthFresh: 40,
  ocean: { waterWidth: 160, landWidth: 50, water: PROFILE_PRESETS.sine.map(p => ({ ...p })), land: [] },
  fresh: { waterWidth: 10, landWidth: 20, water: PROFILE_PRESETS.sine.map(p => ({ ...p })), land: [] },
  landOffset: 0,
})
const editing = ref<'ocean' | 'fresh'>('ocean')
const limits = computed(() => PROFILE_LIMITS[editing.value])
/** Integer-only number inputs: block the decimal separator and exponent keys, and round anything pasted */
const blockDecimal = (e: KeyboardEvent) => {
  if (['.', ',', 'e', 'E'].includes(e.key)) e.preventDefault()
}
const roundStage = () => {
  for (const k of ['depthOcean', 'depthFresh', 'landOffset'] as const) {
    if (!Number.isInteger(stage[k])) stage[k] = Math.round(stage[k] || 0)
  }
  for (const t of ['ocean', 'fresh'] as const) {
    for (const k of ['waterWidth', 'landWidth'] as const) {
      if (!Number.isInteger(stage[t][k])) stage[t][k] = Math.round(stage[t][k] || 0)
    }
  }
}
const pushStage = () => view?.setWaterStage(stageEnabled.value ? JSON.parse(JSON.stringify(stage)) as WaterStageParams : null)
watch([stageEnabled, stage], () => {
  roundStage()
  pushStage()
}, { deep: true })
watch(viewMode, m => view?.setMode(m))
watch(exaggeration, (v) => {
  if (!Number.isInteger(v)) {
    exaggeration.value = Math.max(Math.round(v || 1), 1)
    return
  }
  view?.setExaggeration(v)
})
watch(colorPreset, p => presets && view?.setColorStops(presets[p]))

// Area depth correction (test of ADR 0007). Points are edited in the 2D view only (ADR 0007 §6)
const correctionEnabled = ref(true)
const depthPoints = ref<DepthPoint[]>(defaultDepthPoints())
const selectedPoint = ref(-1)

// Points follow the range only when Preview is pressed (ADR 0007 §4)
// Reactive: the warning below must re-evaluate once the first Preview has set it
const lastRange = shallowRef<PointRange>()
const currentRange = (): PointRange => {
  const s = mapbox.value.settings
  return { lng: s.lng, lat: s.lat, sizeKm: s.size, angle: s.angle }
}
const updatePointsOnPreview = () => {
  const next = currentRange()
  if (lastRange.value) {
    const u = updatePointsForRange(lastRange.value, next, depthPoints.value)
    if (u.kind !== 'same') {
      depthPoints.value = u.points
      selectedPoint.value = -1
    }
  }
  lastRange.value = next
}
/**
 * What Preview will do to the points, shown before pressing it.
 * warning (yellow) when points are lost, otherwise a note (white) when they will move or reset.
 */
const pointsNotice = computed((): { text: string, warning: boolean } | undefined => {
  if (!lastRange.value || !result.value) return undefined
  const u = updatePointsForRange(lastRange.value, currentRange(), depthPoints.value)
  if (u.kind === 'cleared') {
    return u.lost > 0
      ? { text: `The range center or size changed: Preview will reset the area correction points (${u.lost} point(s) lost).`, warning: true }
      : { text: 'The range center or size changed: Preview will reset the area correction points.', warning: false }
  }
  if (u.kind === 'rotated') {
    return u.dropped > 0
      ? { text: `The rotation changed: Preview will rotate the area correction points and drop ${u.dropped} point(s) that fall outside the range.`, warning: true }
      : { text: 'The rotation changed: Preview will rotate the area correction points with the range (none dropped).', warning: false }
  }
  return undefined
})
const showCorrection = ref(true)
watch(showCorrection, v => view?.setShowCorrection(v))
const viewTick = ref(0)
let correctionFrame = 0
const applyCorrection = () => {
  if (correctionFrame) return
  correctionFrame = requestAnimationFrame(() => {
    correctionFrame = 0
    const r = result.value
    if (!view || !r) return
    const active = correctionEnabled.value && depthPoints.value.some(p => p.depth !== 0)
    view.setDepthCorrection(r.grid.side, active ? correctionOnGrid(depthPoints.value, r.grid) : null)
  })
}
watch([correctionEnabled, depthPoints], applyCorrection, { deep: true })

const selectedDepth = computed({
  get: () => depthPoints.value[selectedPoint.value]?.depth ?? 0,
  set: (v: number) => {
    const p = depthPoints.value[selectedPoint.value]
    if (!p) return
    const r = Math.round(v || 0)
    p.depth = Math.min(Math.max(r, -DEPTH_CORRECTION_LIMIT), DEPTH_CORRECTION_LIMIT)
  },
})
const editPoints = computed(() => viewMode.value === '2d' && correctionEnabled.value && !!water.value)
const screenPoints = computed(() => {
  void viewTick.value
  if (!view || !editPoints.value) return []
  return depthPoints.value.map((p, i) => ({ i, p, s: view!.normalizedToScreen(p.x, p.y) }))
})
const localPos = (e: MouseEvent) => {
  const r = viewRef.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const onViewDoubleClick = (e: MouseEvent) => {
  if (!editPoints.value || !view) return
  const { x, y } = localPos(e)
  const n = view.screenToNormalized(x, y)
  if (!n || n.x < 0 || n.x > 1 || n.y < 0 || n.y > 1) return
  depthPoints.value.push({ x: n.x, y: n.y, depth: selectedDepth.value })
  selectedPoint.value = depthPoints.value.length - 1
}
let dragging = -1
const onPointDown = (e: PointerEvent, i: number) => {
  selectedPoint.value = i
  if (i < CORNER_COUNT) return // corners stay at the corners
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  dragging = i
}
const onPointMove = (e: PointerEvent) => {
  if (dragging < 0 || !view) return
  const { x, y } = localPos(e)
  const n = view.screenToNormalized(x, y)
  if (!n) return
  const p = depthPoints.value[dragging]
  p.x = clamp01(n.x)
  p.y = clamp01(n.y)
}
const onPointUp = () => { dragging = -1 }
const removePoint = (i: number) => {
  if (i < CORNER_COUNT) return
  depthPoints.value.splice(i, 1)
  selectedPoint.value = -1
}
const resetPoints = () => {
  depthPoints.value = defaultDepthPoints()
  selectedPoint.value = -1
}
onBeforeUnmount(() => {
  stopErosion()
  cancelAnimationFrame(correctionFrame)
  view?.dispose()
})
</script>

<template>
  <div class="v3-dev">
    <div v-show="result" class="panel preview-panel">
      <div class="row">
        <button :disabled="viewMode === '2d'" @click="viewMode = '2d'">2D</button>
        <button :disabled="viewMode === '3d'" @click="viewMode = '3d'">3D</button>
        <button @click="view?.resetCamera()">Reset view</button>
        <label>Exaggeration
          <input v-model.number="exaggeration" type="number" min="1" max="20" step="1" style="width: 4em" @keydown="blockDecimal">
        </label>
        <label>Colors
          <select v-model="colorPreset">
            <option value="grayscale">Grayscale</option>
            <option value="hypsometric">Hypsometric</option>
          </select>
        </label>
        <label><input v-model="showWater" type="checkbox"> Water surface</label>
        <label><input v-model="showDistance" type="checkbox"> Distance lines (100 m)</label>
      </div>
      <div v-if="pointsNotice" class="row" :class="pointsNotice.warning ? 'warning' : 'stats'">{{ pointsNotice.text }}</div>
      <div class="view-wrap">
        <div ref="viewRef" class="view" @contextmenu.prevent @dblclick="onViewDoubleClick"></div>
        <svg v-if="editPoints" class="points">
          <g v-for="sp in screenPoints" :key="sp.i">
            <template v-if="sp.s">
              <circle
                :cx="sp.s.x"
                :cy="sp.s.y"
                r="6"
                class="handle"
                :class="{ selected: sp.i === selectedPoint, corner: sp.i < CORNER_COUNT }"
                @pointerdown.stop="onPointDown($event, sp.i)"
                @pointermove="onPointMove"
                @pointerup="onPointUp"
                @pointercancel="onPointUp"
                @dblclick.stop
                @contextmenu.prevent.stop="removePoint(sp.i)"
              />
              <text :x="sp.s.x + 9" :y="sp.s.y + 4" class="point-label">{{ sp.p.depth }}</text>
            </template>
          </g>
        </svg>
      </div>
    </div>
    <div class="panel settings-panel">
      <div class="row">
        <label>Source
          <select v-model="sourceId">
            <option value="maptiler">MapTiler</option>
            <option value="mapbox">Mapbox</option>
          </select>
        </label>
        <label>Preview resolution
          <select v-model.number="previewResolution">
            <option :value="512">512</option>
            <option :value="1024">1024</option>
            <option :value="2048">2048</option>
          </select>
        </label>
        <button :disabled="running" @click="run">Preview</button>
        <button :disabled="!running" @click="cancelProxy">Cancel</button>
        <button v-show="result" @click="runParityCheck">Parity check</button>
      </div>
      <div v-if="progress" class="row">{{ progress.phase }}: {{ progress.done }} / {{ progress.total }}</div>
      <div v-if="errorMessage" class="row error">{{ errorMessage }}</div>
      <div v-if="parityText" class="row stats">{{ parityText }}</div>
      <div v-if="result" class="row stats">
        n {{ result.grid.n }} + padding {{ result.grid.padding }} × 2 = {{ result.grid.side }} px,
        {{ result.grid.spacing.toFixed(2) }} m/px, z{{ result.stats.zoom }},
        tiles {{ result.stats.tiles }} (cache {{ result.stats.fromCache }}, parent {{ result.stats.fromParent }}, missing {{ result.stats.missingTiles }}),
        requests {{ result.stats.scheduler.requests }}, retries {{ result.stats.scheduler.retries }},
        {{ (result.stats.scheduler.bytes / 1048576).toFixed(1) }} MB,
        fetch+decode {{ result.stats.ms.fetchDecode.toFixed(0) }} ms
        (avg request {{ avg(result.stats.scheduler.requestMs, result.stats.scheduler.requests) }} ms,
        avg decode {{ avg(result.stats.ms.decode, result.stats.tiles - result.stats.fromCache) }} ms,
        concurrency {{ Object.values(result.stats.scheduler.concurrency).join('/') }}), resample {{ result.stats.ms.resample.toFixed(0) }} ms,
        total {{ result.stats.ms.total.toFixed(0) }} ms{{ result.interim ? ' (interim)' : '' }}
      </div>
      <div v-if="waterError" class="row error">Water: {{ waterError }}</div>
      <div v-if="water" class="row stats">
        water z{{ water.stats.zoom }}, tiles {{ water.stats.tiles }} (cache {{ water.stats.fromCache }}, missing {{ water.stats.missingTiles }}),
        rasterize {{ water.stats.ms.rasterize.toFixed(0) }} ms, distance {{ water.stats.ms.distance.toFixed(0) }} ms,
        thin water {{ water.stats.thinPoints }} points, lines {{ water.stats.lineSegments }} segments, {{ water.stats.ms.thin.toFixed(0) }} ms,
        total {{ water.stats.ms.total.toFixed(0) }} ms
      </div>
      <div v-if="bathymetryError" class="row error">Bathymetry: {{ bathymetryError }}</div>
      <div v-if="bathymetry" class="row stats">
        bathymetry z{{ bathymetry.stats.zoom }}, tiles {{ bathymetry.stats.tiles }} (cache {{ bathymetry.stats.fromCache }}, parent {{ bathymetry.stats.fromParent }}, missing {{ bathymetry.stats.missingTiles }}),
        x{{ (1 / bathymetry.stats.scale).toFixed(1) }} upsampling, resample {{ bathymetry.stats.ms.resample.toFixed(0) }} ms,
        total {{ bathymetry.stats.ms.total.toFixed(0) }} ms
      </div>
      <div v-show="result" class="row">
        <label><input v-model="effects.blur.enabled" type="checkbox"> Blur</label>
        <label>Amount <input v-model.number="effects.blur.amount" type="number" min="0" max="100" step="1" class="num" @keydown="blockDecimal"> %</label>
        <label>Radius <input v-model.number="effects.blur.radius" type="number" min="1" :max="EFFECT_MAX_RADIUS_M" step="1" class="num" @keydown="blockDecimal"> m</label>
        <label>Threshold <input v-model.number="effects.blur.threshold" type="number" :min="-EFFECT_THRESHOLD_LIMIT" :max="EFFECT_THRESHOLD_LIMIT" step="10" class="num" @keydown="blockDecimal"> m</label>
        <label>Fade <input v-model.number="effects.blur.fade" type="number" min="0" :max="EFFECT_FADE_LIMIT" step="10" class="num" @keydown="blockDecimal"> m</label>
      </div>
      <div v-show="result" class="row">
        <label><input v-model="effects.sharpen.enabled" type="checkbox"> Sharpen</label>
        <label>Amount <input v-model.number="effects.sharpen.amount" type="number" min="0" max="200" step="1" class="num" @keydown="blockDecimal"> %</label>
        <label>Radius <input v-model.number="effects.sharpen.radius" type="number" min="1" :max="EFFECT_MAX_RADIUS_M" step="1" class="num" @keydown="blockDecimal"> m</label>
        <label>Threshold <input v-model.number="effects.sharpen.threshold" type="number" :min="-EFFECT_THRESHOLD_LIMIT" :max="EFFECT_THRESHOLD_LIMIT" step="10" class="num" @keydown="blockDecimal"> m</label>
        <label>Fade <input v-model.number="effects.sharpen.fade" type="number" min="0" :max="EFFECT_FADE_LIMIT" step="10" class="num" @keydown="blockDecimal"> m</label>
      </div>
      <div v-show="result" class="row">
        <label><input v-model="effects.noise.enabled" type="checkbox"> Noise</label>
        <label>Amplitude <input v-model.number="effects.noise.amplitude" type="number" min="0" :max="NOISE_LIMITS.amplitude" step="1" class="num" @keydown="blockDecimal"> m</label>
        <label>Scale <input v-model.number="effects.noise.scale" type="number" :min="NOISE_LIMITS.scaleMin" :max="NOISE_LIMITS.scaleMax" step="10" class="num" @keydown="blockDecimal"> m</label>
        <label>Octaves <input v-model.number="effects.noise.octaves" type="number" min="1" :max="NOISE_LIMITS.octaves" step="1" class="num" @keydown="blockDecimal"></label>
        <label>Seed <input v-model.number="effects.noise.seed" type="number" min="0" :max="NOISE_LIMITS.seed" step="1" class="num" @keydown="blockDecimal"></label>
      </div>
      <div v-show="result" class="row">
        <label>Threshold <input v-model.number="effects.noise.threshold" type="number" :min="-NOISE_LIMITS.threshold" :max="NOISE_LIMITS.threshold" step="10" class="num" @keydown="blockDecimal"> m</label>
        <label>Fade <input v-model.number="effects.noise.fade" type="number" min="0" :max="NOISE_LIMITS.fade" step="10" class="num" @keydown="blockDecimal"> m</label>
        <label>Slope <input v-model.number="effects.noise.slope" type="number" min="0" :max="NOISE_LIMITS.slope" step="1" class="num" @keydown="blockDecimal"> °</label>
        <label>Slope fade <input v-model.number="effects.noise.slopeFade" type="number" min="0" :max="NOISE_LIMITS.slopeFade" step="1" class="num" @keydown="blockDecimal"> °</label>
        <label>Shore fade <input v-model.number="effects.noise.shoreFade" type="number" min="0" :max="NOISE_LIMITS.shoreFade" step="10" class="num" @keydown="blockDecimal"> m</label>
      </div>
      <div v-if="effectError" class="row error">{{ effectError }}</div>
      <div v-show="result" class="row">
        <span class="stats">Erosion<span v-if="erosionStale" class="stale-dot" title="Result is out of date"></span></span>
        <label><input v-model="erosion.hydraulic" type="checkbox"> Hydraulic</label>
        <label><input v-model="erosion.thermal" type="checkbox"> Thermal</label>
        <button :disabled="!erosionActive || (!erosionStale && !erosionRunning)" @click="onErosionUpdate">{{ erosionRunning ? 'Cancel' : 'Update' }}</button>
        <span class="stats">{{ erosionRunning ? `Computing ${erosionProgress}` : erosionProgress }}</span>
      </div>
      <div v-show="result" class="row">
        <label>Rain <input v-model.number="erosion.rain" type="number" min="1" :max="EROSION_LIMITS.rain" step="10" class="num" @keydown="blockDecimal"> %</label>
        <label>Max travel <input v-model.number="erosion.maxTravel" type="number" min="1" :max="EROSION_LIMITS.maxTravel" step="10" class="num" @keydown="blockDecimal"> m</label>
        <label>Brush <input v-model.number="erosion.brushRadius" type="number" min="0" :max="EROSION_LIMITS.brushRadius" step="1" class="num" @keydown="blockDecimal"> m</label>
        <label>Strength <input v-model.number="erosion.strength" type="number" min="1" :max="EROSION_LIMITS.strength" step="10" class="num" @keydown="blockDecimal"> %</label>
        <label>Carry <input v-model.number="erosion.carry" type="number" min="1" :max="EROSION_LIMITS.carry" step="10" class="num" @keydown="blockDecimal"> %</label>
        <label>Seed <input v-model.number="erosion.seed" type="number" min="0" :max="EROSION_LIMITS.seed" step="1" class="num" @keydown="blockDecimal"></label>
      </div>
      <div v-show="result" class="row">
        <label>Talus angle <input v-model.number="erosion.talusAngle" type="number" :min="EROSION_LIMITS.talusAngleMin" :max="EROSION_LIMITS.talusAngleMax" step="1" class="num" @keydown="blockDecimal"> °</label>
        <span class="stats">(thermal: only steepness that is not in the source DEM collapses)</span>
      </div>
      <div v-if="erosionError" class="row error">Erosion: {{ erosionError }}</div>
      <div v-show="water" class="row">
        <label><input v-model="stageEnabled" type="checkbox"> Water slope</label>
        <button :disabled="editing === 'ocean'" @click="editing = 'ocean'">Ocean</button>
        <button :disabled="editing === 'fresh'" @click="editing = 'fresh'">Fresh water</button>
        <label>Land offset (common)
          <input v-model.number="stage.landOffset" type="number" min="0" :max="PROFILE_LIMITS.landOffset" step="1" class="num" @keydown="blockDecimal"> m
        </label>
      </div>
      <div v-show="water" class="row">
        <label><input v-model="thinWater" type="checkbox"> Thin water channels</label>
        <label><input v-model="waterLines" type="checkbox"> Water lines</label>
        <label>Line width
          <input v-model.number="lineWidth" type="number" min="1" :max="MAX_LINE_WIDTH_M" step="1" class="num" @keydown="blockDecimal"> m
        </label>
        <label v-for="c in WATERWAY_CLASSES" :key="c"><input v-model="lineClasses" type="checkbox" :value="c"> {{ c }}</label>
        <span class="stats">(classes apply on the next Preview)</span>
      </div>
      <div v-show="water" class="row">
        <label v-if="editing === 'ocean'"><input v-model="useBathymetry" type="checkbox" :disabled="!bathymetry"> Use bathymetry</label>
        <label v-if="editing === 'ocean'" :class="{ unused: oceanDepthUnused }">Depth <input v-model.number="stage.depthOcean" type="number" min="0" step="1" class="num" :disabled="oceanDepthUnused" @keydown="blockDecimal"> m</label>
        <label v-else>Depth <input v-model.number="stage.depthFresh" type="number" min="0" step="1" class="num" @keydown="blockDecimal"> m</label>
        <label>Water width
          <input v-model.number="stage[editing].waterWidth" type="number" min="0" :max="limits.water" step="10" class="num" @keydown="blockDecimal"> m
        </label>
        <label>Land width
          <input v-model.number="stage[editing].landWidth" type="number" min="0" :max="limits.land" step="10" class="num" @keydown="blockDecimal"> m
        </label>
      </div>
      <div v-show="water" class="row">
        <ProfileEditor v-model:water="stage[editing].water" v-model:land="stage[editing].land" />
      </div>
      <div v-show="water" class="row">
        <label><input v-model="correctionEnabled" type="checkbox"> Area depth correction</label>
        <label :class="{ unused: selectedPoint < 0 }">Point
          <input v-model.number="selectedDepth" type="number" :min="-DEPTH_CORRECTION_LIMIT" :max="DEPTH_CORRECTION_LIMIT" step="1" class="num" :disabled="selectedPoint < 0" @keydown="blockDecimal"> m
        </label>
        <button :disabled="selectedPoint < CORNER_COUNT" @click="removePoint(selectedPoint)">Delete point</button>
        <button @click="resetPoints">Reset points</button>
        <label><input v-model="showCorrection" type="checkbox"> Contours (10 m)</label>
        <span class="stats">{{ viewMode === '2d' ? 'Double-click: add, drag: move, right-click: delete' : 'Switch to 2D to edit points' }}</span>
      </div>
      <div v-show="water" class="row">
        <span class="stats">Download</span>
        <label>Format
          <select v-model="dlFormat">
            <option value="png">PNG</option>
            <option value="raw">RAW</option>
          </select>
        </label>
        <label>Max chunk <input v-model.number="dlMaxChunk" type="number" min="256" max="8192" step="256" class="num" @keydown="blockDecimal"> px</label>
        <label>Parallel <input v-model.number="dlParallel" type="number" min="0" max="8" step="1" class="num" @keydown="blockDecimal"> (0: auto)</label>
        <button :disabled="dlRunning || running" @click="runDownload">Download</button>
        <button :disabled="!dlRunning" @click="cancelProxy">Cancel</button>
      </div>
      <div v-if="dlProgress" class="row">
        <div class="dl-grid" :style="{ gridTemplateColumns: `repeat(${dlProgress.cols}, 10px)` }">
          <span v-for="(st, i) in dlProgress.chunks" :key="i" :class="['dl-cell', st]" />
        </div>
        <span class="stats">{{ dlProgress.phase }}{{ dlProgress.step ? `: ${dlProgress.step}` : '' }}</span>
      </div>
      <div v-if="dlError" class="row error">Download: {{ dlError }}</div>
      <div v-if="dlResult" class="row stats">
        {{ dlResult.n }} px, {{ dlResult.chunks }} chunk(s) of {{ dlResult.core }} + padding {{ dlResult.padding }} × 2,
        seam blend ±{{ dlResult.blend }} px, parallel {{ dlResult.parallel }}
        (≈ {{ (dlResult.memory.perChunk / 1048576).toFixed(0) }} MB per chunk, budget {{ (dlResult.memory.budget / 1048576).toFixed(0) }} MB),
        {{ dlResult.min.toFixed(1) }} to {{ dlResult.max.toFixed(1) }} m,
        stages: {{ dlResult.stages.join(', ') || 'none' }},
        fetch {{ (dlResult.ms.fetch / 1000).toFixed(1) }} s, stages {{ (dlResult.ms.stages / 1000).toFixed(1) }} s,
        encode {{ (dlResult.ms.encode / 1000).toFixed(1) }} s, total {{ (dlResult.ms.total / 1000).toFixed(1) }} s
      </div>
    </div>
  </div>
</template>

<style scoped>
.dl-grid {
  display: grid;
  gap: 2px;
}

.dl-cell {
  width: 10px;
  height: 10px;
  background: #555;
}

.dl-cell.fetching {
  background: #c9a227;
}

.dl-cell.processing {
  background: #3a7bd5;
}

.dl-cell.done {
  background: #3f9f4f;
}

/* Layout only; this panel is a temporary developer tool */
.v3-dev {
  position: absolute;
  top: 58px;
  right: 58px;
  z-index: 10;
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 12px;
}

.panel {
  max-height: calc(100vh - 80px);
  overflow-y: auto;
  padding: 8px;
  background: rgb(0 0 0 / 80%);
}

.preview-panel {
  width: 528px;
  flex: none;
}

.settings-panel {
  max-width: 540px;
}

.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 6px;
}

.num {
  width: 4em;
}

label {
  color: #fff;
}

label.unused {
  opacity: 0.4;
}

.stats {
  color: #fff;
}

.error {
  color: #f66;
}

.warning {
  color: #fc6;
}

.stale-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-left: 4px;
  border-radius: 50%;
  background: #f90;
  vertical-align: middle;
}

.view-wrap {
  position: relative;
  width: 512px;
  height: 512px;
  overflow: hidden;
}

.points {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.handle {
  fill: #fff;
  stroke: #333;
  cursor: grab;
  pointer-events: auto;
}

.handle.corner {
  cursor: pointer;
}

.handle.selected {
  fill: #ffcc33;
}

.point-label {
  fill: #fff;
  font-size: 11px;
  paint-order: stroke;
  stroke: #000;
  stroke-width: 3px;
}

.view {
  width: 512px;
  height: 512px;
}

.view :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
