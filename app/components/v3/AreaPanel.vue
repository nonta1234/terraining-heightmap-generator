<script setup lang="ts">
import { CUSTOM_RESOLUTION } from '~/utils/const'
// Map tab panel: the area (preset, world size, resolution, UE World Partition), the terrain source and Bathymetry,
// then Preview. Values apply on Enter / pick (the grid on the map follows); nothing is fetched until Preview.
// The center, rotation and zoom are in the header
const mapbox = useMapbox()
const session = usePreviewSession()
const { setPhase } = useV3Phase()
const download = useDownloadSession()
const area = useAreaEdit()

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
    <h2 class="title">Area</h2>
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
        <span v-if="resolutionFixed" class="control readout num">{{ s.resolution }} <span class="unit">px</span></span>
        <SelectMenu v-else id="v3-resolution" v-model="mapbox.settings.resolution" class="control num" :options="area.resolutions.value" />
      </div>
      <div class="row">
        <span class="label">Distance per pixel</span>
        <span class="control readout num">{{ metersPerPixel.toFixed(2) }} <span class="unit">m/px</span></span>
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
    <p v-if="session.areaChanged.value" class="notice" role="status">
      Changed since the last preview. Modify and Download keep the last preview until you press Preview.
    </p>
    <button
      type="button"
      class="preview-button"
      :disabled="download.running.value"
      :aria-describedby="download.running.value ? 'preview-disabled-reason' : undefined"
      @click="onPreview"
    >
      {{ session.busy.value ? 'Cancel' : 'Preview' }}
    </button>
    <p v-if="download.running.value" id="preview-disabled-reason" class="notice">
      Preview is not available during a download.
    </p>
  </div>
</template>

<style lang="scss" scoped>
.area-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.title {
  font-size: 1rem;
  font-weight: 700;
}

// Label on the left, control on the right (layout A, user decision 2026-12-06)
// Every row is the height of one field, so a row keeps its height when its control changes kind (a select becoming a
// read-only value for CS1 / CS2, a switch, a readout)
.rows {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  grid-auto-rows: 2.25rem;
  align-items: center;
  gap: .5rem 1rem;
}

.row {
  display: contents;
}

.label {
  color: var(--md-sys-color-on-surface-variant);
}

.control {
  min-width: 0;
}

.switch {
  justify-self: end;
}

.readout {
  padding: 0 .75rem;
  color: var(--md-sys-color-on-surface);

  // Same unit color as in the fields
  .unit {
    color: var(--md-sys-color-on-surface-variant);
  }
}

.with-action {
  display: flex;
  align-items: center;
  gap: .25rem;

  .field {
    flex: 1 1 auto;
  }
}

// Same frame as the header fields (outline-variant pill, primary on focus, orange text while not committed)
.field,
.control:deep(.select-menu-box) {
  height: 2.25rem;
  padding: 0 .75rem;
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font: inherit;

  &:focus-within,
  &:focus {
    border-color: var(--md-sys-color-primary);
    background: transparent;
  }
}

// The selected label sits on the vertical center like the number fields
.control:deep(.select-menu-box) {
  display: flex;
  align-items: center;

  .selected-item {
    height: auto;
    padding-left: 0;
  }

  &.caret::after {
    top: 50%;
    right: .875rem;
    transform: translateY(-50%);
  }
}

.field {
  display: flex;
  align-items: center;
  gap: .25rem;

  // Left-aligned in the side panel (user decision 2026-12-06); the header fields stay right-aligned
  :deep(.input) {
    color: var(--md-sys-color-on-surface);
    font: inherit;
    font-variant-numeric: tabular-nums;
    text-align: left;

    &[input] {
      color: var(--md-custom-color-edit);
    }
  }

  :deep(.unit) {
    color: var(--md-sys-color-on-surface-variant);
  }
}

.icon-button {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;

  svg {
    width: 1.25rem;
    height: 1.25rem;
  }

  &:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }
}

.num {
  font-variant-numeric: tabular-nums;
}

.notice {
  color: var(--md-sys-color-on-surface-variant);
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
