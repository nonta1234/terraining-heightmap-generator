<script setup lang="ts">
// Temporary developer panel for the Ver3 fetch phase (ADR 0017 / 0018 / 0012).
// Uses the Ver2 map settings for the range and rotation. Open the app with ?v3=true.
import { buildBathymetry, buildProxy, buildWater, cancelProxy, type BathymetryResult, type ProxyProgress, type ProxyResult, type WaterResult } from '~/core/fetchClient'
import { proxyPaddingMeters } from '~/core/proxy/padding'
import type { WaterStageParams } from '~/core/preview/TerrainView'
import { PROFILE_LIMITS, PROFILE_PRESETS } from '~/core/water/profile'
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
  const gridType = s.gridInfo === 'cs2play' ? 'cs2' : s.gridInfo
  const grid = {
    lng: s.lng,
    lat: s.lat,
    sizeKm: s.size,
    angle: s.angle,
    outputResolution: s.resolution,
    previewResolution: previewResolution.value,
    sampling: (mapSpec[gridType].correction === 1 ? 'vertex' : 'cell-center') as 'vertex' | 'cell-center',
    paddingMeters: proxyPaddingMeters(),
  }
  const keys = { maptiler: s.accessTokenMT, mapbox: s.accessToken }
  try {
    const proxyPromise = buildProxy(
      { grid, sourceId: sourceId.value, keys },
      (p) => { progress.value = p },
      (r) => { show(r) },
    )
    // Water polygons come from MapTiler regardless of the terrain source (ADR 0005, user decision 2026-12-04)
    buildWater({ grid, keys })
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
    }
    view.setProxy(r.grid, r.data)
    applyWater()
    applyBathymetry()
  } catch (error) {
    errorMessage.value = (error as Error).message
  }
}

const showWater = ref(true)
const showDistance = ref(false)

/** Show the water layers once both the proxy and the water fields are there (same grid) */
const applyWater = () => {
  const w = water.value
  if (!view || !w || !result.value || result.value.grid.side !== w.grid.side) return
  view.setWater(w.grid.side, w)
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
onBeforeUnmount(() => view?.dispose())
</script>

<template>
  <div class="v3-proxy-preview">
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
    </div>
    <div v-if="progress" class="row">{{ progress.phase }}: {{ progress.done }} / {{ progress.total }}</div>
    <div v-if="errorMessage" class="row error">{{ errorMessage }}</div>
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
      total {{ water.stats.ms.total.toFixed(0) }} ms
    </div>
    <div v-if="bathymetryError" class="row error">Bathymetry: {{ bathymetryError }}</div>
    <div v-if="bathymetry" class="row stats">
      bathymetry z{{ bathymetry.stats.zoom }}, tiles {{ bathymetry.stats.tiles }} (cache {{ bathymetry.stats.fromCache }}, parent {{ bathymetry.stats.fromParent }}, missing {{ bathymetry.stats.missingTiles }}),
      x{{ (1 / bathymetry.stats.scale).toFixed(1) }} upsampling, resample {{ bathymetry.stats.ms.resample.toFixed(0) }} ms,
      total {{ bathymetry.stats.ms.total.toFixed(0) }} ms
    </div>
    <div v-show="result" class="row">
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
    <div v-show="water" class="row">
      <label><input v-model="stageEnabled" type="checkbox"> Water slope</label>
      <button :disabled="editing === 'ocean'" @click="editing = 'ocean'">Ocean</button>
      <button :disabled="editing === 'fresh'" @click="editing = 'fresh'">Fresh water</button>
      <label>Land offset (common)
        <input v-model.number="stage.landOffset" type="number" min="0" :max="PROFILE_LIMITS.landOffset" step="1" class="num" @keydown="blockDecimal"> m
      </label>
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
    <div v-show="result" ref="viewRef" class="view" @contextmenu.prevent></div>
  </div>
</template>

<style scoped>
/* Layout only; this panel is a temporary developer tool */
.v3-proxy-preview {
  position: absolute;
  top: 58px;
  right: 58px;
  z-index: 10;
  max-width: 540px;
  max-height: calc(100vh - 80px);
  overflow-y: auto;
  padding: 8px;
  background: rgb(0 0 0 / 80%);
  font-size: 12px;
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
