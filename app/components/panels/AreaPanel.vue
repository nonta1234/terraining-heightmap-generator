<script setup lang="ts">
import { areaHeightKm, areaResolutionH, CUSTOM_RESOLUTION, WORLD_PARTITION_CELLS } from '~/utils/const'
import { aspectText, resolutionText } from '~/utils/areaShape'
import { TF3_RATIOS, TF3_SIZES, type Tf3Ratio, type Tf3Size } from '~/utils/tf3'
import { downloadWaterZooms, downloadZooms } from '~/core/dl/zoom'
import { indexedZoomCaps } from '~/core/fetch/regionIndex'
import { stepsAllowed } from '~/core/grid/zoom'
import { fetchZoomText, INTERPOLATION_TEXT, upsamplingText, WATER_DETAIL_TEXT, waterZoomsText, zoomsText } from '~/utils/zoomText'
import { WATER_DETAILS, type Bathymetry, type DemSource, type WaterSource } from '~/types/sources'
import { getSource, usableBathymetry, usableDemSource, usableWaterSource } from '~/core/sources/definitions'
import type { ZoomCaps } from '~/types/fetch'
import { FETCH_ZOOM_OFFSET_MIN, INTERPOLATIONS, UPSAMPLING_STEPS_MAX } from '~/types/grid'
// Map tab panel: Area (preset, world size, resolution, UE World Partition), Land (terrain source, Fetch zoom,
// Upsampling, Interpolation) and Water (water source, Water detail, Bathymetry), then Preview. Values apply on Enter / pick (the grid on the map follows); no map data is fetched until Preview
// (only Mapterhorn's list of regional zooms, once, when it matters: useRegionIndex).
// The center, rotation and zoom are in the header
const session = usePreviewSession()
const stages = usePipelineStages()
/** What Preview will do to the depth correction points (warning only when points are lost, ADR 0007 §4) */
const pointsNotice = computed(() => session.snapshot.value
  ? stages.pointsNotice({ lng: area.lng, lat: area.lat, sizeKm: area.sizeKm, heightKm: areaHeightKm(area), angle: area.angle })
  : undefined)
const { setTab } = useTab()
const download = useDownloadSession()
const edit = useAreaEdit()
const area = useArea()
const apiKeys = useApiKeys()
/** Resolutions of the preset (the unit is drawn by SelectMenu, dimmed) */
const resolutionOptions = computed(() => edit.resolutions.value.map(r => ({ value: r, label: `${r}` })))

// Pixel spacing (sampling): vertex presets put the first and last pixels on the edges, so the size spans
// resolution - 1 intervals; cell-center (CS2) spans resolution intervals. Custom takes the sampling from its setting
const metersPerPixel = computed(() => {
  const n = area.resolution
  const intervals = samplingOf(area) === 'vertex' ? n - 1 : n
  return intervals > 0 ? area.sizeKm * 1000 / intervals : 0
})
// CS2 also downloads the playable area (the centered play square of the grid) at the same resolution
const playableMetersPerPixel = computed(() => {
  if (area.preset !== 'cs2') return undefined
  const play = mapSpec[area.preset].grid.play
  return play ? metersPerPixel.value * play : undefined
})

/** CS1 / CS2 / Citystate Metropolis have one resolution; TF3 takes it from the map size and ratio, UE World Partition from the cells */
const resolutionFixed = computed(() => area.preset === 'tf3' || edit.resolutions.value.length === 1 || area.worldPartition)

// TF3: the map size and ratio as chosen in the game
const tf3Size = computed({
  get: () => edit.tf3Shape.value.size,
  set: (v: Tf3Size) => edit.changeTf3(v, edit.tf3Shape.value.ratio),
})
const tf3Ratio = computed({
  get: () => edit.tf3Shape.value.ratio,
  set: (v: Tf3Ratio) => edit.changeTf3(edit.tf3Shape.value.size, v),
})

/** Full names of the games; mapSpec has the short ones */
const presetOptions = [
  { value: 'cs1', label: 'Cities: Skylines' },
  { value: 'cs2', label: 'Cities: Skylines II' },
  { value: 'csm', label: 'Citystate Metropolis' },
  { value: 'tf3', label: 'Transport Fever 3' },
  { value: 'unity', label: 'Unity' },
  { value: 'ue', label: 'Unreal Engine' },
  { value: 'custom', label: 'Custom' },
]

const isCustom = computed(() => area.preset === 'custom')
/** The height can differ from the width: both are shown */
const hasHeight = computed(() => isCustom.value || area.preset === 'tf3')
/** Custom: the shape of the area, from the resolutions */
const aspect = computed(() => aspectText(area.resolution, area.resolutionH, samplingOf(area)))
const samplingOptions = [
  { value: 'vertex', label: 'Vertex' },
  { value: 'cell-center', label: 'Cell center' },
]

/** MapTiler and Mapbox need the user's key (Settings): without it they are listed but cannot be chosen. Mapterhorn
 * needs no key */
const hasMapboxKey = computed(() => !!apiKeys.mapbox)
/** MapTiler's options need the user's MapTiler key; the defaults (Mapterhorn, OpenFreeMap, Mapzen) need none, so
 * Preview works without any key (ADR 0023) */
const hasMaptilerKey = computed(() => !!apiKeys.maptiler)
const sourceOptions = computed(() => [
  { value: 'mapterhorn', label: 'Mapterhorn' },
  { value: 'maptiler', label: 'MapTiler', disabled: !hasMaptilerKey.value },
  { value: 'mapbox', label: 'Mapbox', disabled: !hasMapboxKey.value },
])
/** A choice whose key is missing (from a loaded project) shows what the Preview uses instead */
const source = computed({
  get: (): DemSource => usableDemSource(area.demSource, apiKeys),
  set: (v: DemSource) => {
    area.demSource = v
  },
})

const gridInput = computed(() => ({
  lng: area.lng,
  lat: area.lat,
  sizeKm: area.sizeKm,
  angle: area.angle,
  outputResolution: area.resolution,
  outputResolutionH: areaResolutionH(area),
  previewResolution: area.resolution,
  sampling: samplingOf(area),
  paddingMeters: 0,
}))
/** Zooms of the output under the given ceilings (CS2: of the playable map, the finer one) */
const zoomsUnder = (zoomCaps: ZoomCaps | undefined) => downloadZooms({
  grid: gridInput.value,
  sourceId: source.value,
  zoomCaps,
  upsampling: { fetchZoomOffset: area.fetchZoomOffset, steps: area.upsamplingSteps },
  cs2: area.preset === 'cs2',
})[0]!
// The regional max zooms of Mapterhorn, only when the output needs more than every place has
const regionIndex = useRegionIndex(() => zoomsUnder(undefined).target > getSource(source.value).maxZoom ? source.value : undefined)
/** What the last Preview found, when it was of this area; else the list; else (no list) the zoom that every place has */
const zooms = computed(() => {
  const previewed = !session.changes.value.some(c => c === 'area' || c === 'terrain source')
  const list = regionIndex(source.value)
  return zoomsUnder((previewed ? session.snapshot.value?.zoomCaps : undefined)
    ?? (list && indexedZoomCaps(getSource(source.value), list, gridInput.value, area.preset === 'cs2')))
})
const fetchZoomOptions = Array.from({ length: 1 - FETCH_ZOOM_OFFSET_MIN }, (_, i) => ({ value: -i, label: fetchZoomText(-i) }))
/** Factors that would go too far past the target cannot be chosen */
const upsamplingOptions = computed(() => Array.from({ length: UPSAMPLING_STEPS_MAX + 1 }, (_, steps) =>
  ({ value: steps, label: upsamplingText(steps), disabled: steps > 0 && !stepsAllowed(zooms.value, steps) })))
const interpolationOptions = INTERPOLATIONS.map(value => ({ value, label: INTERPOLATION_TEXT[value] }))

/** Water polygons and lines: OpenFreeMap needs no key, MapTiler the user's; both serve the same data (ADR 0023) */
const waterSourceOptions = computed(() => [
  { value: 'openfreemap', label: 'OpenFreeMap' },
  { value: 'maptiler', label: 'MapTiler', disabled: !hasMaptilerKey.value },
])
const waterSource = computed({
  get: (): WaterSource => usableWaterSource(area.waterSource, apiKeys),
  set: (v: WaterSource) => {
    area.waterSource = v
  },
})

const waterDetailOptions = WATER_DETAILS.map(value => ({ value, label: WATER_DETAIL_TEXT[value] }))
const waterZooms = computed(() => downloadWaterZooms({ grid: gridInput.value, waterSource: waterSource.value, waterDetail: area.waterDetail, cs2: area.preset === 'cs2' }))

/** Seabed of the ocean: None takes the fixed depth of the water stage; Mapzen needs no key, MapTiler the user's (ADR 0023) */
const bathymetryOptions = computed(() => [
  { value: 'none', label: 'None' },
  { value: 'mapzen', label: 'Mapzen' },
  { value: 'maptiler', label: 'MapTiler', disabled: !hasMaptilerKey.value },
])
const bathymetry = computed({
  get: (): Bathymetry => usableBathymetry(area.bathymetry, apiKeys),
  set: (v: Bathymetry) => {
    area.bathymetry = v
  },
})

// A key the Settings tab found refused, when a chosen source uses it (only keys checked in this page; Preview stays
// possible, the check may be stale)
const keyCheck = useKeyCheck()
const usesMaptiler = computed(() => source.value === 'maptiler' || waterSource.value === 'maptiler' || bathymetry.value === 'maptiler')
const refusedKey = computed((): { text: string, field: string } | null => {
  const mt = apiKeys.maptiler
  if (usesMaptiler.value && mt && keyCheck.knownAnswer('maptiler', mt) === 'refused') {
    return { text: 'MapTiler refused this key. Check it in Settings.', field: 'key-maptiler' }
  }
  const mb = apiKeys.mapbox
  if (source.value === 'mapbox' && mb) {
    const a = keyCheck.knownAnswer('mapbox', mb)
    if (a === 'refused') return { text: 'Mapbox refused this token. Check it in Settings.', field: 'key-mapbox' }
    if (a === 'restricted') return { text: 'Mapbox does not allow this token for the terrain from this site. Check it in Settings.', field: 'key-mapbox' }
  }
  return null
})
const openKeySettings = async (field: string) => {
  setTab('settings')
  await nextTick()
  document.getElementById(field)?.focus()
}
const onPreview = () => {
  if (session.busy.value) {
    session.cancel()
    return
  }
  // The preview opens on the Modify tab (ADR 0008)
  setTab('modify')
  void session.start()
}
</script>

<template>
  <div class="area-panel">
    <div class="sections">
      <div class="section">
        <div class="section-head">
          <h2 class="section-title"><SectionIcon name="cropFree" />Area<HelpTip label="Area">The area the heightmap is made of. Pick a preset for the game (its size and resolution), then move and rotate the frame on the map, or type the center and rotation in the header. Elsewhere the games go by their short names: CS1, CS2, TF3, CSM and UE. With Transport Fever 3, pick the map size and ratio of the game (Tiny, Huge, Megalomaniac and Gigantomaniac are experimental there and must be enabled in its settings.lua). With Custom, the two resolutions set the shape (up to 8:1) and the pixels stay square: changing one world size changes the other. No terrain is fetched until Preview.</HelpTip></h2>
        </div>
        <div class="rows">
          <label class="row" for="preset">
            <span class="label">Preset</span>
            <SelectMenu id="preset" v-model="area.preset" class="control" :options="presetOptions" @change="edit.changePreset()" />
          </label>
          <template v-if="area.preset === 'tf3'">
            <label class="row" for="tf3-size">
              <span class="label">Map size</span>
              <SelectMenu id="tf3-size" v-model="tf3Size" class="control" :options="[...TF3_SIZES]" />
            </label>
            <label class="row" for="tf3-ratio">
              <span class="label">Ratio</span>
              <SelectMenu id="tf3-ratio" v-model="tf3Ratio" class="control" :options="[...TF3_RATIOS]" />
            </label>
          </template>
          <div class="row">
            <label class="label" for="size">{{ hasHeight ? 'World size (w)' : 'World size' }}</label>
            <div class="control with-action">
              <NumberInput
                v-model="area.sizeKm"
                input-id="size"
                class="field"
                :min="edit.sizeRange.value.min"
                :max="edit.sizeRange.value.max"
                :step="0.001"
                unit="km"
                @change="edit.changeSize"
              />
              <button type="button" class="icon-button" title="Reset to the preset size" aria-label="Reset world size" @click="edit.resetSize()">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              </button>
            </div>
          </div>
          <div v-if="hasHeight" class="row">
            <label class="label" for="size-h">World size (h)</label>
            <NumberInput
              :model-value="edit.heightKm.value"
              input-id="size-h"
              class="control field"
              :min="edit.heightRange.value.min"
              :max="edit.heightRange.value.max"
              :step="0.001"
              unit="km"
              @change="edit.changeHeight"
            />
          </div>
          <template v-if="area.preset === 'ue'">
            <div class="row">
              <label class="label" for="wp">World Partition</label>
              <ToggleSwitch v-model="area.worldPartition" name="wp" class="control switch" @change="edit.changeWorldPartition()" />
            </div>
            <div v-if="area.worldPartition" class="row">
              <label class="label" for="cells">Cells</label>
              <NumberInput v-model="area.worldPartitionCells" input-id="cells" class="control field" :min="WORLD_PARTITION_CELLS.min" :max="WORLD_PARTITION_CELLS.max" :step="1" @change="edit.changeCells()" />
            </div>
          </template>
          <template v-if="isCustom">
            <!-- Custom: any resolution and pixel placement (user decision 2026-12-06), a rectangle too (2026-12-16) -->
            <div class="row">
              <label class="label" for="resolution">Resolution (w)</label>
              <NumberInput
                v-model="area.resolution"
                input-id="resolution"
                class="control field"
                :min="CUSTOM_RESOLUTION.min"
                :max="CUSTOM_RESOLUTION.max"
                :step="1"
                unit="px"
                @change="edit.changeResolutionW()"
              />
            </div>
            <div class="row">
              <label class="label" for="resolution-h">Resolution (h)</label>
              <NumberInput
                v-model="area.resolutionH"
                input-id="resolution-h"
                class="control field"
                :min="CUSTOM_RESOLUTION.min"
                :max="CUSTOM_RESOLUTION.max"
                :step="1"
                unit="px"
                @change="edit.changeResolutionH()"
              />
            </div>
            <div class="row">
              <span class="label">Aspect ratio</span>
              <span class="control readout num">{{ aspect }}</span>
            </div>
            <label class="row" for="sampling">
              <span class="label">Sampling</span>
              <SelectMenu id="sampling" v-model="area.customSampling" class="control" :options="samplingOptions" @change="edit.reshape()" />
            </label>
          </template>
          <div v-else class="row">
            <label v-if="!resolutionFixed" class="label" for="resolution">Resolution</label>
            <span v-else class="label">Resolution</span>
            <!-- Fixed by the game for CS1 / CS2 / Citystate Metropolis, by the map size and ratio for TF3, and by the cells with UE World Partition: shown, not editable -->
            <span v-if="resolutionFixed" class="control readout num">{{ resolutionText(area.resolution, areaResolutionH(area)) }}<span class="unit">px</span></span>
            <SelectMenu v-else id="resolution" v-model="area.resolution" class="control num" :options="resolutionOptions" unit="px" />
          </div>
          <div class="row">
            <span class="label">Distance per pixel</span>
            <span class="control readout num">{{ metersPerPixel.toFixed(2) }}<template v-if="playableMetersPerPixel !== undefined"> ({{ playableMetersPerPixel.toFixed(2) }})</template><span class="unit">m/px</span></span>
          </div>
        </div>
      </div>
      <div class="section">
        <div class="section-head">
          <h2 class="section-title"><SectionIcon name="landscape" />Land<HelpTip label="Land">Terrain source: where the heights come from. MapTiler and Mapbox need their key in Settings. Fetch zoom: Auto fetches the zoom the output needs (Target), or the source's highest where that is lower. −1 to −3 fetch that many zooms lower: use them when a grid pattern or steps show: those tiles are coarse data, only stretched. Upsampling: generates detail from the fetched zoom up, x2 per zoom; the detail is plausible, not measured. Short of the target, the rest is interpolated; past it, the terrain is oversampled and shrunk back. Interpolation: how heights between the source's pixels are found. Bicubic suits most places; Bicubic (sharp) and Lanczos keep edges crisper but can overshoot next to cliffs, and Bilinear never overshoots but can show creases. It matters most where the source is coarser than the output. The line below them shows the zooms of the download, with the target as a fraction: it depends on the size, the resolution and the latitude, and tiles come in whole zooms only; the preview may stop at a lower zoom, as its resolution needs (see the status bar). Mapterhorn has higher zooms in some regions; Preview may find that a place has less than its region.</HelpTip></h2>
        </div>
        <div class="rows">
          <div class="row">
            <label class="label" for="source">Terrain source</label>
            <SelectMenu id="source" v-model="source" class="control" :options="sourceOptions" />
          </div>
          <!-- Fetch zoom and Upsampling (ADR 0029); the Upsampling parameters are on the Settings tab -->
          <div class="row">
            <label class="label" for="fetch-zoom">Fetch zoom</label>
            <SelectMenu id="fetch-zoom" v-model="area.fetchZoomOffset" class="control" :options="fetchZoomOptions" />
          </div>
          <div class="row">
            <label class="label" for="upsampling">Upsampling</label>
            <SelectMenu id="upsampling" v-model="area.upsamplingSteps" class="control" :options="upsamplingOptions" />
          </div>
          <div class="row">
            <label class="label" for="interpolation">Interpolation</label>
            <SelectMenu id="interpolation" v-model="area.interpolation" class="control" :options="interpolationOptions" />
          </div>
          <p class="zooms">{{ zoomsText(zooms) }}</p>
        </div>
      </div>
      <div class="section">
        <div class="section-head">
          <h2 class="section-title"><SectionIcon name="water" />Water<HelpTip label="Water">Water source: where the oceans, lakes and rivers come from (the same OpenStreetMap data from either). Water detail: how fine the water tiles are. Higher keeps more small water and narrow channels and follows the shorelines more closely, but fetches more tiles; the line below shows the zoom of the download. Mid is one zoom above Low, High goes as far up as it can (zoom 14 at most). Both stop at about 250 tiles per map, so a large area may get the same zoom from two settings. Bathymetry: the measured seafloor for the ocean instead of a fixed depth (None). Mapzen needs no key; MapTiler is finer in places. MapTiler needs its key in Settings.</HelpTip></h2>
        </div>
        <div class="rows">
          <div class="row">
            <label class="label" for="water-source">Water source</label>
            <SelectMenu id="water-source" v-model="waterSource" class="control" :options="waterSourceOptions" />
          </div>
          <div class="row">
            <label class="label" for="water-detail">Water detail</label>
            <SelectMenu id="water-detail" v-model="area.waterDetail" class="control" :options="waterDetailOptions" />
          </div>
          <p class="zooms">{{ waterZoomsText(waterZooms) }}</p>
          <div class="row">
            <label class="label" for="bathymetry">Bathymetry</label>
            <SelectMenu id="bathymetry" v-model="bathymetry" class="control" :options="bathymetryOptions" />
          </div>
        </div>
      </div>
    </div>
    <p v-if="session.previewOutdated.value" class="notice notice-card" role="status">
      {{ session.changesText.value }}. Modify and Download keep the last preview until you press Preview.
    </p>
    <p v-if="pointsNotice" class="notice notice-card warning" role="status">{{ pointsNotice.text }}</p>
    <div v-if="refusedKey && !session.busy.value" class="notice notice-card warning key-notice" role="status">
      <p>{{ refusedKey.text }}</p>
      <button type="button" class="tonal-button" @click="openKeySettings(refusedKey.field)">
        Open Settings
      </button>
    </div>
    <button
      type="button"
      class="preview-button"
      :disabled="download.running.value"
      :aria-describedby="download.running.value ? 'preview-disabled-reason' : undefined"
      @click="onPreview"
    >
      {{ session.busy.value ? 'Cancel' : 'Preview' }}
    </button>
    <p v-if="download.running.value" id="preview-disabled-reason" class="notice notice-card">
      Preview is not available during a download.
    </p>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;

.area-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

// Area, Land and Water (user decision 2026-12-29), parted like the sections of the other panels
.sections {
  display: flex;
  flex-direction: column;
  gap: 2rem;
}

@include panel.controls;
@include panel.sections;

// One label width for the three sections (the longest label, "Distance per pixel"), so their controls line up
.rows {
  grid-template-columns: 7.5rem minmax(0, 1fr);
}

// Under the two settings it is about, over both columns
.zooms {
  grid-column: 1 / -1;
  margin: 0;
  color: var(--md-sys-color-on-surface-variant);
  font-size: .875em;
}

.notice.warning {
  color: var(--md-custom-color-edit);
}

.notice {
  color: var(--md-sys-color-on-surface-variant);
}

// The reason and its button, one under the other (the button keeps its own width)
.key-notice {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: .5rem;

  p {
    margin: 0;
  }
}

// 1rem more than the panel's gap above it, 2rem in all: as much as the sections have (user decision 2026-12-29)
.preview-button {
  margin-top: 1rem;
  border: none;
  font: inherit;
  // The main action keeps 16px above the 14px base
  font-size: 16px;
  font-weight: 700;
  color: var(--md-sys-color-on-primary);
  background-color: var(--md-sys-color-primary);
  padding: .625rem 1.5rem;
  border-radius: 9999px;
  cursor: pointer;

  // M3 disabled: on-surface at 12% (container) and 38% (content)
  &:disabled {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 12%, transparent);
    cursor: default;
  }
}
</style>
