<script setup lang="ts">
import { CUSTOM_RESOLUTION } from '~/utils/const'
// Map tab panel: the area (preset, world size, resolution, UE World Partition), the terrain source and Bathymetry,
// then Preview. Values apply on Enter / pick (the grid on the map follows); nothing is fetched until Preview.
// The center, rotation and zoom are in the header
const mapbox = useMapbox()
const session = usePreviewSession()
const stages = usePipelineStages()
/** What Preview will do to the depth correction points (warning only when points are lost, ADR 0007 §4) */
const pointsNotice = computed(() => session.snapshot.value
  ? stages.pointsNotice({ lng: s.value.lng, lat: s.value.lat, sizeKm: s.value.size, angle: s.value.angle })
  : undefined)
const { setPhase } = useV3Phase()
const download = useDownloadSession()
const area = useAreaEdit()
/** Resolutions of the preset (the unit is drawn by SelectMenu, dimmed) */
const resolutionOptions = computed(() => area.resolutions.value.map(r => ({ value: r, label: `${r}` })))

const s = computed(() => mapbox.value.settings)
// Pixel spacing (sampling): vertex presets put the first and last pixels on the edges, so the size spans
// resolution - 1 intervals; cell-center (CS2) spans resolution intervals. Custom takes the sampling from its setting
const metersPerPixel = computed(() => {
  const n = s.value.resolution
  const intervals = samplingOf(s.value) === 'vertex' ? n - 1 : n
  return intervals > 0 ? s.value.size * 1000 / intervals : 0
})

/** CS1 / CS2 have one resolution; UE World Partition takes it from the cells */
const resolutionFixed = computed(() => s.value.gridInfo === 'cs1' || s.value.gridInfo === 'cs2' || s.value.worldPartition)

const presetOptions = [
  { value: 'cs1', label: 'CS1' },
  { value: 'cs2', label: 'CS2' },
  { value: 'unity', label: 'Unity' },
  { value: 'ue', label: 'UE' },
  { value: 'custom', label: 'Custom' },
]

const isCustom = computed(() => s.value.gridInfo === 'custom')
const samplingOptions = [
  { value: 'vertex', label: 'Vertex' },
  { value: 'cell-center', label: 'Cell center' },
]

/** Mapbox needs the user's Mapbox key (Settings); without it only MapTiler is offered */
const hasMapboxKey = computed(() => !!s.value.accessToken)
const sourceOptions = computed(() => hasMapboxKey.value
  ? [{ value: 'maptiler', label: 'MapTiler' }, { value: 'mapbox', label: 'Mapbox' }]
  : [{ value: 'maptiler', label: 'MapTiler' }])
const source = computed({
  get: () => s.value.useMapbox && hasMapboxKey.value ? 'mapbox' : 'maptiler',
  set: (v: string) => {
    s.value.useMapbox = v === 'mapbox'
  },
})

/** The terrain, the water and the search need the user's MapTiler key: without it Preview cannot work, so it is
 * disabled and the panel points to Settings instead of letting the first Preview fail with a 403 */
const hasMaptilerKey = computed(() => !!s.value.accessTokenMT)
// A key the Settings tab found refused (only keys checked in this page; Preview stays possible, the check may be stale)
const keyCheck = useKeyCheck()
const refusedKey = computed(() => {
  const mt = s.value.accessTokenMT
  if (mt && keyCheck.knownAnswer('maptiler', mt) === 'refused') return 'MapTiler refused this key. Check it in Settings.'
  const mb = s.value.accessToken
  if (source.value === 'mapbox' && mb) {
    const a = keyCheck.knownAnswer('mapbox', mb)
    if (a === 'refused') return 'Mapbox refused this token. Check it in Settings.'
    if (a === 'restricted') return 'Mapbox does not allow this token for the terrain from this site. Check it in Settings.'
  }
  return ''
})
const openKeySettings = async () => {
  setPhase('settings')
  await nextTick()
  document.getElementById('v3-key-maptiler')?.focus()
}
const onPreview = () => {
  if (session.busy.value) {
    session.cancel()
    return
  }
  // The preview opens on the Modify tab (ADR 0008)
  setPhase('modify')
  void session.start()
}
</script>

<template>
  <div class="area-panel">
    <h2 class="title"><SectionIcon name="cropFree" />Area<HelpTip label="Area">The area the heightmap is made of. Pick a preset for the game (its size and resolution), then move and rotate the frame on the map, or type the center and rotation in the header. Terrain source: where the heights come from. Bathymetry: the measured seafloor for the ocean instead of a fixed depth. Nothing is fetched until Preview.</HelpTip></h2>
    <div class="rows">
      <label class="row" for="v3-preset">
        <span class="label">Preset</span>
        <SelectMenu id="v3-preset" v-model="mapbox.settings.gridInfo" class="control" :options="presetOptions" @change="area.changePreset()" />
      </label>
      <div class="row">
        <label class="label" for="v3-size">World size</label>
        <div class="control with-action">
          <NumberInput
            v-model="mapbox.settings.size"
            input-id="v3-size"
            class="field"
            :min="area.minSize.value"
            :max="area.maxSize.value"
            :step="0.001"
            unit="km"
            @change="area.changeSize"
          />
          <button type="button" class="icon-button" title="Reset to the preset size" aria-label="Reset world size" @click="area.resetSize()">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </div>
      </div>
      <template v-if="mapbox.settings.gridInfo === 'ue'">
        <div class="row">
          <label class="label" for="v3-wp">World Partition</label>
          <ToggleSwitch v-model="mapbox.settings.worldPartition" name="v3-wp" class="control switch" @change="area.changeWorldPartition()" />
        </div>
        <div v-if="mapbox.settings.worldPartition" class="row">
          <label class="label" for="v3-cells">Cells</label>
          <NumberInput v-model="mapbox.settings.wpCells" input-id="v3-cells" class="control field" :min="1" :max="32" :step="1" @change="area.changeCells()" />
        </div>
      </template>
      <template v-if="isCustom">
        <!-- Custom: any resolution and pixel placement (user decision 2026-12-06) -->
        <div class="row">
          <label class="label" for="v3-resolution">Resolution</label>
          <NumberInput
            v-model="mapbox.settings.resolution"
            input-id="v3-resolution"
            class="control field"
            :min="CUSTOM_RESOLUTION.min"
            :max="CUSTOM_RESOLUTION.max"
            :step="1"
            unit="px"
            @change="area.saveArea()"
          />
        </div>
        <label class="row" for="v3-sampling">
          <span class="label">Sampling</span>
          <SelectMenu id="v3-sampling" v-model="mapbox.settings.customSampling" class="control" :options="samplingOptions" @change="area.saveArea()" />
        </label>
      </template>
      <div v-else class="row">
        <label v-if="!resolutionFixed" class="label" for="v3-resolution">Resolution</label>
        <span v-else class="label">Resolution</span>
        <!-- Fixed by the game for CS1 / CS2, and by the cells with UE World Partition: shown, not editable -->
        <span v-if="resolutionFixed" class="control readout num">{{ s.resolution }}<span class="unit">px</span></span>
        <SelectMenu v-else id="v3-resolution" v-model="mapbox.settings.resolution" class="control num" :options="resolutionOptions" unit="px" />
      </div>
      <div class="row">
        <span class="label">Distance per pixel</span>
        <span class="control readout num">{{ metersPerPixel.toFixed(2) }}<span class="unit">m/px</span></span>
      </div>
      <div class="row">
        <label class="label" for="v3-source">Terrain source</label>
        <SelectMenu id="v3-source" v-model="source" class="control" :options="sourceOptions" />
      </div>
      <div class="row">
        <label class="label" for="v3-bathymetry">Bathymetry</label>
        <ToggleSwitch v-model="mapbox.settings.actualSeafloor" name="v3-bathymetry" class="control switch" />
      </div>
    </div>
    <p v-if="session.previewOutdated.value" class="notice notice-card" role="status">
      {{ session.changesText.value }}. Modify and Download keep the last preview until you press Preview.
    </p>
    <p v-if="pointsNotice" class="notice notice-card warning" role="status">{{ pointsNotice.text }}</p>
    <!-- No MapTiler key: Preview is disabled with the reason, and the way to the key (Cancel stays usable) -->
    <div v-if="!hasMaptilerKey && !session.busy.value" id="preview-key-reason" class="notice notice-card key-notice" role="status">
      <p>Preview needs a MapTiler API key. Add your key in Settings.</p>
      <button type="button" class="tonal-button" @click="openKeySettings">
        Open Settings
      </button>
    </div>
    <div v-else-if="refusedKey && !session.busy.value" class="notice notice-card warning key-notice" role="status">
      <p>{{ refusedKey }}</p>
      <button type="button" class="tonal-button" @click="openKeySettings">
        Open Settings
      </button>
    </div>
    <button
      type="button"
      class="preview-button"
      :disabled="download.running.value || (!hasMaptilerKey && !session.busy.value)"
      :aria-describedby="download.running.value ? 'preview-disabled-reason' : !hasMaptilerKey ? 'preview-key-reason' : undefined"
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
@use "@/assets/scss/v3-panel" as panel;

.area-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

// Same as the other panels' section heads: 2.25rem high, centered, the icon beside the text; the rows still start
// .5rem under it, where the other panels' rows do (the panel's gap is 1rem)
.title {
  display: flex;
  align-items: center;
  min-height: 2.25rem;
  margin: 0 0 -.5rem;
  font-size: 1rem;
  font-weight: 700;
}

@include panel.controls;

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

.preview-button {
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
